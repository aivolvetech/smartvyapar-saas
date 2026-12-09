import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { verifyWorkerExecutionContext } from '../common/tenant-guard.helper.js';
import { DatabaseService } from '../database/database.service.js';
import { AutomationEngineService } from './automation-engine.service.js';

interface ClaimedJob {
  job_kind: 'OUTBOX' | 'EXECUTION';
  job_id: string;
  tenant_id: string;
  execution_user_id: string;
}

interface DueScheduledWorkflow {
  workflow_id: string;
  tenant_id: string;
  execution_user_id: string;
  trigger_type: 'SCHEDULED' | 'DATE_BASED';
  object_id: string | null;
  date_field_api_name: string | null;
  date_offset_days: number;
  published_version: number;
  scheduled_for_at: string;
  schedule_cron: string | null;
}

/**
 * Computes YYYY-MM-DD in the tenant's configured timezone plus optional calendar day offset.
 */
export function resolveTenantCalendarDate(timeZone: string, offsetDays = 0, now = new Date()): string {
  let validTz = 'Asia/Kolkata';
  try {
    new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
    validTz = timeZone;
  } catch {
    validTz = 'Asia/Kolkata';
  }
  const todayLocalStr = new Intl.DateTimeFormat('en-CA', {
    timeZone: validTz,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(now);
  if (!offsetDays) return todayLocalStr;
  const [y, m, d] = todayLocalStr.split('-').map((n) => Number(n));
  const dt = new Date(Date.UTC(y!, m! - 1, d! + offsetDays));
  return dt.toISOString().slice(0, 10);
}

@Injectable()
export class AutomationWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AutomationWorkerService.name);
  private readonly workerId = `worker-${process.pid}-${randomBytes(3).toString('hex')}`;
  private pollTimer: NodeJS.Timeout | null = null;
  private processing = false;

  constructor(
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Inject(AutomationEngineService) private readonly engine: AutomationEngineService
  ) {}

  onModuleInit(): void {
    if (!this.databaseService.isWorkerConfigured) {
      this.logger.warn('WORKER_DATABASE_URL not configured; persistent automation worker disabled');
      return;
    }
    if (process.env.SV_DISABLE_AUTOMATION_POLL === 'true') {
      return;
    }
    this.pollTimer = setInterval(() => {
      void this.processOnce();
    }, 3000);
    this.pollTimer.unref?.();
  }

  onModuleDestroy(): void {
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  /**
   * Executes one durable polling pass as sv_worker_api:
   * 1) Claims due SCHEDULED & DATE_BASED workflows under short lease, paginates in tenant timezone,
   *    binds outbox items to target_workflow_id + target_version_number, and advances next_run_at
   *    ONLY after transactional enqueue completes (never losing due runs on restart).
   * 2) Claims due OUTBOX & WAITING/QUEUED EXECUTION items via FOR UPDATE SKIP LOCKED.
   * 3) Authorizes non-interactive worker execution via verifyWorkerExecutionContext (ZERO synthetic aal2!).
   * 4) Applies exponential backoff retry or DEAD_LETTER on persistent failures.
   */
  async processOnce(limit = 20): Promise<{ processed: number; scheduledEnqueued: number }> {
    if (!this.databaseService.isWorkerConfigured || this.processing) {
      return { processed: 0, scheduledEnqueued: 0 };
    }
    this.processing = true;
    let processed = 0;
    let scheduledEnqueued = 0;

    try {
      const dueScheduled = await this.databaseService.withWorkerControl(async (ctrlClient) =>
        (
          await ctrlClient.query<DueScheduledWorkflow>(
            `SELECT workflow_id, tenant_id, execution_user_id, trigger_type, object_id,
                    date_field_api_name, date_offset_days, published_version, scheduled_for_at, schedule_cron
             FROM sv_control.claim_due_scheduled_workflows($1, $2)`,
            [this.workerId, limit]
          )
        ).rows
      );

      for (const sched of dueScheduled) {
        let advanceSchedule = false;
        try {
          await this.databaseService.withWorker(sched.execution_user_id, sched.tenant_id, async (client) => {
            const actorRow = (
              await client.query<{ email: string }>(
                `SELECT email FROM sv_auth.user WHERE id = $1`,
                [sched.execution_user_id]
              )
            ).rows[0];

            // Live non-interactive authority re-evaluation (no synthetic aal2!)
            await verifyWorkerExecutionContext(client, {
              actorUserId: sched.execution_user_id,
              email: actorRow?.email,
              tenantId: sched.tenant_id,
              write: true
            });

            const dueTag = new Date(sched.scheduled_for_at).toISOString().slice(0, 13);

            if (sched.trigger_type === 'SCHEDULED') {
              await client.query(
                `INSERT INTO sv_data.automation_outbox (
                   tenant_id, idempotency_key, event_type, object_id, target_workflow_id,
                   target_version_number, actor_user_id, depth, correlation_id
                 ) VALUES ($1,$2,'SCHEDULED',$3,$4,$5,$6,0,$7)
                 ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
                [
                  sched.tenant_id,
                  `SCHED:${sched.workflow_id}:v${sched.published_version}:${dueTag}`,
                  sched.object_id,
                  sched.workflow_id,
                  sched.published_version,
                  sched.execution_user_id,
                  `sched-${sched.workflow_id}-v${sched.published_version}-${dueTag}`
                ]
              );
              scheduledEnqueued += 1;
              advanceSchedule = true;
            } else if (sched.trigger_type === 'DATE_BASED' && sched.object_id && sched.date_field_api_name) {
              const tzRow = (
                await client.query<{ timezone: string | null }>(
                  `SELECT timezone FROM sv_data.company_profile WHERE tenant_id = $1`,
                  [sched.tenant_id]
                )
              ).rows[0];
              const targetDate = resolveTenantCalendarDate(
                tzRow?.timezone ?? 'Asia/Kolkata',
                sched.date_offset_days
              );

              // Deterministic keyset pagination so records beyond batch 50 are never skipped
              let lastRecordId: string | null = null;
              for (let page = 0; page < 40; page++) {
                const matchingRecords: Array<{
                  id: string;
                  name: string;
                  data_json: Record<string, unknown>;
                }> = (
                  await client.query<{ id: string; name: string; data_json: Record<string, unknown> }>(
                    `SELECT id, name, data_json
                     FROM sv_data.dynamic_record
                     WHERE tenant_id = $1
                       AND object_id = $2
                       AND archived = false
                       AND (data_json ->> $3) = $4
                       AND ($5::uuid IS NULL OR id > $5)
                     ORDER BY id ASC
                     LIMIT 50`,
                    [sched.tenant_id, sched.object_id, sched.date_field_api_name, targetDate, lastRecordId]
                  )
                ).rows;

                if (matchingRecords.length > 0) {
                  const recIds: string[] = [];
                  const idemKeys: string[] = [];
                  const corrIds: string[] = [];
                  const payloads: string[] = [];
                  for (const rec of matchingRecords) {
                    recIds.push(rec.id);
                    idemKeys.push(
                      `DATE:${sched.workflow_id}:v${sched.published_version}:${rec.id}:${targetDate}`
                    );
                    corrIds.push(
                      `date-${sched.workflow_id}-v${sched.published_version}-${rec.id}-${targetDate}`
                    );
                    payloads.push(JSON.stringify({ ...(rec.data_json ?? {}), name: rec.name }));
                  }
                  const insRes = await client.query(
                    `INSERT INTO sv_data.automation_outbox (
                       tenant_id, idempotency_key, event_type, object_id, record_id,
                       target_workflow_id, target_version_number, actor_user_id, depth,
                       correlation_id, after_data_json
                     )
                     SELECT $1, u.idem_key, 'DATE_BASED', $2, u.rec_id,
                            $3, $4, $5, 0, u.corr_id, u.payload_text::jsonb
                     FROM unnest(
                       $6::uuid[], $7::text[], $8::text[], $9::text[]
                     ) AS u(rec_id, idem_key, corr_id, payload_text)
                     ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
                    [
                      sched.tenant_id,
                      sched.object_id,
                      sched.workflow_id,
                      sched.published_version,
                      sched.execution_user_id,
                      recIds,
                      idemKeys,
                      corrIds,
                      payloads
                    ]
                  );
                  scheduledEnqueued += insRes.rowCount ?? matchingRecords.length;
                }

                if (matchingRecords.length < 50) {
                  break;
                }
                lastRecordId = matchingRecords[matchingRecords.length - 1]!.id;
              }
              advanceSchedule = true;
            }
          });
        } catch (err: unknown) {
          this.logger.warn(
            `Scheduled workflow ${sched.workflow_id} enqueue failed safely (next_run_at preserved): ${
              err instanceof Error ? err.message : String(err)
            }`
          );
          advanceSchedule = false;
        } finally {
          await this.databaseService
            .withWorkerControl((ctrlClient) =>
              ctrlClient.query(
                `SELECT sv_control.complete_scheduled_workflow_enqueue($1, $2, $3, $4, $5)`,
                [
                  sched.tenant_id,
                  sched.workflow_id,
                  this.workerId,
                  sched.scheduled_for_at,
                  advanceSchedule
                ]
              )
            )
            .catch(() => {});
        }
      }

      const jobs = await this.databaseService.withWorkerControl(async (ctrlClient) =>
        (
          await ctrlClient.query<ClaimedJob>(
            `SELECT job_kind, job_id, tenant_id, execution_user_id
             FROM sv_control.claim_due_automation_jobs($1, $2)`,
            [this.workerId, limit]
          )
        ).rows
      );

      for (const job of jobs) {
        try {
          await this.databaseService.withWorker(job.execution_user_id, job.tenant_id, async (client) => {
            const actorRow = (
              await client.query<{ email: string }>(
                `SELECT email FROM sv_auth.user WHERE id = $1`,
                [job.execution_user_id]
              )
            ).rows[0];

            // Explicit non-interactive worker execution context (ZERO synthetic aal2!)
            const liveCtx = await verifyWorkerExecutionContext(client, {
              actorUserId: job.execution_user_id,
              email: actorRow?.email,
              tenantId: job.tenant_id,
              write: true
            });

            if (job.job_kind === 'OUTBOX') {
              await this.engine.dispatchOutboxItem(client, job.tenant_id, liveCtx, job.job_id);
            } else {
              await this.engine.runExecutionGraph(client, job.tenant_id, liveCtx, job.job_id);
            }
          });
          processed += 1;
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          await this.recordJobFailureWithBackoff(job, msg).catch((innerErr) => {
            this.logger.error(`Failed marking backoff/dead-letter for ${job.job_id}: ${innerErr?.message}`);
          });
        }
      }

      return { processed, scheduledEnqueued };
    } finally {
      this.processing = false;
    }
  }

  private async recordJobFailureWithBackoff(job: ClaimedJob, errorMessage: string): Promise<void> {
    await this.databaseService.withWorker(job.execution_user_id, job.tenant_id, async (client) => {
      if (job.job_kind === 'OUTBOX') {
        await client.query(
          `UPDATE sv_data.automation_outbox
           SET retry_count = retry_count + 1,
               status = CASE WHEN retry_count + 1 >= max_retries THEN 'DEAD_LETTER' ELSE 'PENDING' END,
               available_at = now() + pg_catalog.make_interval(secs => LEAST(300, 5 * (1 << LEAST(retry_count, 5)))),
               last_error = $3,
               locked_at = NULL
           WHERE tenant_id = $1 AND id = $2`,
          [job.tenant_id, job.job_id, errorMessage]
        );
      } else {
        await client.query(
          `UPDATE sv_data.workflow_execution
           SET retry_count = retry_count + 1,
               status = CASE WHEN retry_count + 1 >= max_retries THEN 'DEAD_LETTER' ELSE 'WAITING' END,
               resume_at = CASE WHEN retry_count + 1 >= max_retries THEN NULL ELSE now() + pg_catalog.make_interval(secs => LEAST(300, 5 * (1 << LEAST(retry_count, 5)))) END,
               error_message = $3,
               locked_at = NULL,
               updated_at = now()
           WHERE tenant_id = $1 AND id = $2`,
          [job.tenant_id, job.job_id, errorMessage]
        );
      }
    });
  }
}
