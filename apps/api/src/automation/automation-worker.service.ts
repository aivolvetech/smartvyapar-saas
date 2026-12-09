import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { verifyTenantContext } from '../common/tenant-guard.helper.js';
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
   * 1) Enqueues due SCHEDULED & DATE_BASED triggers into automation_outbox.
   * 2) Claims due OUTBOX & WAITING/QUEUED EXECUTION items via FOR UPDATE SKIP LOCKED.
   * 3) Re-evaluates caller membership, license, subscription & permissions under FORCE RLS.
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
      // 1. Check due scheduled & date-based workflows
      const dueScheduled = await this.databaseService.withWorkerControl(async (ctrlClient) =>
        (
          await ctrlClient.query<DueScheduledWorkflow>(
            `SELECT workflow_id, tenant_id, execution_user_id, trigger_type, object_id, date_field_api_name, date_offset_days
             FROM sv_control.claim_due_scheduled_workflows($1, $2)`,
            [this.workerId, limit]
          )
        ).rows
      );

      for (const sched of dueScheduled) {
        await this.databaseService
          .withWorker(sched.execution_user_id, sched.tenant_id, async (client) => {
            const periodTag = new Date().toISOString().slice(0, 13); // hourly bucket idempotency
            if (sched.trigger_type === 'SCHEDULED') {
              await client.query(
                `INSERT INTO sv_data.automation_outbox (
                   tenant_id, idempotency_key, event_type, object_id, actor_user_id, depth, correlation_id
                 ) VALUES ($1,$2,'SCHEDULED',$3,$4,0,$5)
                 ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
                [
                  sched.tenant_id,
                  `SCHED:${sched.workflow_id}:${periodTag}`,
                  sched.object_id,
                  sched.execution_user_id,
                  `sched-${sched.workflow_id}-${periodTag}`
                ]
              );
              scheduledEnqueued += 1;
            } else if (sched.trigger_type === 'DATE_BASED' && sched.object_id && sched.date_field_api_name) {
              const targetDate = new Date(Date.now() + sched.date_offset_days * 86400_000).toISOString().slice(0, 10);
              const matchingRecords = (
                await client.query<{ id: string; name: string; data_json: Record<string, unknown> }>(
                  `SELECT id, name, data_json FROM sv_data.dynamic_record
                   WHERE tenant_id = $1 AND object_id = $2 AND archived = false
                     AND (data_json ->> $3) = $4
                   LIMIT 50`,
                  [sched.tenant_id, sched.object_id, sched.date_field_api_name, targetDate]
                )
              ).rows;
              for (const rec of matchingRecords) {
                await client.query(
                  `INSERT INTO sv_data.automation_outbox (
                     tenant_id, idempotency_key, event_type, object_id, record_id, actor_user_id, depth, correlation_id, after_data_json
                   ) VALUES ($1,$2,'DATE_BASED',$3,$4,$5,0,$6,$7::jsonb)
                   ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
                  [
                    sched.tenant_id,
                    `DATE:${sched.workflow_id}:${rec.id}:${targetDate}`,
                    sched.object_id,
                    rec.id,
                    sched.execution_user_id,
                    `date-${sched.workflow_id}-${rec.id}-${targetDate}`,
                    JSON.stringify({ ...(rec.data_json ?? {}), name: rec.name })
                  ]
                );
                scheduledEnqueued += 1;
              }
            }
          })
          .catch((err) => {
            this.logger.warn(`Scheduled workflow ${sched.workflow_id} enqueue skipped: ${err?.message ?? err}`);
          });
      }

      // 2. Claim due outbox and resumable execution jobs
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
            const actorMeta = (
              await client.query<{ email: string; mfa_enabled: boolean }>(
                `SELECT email, mfa_enabled FROM sv_auth.user WHERE id = $1`,
                [job.execution_user_id]
              )
            ).rows[0];
            // Live re-evaluation of actor's user status, membership, subscription, and license!
            const liveCtx = await verifyTenantContext(
              client,
              {
                id: job.execution_user_id,
                email: actorMeta?.email ?? 'worker-context',
                aal: actorMeta?.mfa_enabled ? 'aal2' : 'aal1'
              },
              job.tenant_id,
              {
                category: 'CORE_TENANT',
                requiredPermission: 'core.context.read',
                write: true,
                admin: false
              }
            );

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
