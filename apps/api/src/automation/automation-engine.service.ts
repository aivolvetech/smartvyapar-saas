import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  OnModuleInit
} from '@nestjs/common';
import { evaluateRuleExpressionAst, validateWorkflowGraph } from '@sv/authorization';
import type {
  CustomObjectDto,
  DynamicRecordDto,
  WorkflowDefinitionDto,
  WorkflowEdgeDto,
  WorkflowExecutionDto,
  WorkflowExecutionStepDto,
  WorkflowGraphDto,
  WorkflowNodeDto,
  WorkflowVersionDto
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import { assertAndConsumeQuota } from '../common/quota.helper.js';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import {
  DynamicRecordsService,
  type RecordMutationEventHook
} from '../customization/dynamic-records.service.js';
import { ApprovalService } from './approval.service.js';

export interface MessagingProviderStatus {
  channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
  configured: boolean;
  reason: string;
}

export interface ExternalMessagingProvider {
  send(payload: {
    tenantId: string;
    channel: 'EMAIL' | 'SMS' | 'WHATSAPP';
    recipient: string;
    subject?: string;
    body: string;
  }): Promise<{ delivered: boolean; error?: string }>;
}

interface OutboxRow {
  id: string;
  tenant_id: string;
  idempotency_key: string;
  event_type: string;
  object_id: string | null;
  record_id: string | null;
  target_workflow_id: string | null;
  target_version_number: number | null;
  actor_user_id: string;
  depth: number;
  correlation_id: string;
  payload_json: Record<string, unknown>;
  before_data_json: Record<string, unknown> | null;
  after_data_json: Record<string, unknown>;
  status: string;
  retry_count: number;
  max_retries: number;
}

@Injectable()
export class AutomationEngineService implements OnModuleInit, RecordMutationEventHook {
  constructor(
    @Inject(DynamicRecordsService) private readonly recordsService: DynamicRecordsService,
    @Inject(ApprovalService) private readonly approvalService: ApprovalService
  ) {}

  onModuleInit(): void {
    this.recordsService.registerMutationHook(this);
  }

  getMessagingProvidersStatus(): MessagingProviderStatus[] {
    return [
      { channel: 'EMAIL', configured: false, reason: 'No external SMTP/SES provider configured; disabled.' },
      { channel: 'SMS', configured: false, reason: 'No external SMS gateway configured; disabled.' },
      { channel: 'WHATSAPP', configured: false, reason: 'No WhatsApp Business API provider configured; disabled.' }
    ];
  }

  /**
   * Transactionally emits business record changes to sv_data.automation_outbox inside the same DB TX.
   * Ensures committed business events are never lost if a worker restarts.
   */
  async onRecordCommitted(
    client: PoolClient,
    event: {
      tenantId: string;
      eventType: 'RECORD_CREATED' | 'RECORD_UPDATED' | 'RECORD_ARCHIVED';
      object: CustomObjectDto;
      record: DynamicRecordDto;
      actorUserId: string;
      beforeData: Record<string, unknown> | null;
      afterData: Record<string, unknown>;
      changedFields: string[];
      depth?: number;
      correlationId?: string;
    }
  ): Promise<void> {
    const corrId = event.correlationId ?? `api-${event.record.id}-v${event.record.version}`;
    const idempotencyKey = `${event.eventType}:${event.record.id}:v${event.record.version}`;

    await client.query(
      `INSERT INTO sv_data.automation_outbox (
         tenant_id, idempotency_key, event_type, object_id, record_id, actor_user_id,
         depth, correlation_id, payload_json, before_data_json, after_data_json
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
      [
        event.tenantId,
        idempotencyKey,
        event.eventType,
        event.object.id,
        event.record.id,
        event.actorUserId,
        event.depth ?? 0,
        corrId,
        JSON.stringify({
          objectApiName: event.object.api_name,
          changedFields: event.changedFields,
          recordVersion: event.record.version
        }),
        event.beforeData ? JSON.stringify(event.beforeData) : null,
        JSON.stringify(event.afterData ?? {})
      ]
    );
  }

  /**
   * Emits transactional outbox events for M10.1+ relational Standard Objects without
   * duplicating authoritative business records into sv_data.dynamic_record.
   */
  async emitStandardRecordCommitted(
    client: PoolClient,
    event: {
      tenantId: string;
      eventType: 'RECORD_CREATED' | 'RECORD_UPDATED' | 'RECORD_ARCHIVED';
      objectId: string;
      objectApiName: string;
      recordId: string;
      version: number;
      actorUserId: string;
      ownerUserId: string;
      beforeData: Record<string, unknown> | null;
      afterData: Record<string, unknown>;
      changedFields: string[];
    }
  ): Promise<void> {
    const corrId = `std-${event.objectApiName}-${event.recordId}-v${event.version}`;
    const idempotencyKey = `${event.eventType}:${event.objectApiName}:${event.recordId}:v${event.version}`;
    await client.query(
      `INSERT INTO sv_data.automation_outbox (
         tenant_id, idempotency_key, event_type, object_id, record_id, actor_user_id,
         depth, correlation_id, payload_json, before_data_json, after_data_json
       ) VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8::jsonb,$9::jsonb,$10::jsonb)
       ON CONFLICT (tenant_id, idempotency_key) DO NOTHING`,
      [
        event.tenantId,
        idempotencyKey,
        event.eventType,
        event.objectId,
        event.recordId,
        event.actorUserId,
        corrId,
        JSON.stringify({
          objectApiName: event.objectApiName,
          isStandard: true,
          ownerUserId: event.ownerUserId,
          changedFields: event.changedFields,
          recordVersion: event.version
        }),
        event.beforeData ? JSON.stringify(event.beforeData) : null,
        JSON.stringify(event.afterData ?? {})
      ]
    );
  }

  async enqueueManualExecution(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    workflowId: string,
    recordId?: string | null,
    idempotencyKey?: string
  ): Promise<WorkflowExecutionDto> {
    if (ctx.isReadOnly) {
      throw new ForbiddenException('Read-only licenses cannot execute manual workflows');
    }
    const wf = (
      await client.query<WorkflowDefinitionDto>(
        `SELECT id, tenant_id, api_name, name, description, trigger_type, object_id, trigger_field_api_name,
                entry_condition_json, graph_json, priority, active, status, published_version,
                schedule_cron, next_run_at, date_field_api_name, date_offset_days, max_depth,
                created_by, updated_by, created_at, updated_at
         FROM sv_data.workflow_definition
         WHERE tenant_id = $1 AND id = $2 AND status = 'PUBLISHED' AND active = true`,
        [tenantId, workflowId]
      )
    ).rows[0];
    if (!wf) {
      throw new NotFoundException('Active published workflow not found');
    }

    if (wf.object_id && !recordId) {
      throw new BadRequestException('Target recordId is required for object-bound workflow execution');
    }
    if (wf.object_id && recordId) {
      const obj = (
        await client.query<{ api_name: string }>(
          `SELECT api_name FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND id = $2`,
          [tenantId, wf.object_id]
        )
      ).rows[0];
      if (!obj) throw new NotFoundException('Workflow target object not found');
      await this.recordsService.getRecord(client, tenantId, ctx, obj.api_name, recordId);
    }

    const key = idempotencyKey?.trim() || `MANUAL:${wf.id}:${recordId ?? 'none'}:${Date.now()}`;
    const existing = (
      await client.query<WorkflowExecutionDto>(
        `SELECT id, tenant_id, workflow_id, version_number, outbox_id, idempotency_key, trigger_type,
                object_id, record_id, execution_user_id, depth, correlation_id, status, current_node_id,
                resume_at, variables_json, retry_count, max_retries, error_message, started_at,
                completed_at, created_at, updated_at
         FROM sv_data.workflow_execution WHERE tenant_id = $1 AND idempotency_key = $2`,
        [tenantId, key]
      )
    ).rows[0];
    if (existing) return existing;

    await assertAndConsumeQuota(client, tenantId, 'automation_executions', 1);

    const inserted = (
      await client.query<WorkflowExecutionDto>(
        `INSERT INTO sv_data.workflow_execution (
           tenant_id, workflow_id, version_number, idempotency_key, trigger_type,
           object_id, record_id, execution_user_id, depth, correlation_id, status
         ) VALUES ($1,$2,$3,$4,'MANUAL',$5,$6,$7,0,$8,'RUNNING')
         RETURNING id, tenant_id, workflow_id, version_number, outbox_id, idempotency_key, trigger_type,
                   object_id, record_id, execution_user_id, depth, correlation_id, status, current_node_id,
                   resume_at, variables_json, retry_count, max_retries, error_message, started_at,
                   completed_at, created_at, updated_at`,
        [tenantId, wf.id, wf.published_version, key, wf.object_id, recordId ?? null, ctx.userId, key]
      )
    ).rows[0]!;

    return this.runExecutionGraph(client, tenantId, ctx, inserted.id);
  }

  async dryRunWorkflow(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    workflowId: string,
    recordId?: string,
    sampleData?: Record<string, unknown>
  ): Promise<{
    valid: boolean;
    errors: string[];
    trace: Array<{ nodeId: string; nodeType: string; label: string; outcome?: string; note: string }>;
  }> {
    const wf = (
      await client.query<WorkflowDefinitionDto>(
        `SELECT id, tenant_id, api_name, name, description, trigger_type, object_id, trigger_field_api_name,
                entry_condition_json, graph_json, priority, active, status, published_version,
                schedule_cron, next_run_at, date_field_api_name, date_offset_days, max_depth,
                created_by, updated_by, created_at, updated_at
         FROM sv_data.workflow_definition WHERE tenant_id = $1 AND id = $2`,
        [tenantId, workflowId]
      )
    ).rows[0];
    if (!wf) throw new NotFoundException('Workflow not found');

    const allowedFields = new Set<string>(['name', 'record_number', 'created_at', 'updated_at']);
    let recordData: Record<string, unknown> = { ...(sampleData ?? {}) };

    if (wf.object_id) {
      const obj = (
        await client.query<{ api_name: string }>(
          `SELECT api_name FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND id = $2`,
          [tenantId, wf.object_id]
        )
      ).rows[0];
      if (obj) {
        const fields = (
          await client.query<{ api_name: string }>(
            `SELECT api_name FROM sv_data.custom_field_definition WHERE tenant_id = $1 AND object_id = $2`,
            [tenantId, wf.object_id]
          )
        ).rows;
        for (const f of fields) allowedFields.add(f.api_name);
        if (recordId) {
          const rec = await this.recordsService.getRecord(client, tenantId, ctx, obj.api_name, recordId);
          recordData = { ...(rec.record.data_json ?? {}), name: rec.record.name, ...recordData };
        }
      }
    }

    const validation = validateWorkflowGraph(wf.graph_json, allowedFields);
    if (!validation.valid) {
      return { valid: false, errors: validation.errors, trace: [] };
    }

    const trace: Array<{ nodeId: string; nodeType: string; label: string; outcome?: string; note: string }> = [];
    const nodeMap = new Map(wf.graph_json.nodes.map((n) => [n.id, n]));
    let curr: WorkflowNodeDto | undefined = wf.graph_json.nodes.find((n) => n.type === 'START');
    let hops = 0;

    while (curr && hops < 60) {
      hops += 1;
      if (curr.type === 'END') {
        trace.push({ nodeId: curr.id, nodeType: curr.type, label: curr.label, note: 'Dry-run reached END cleanly' });
        break;
      }
      const next = this.selectNextEdge(wf.graph_json.edges, curr, recordData, null);
      trace.push({
        nodeId: curr.id,
        nodeType: curr.type,
        label: curr.label,
        outcome: next?.outcome,
        note: `Simulated ${curr.type} (zero side effects)`
      });
      curr = next ? nodeMap.get(next.target) : undefined;
    }

    return { valid: true, errors: [], trace };
  }

  private selectNextEdge(
    edges: WorkflowEdgeDto[],
    node: WorkflowNodeDto,
    currentData: Record<string, unknown>,
    previousData: Record<string, unknown> | null,
    approvalOutcome?: string
  ): WorkflowEdgeDto | null {
    const out = edges.filter((e) => e.source === node.id);
    if (out.length === 0) return null;

    if (node.type === 'APPROVAL' && approvalOutcome) {
      return (
        out.find((e) => e.outcome === approvalOutcome) ??
        out.find((e) => e.outcome === 'DEFAULT') ??
        out[0] ??
        null
      );
    }

    if (node.type === 'DECISION') {
      const outcomes = node.config?.outcomes ?? [];
      if (outcomes.length > 0) {
        for (const outcome of outcomes) {
          if (!outcome.conditionAst) continue;
          if (evaluateRuleExpressionAst(outcome.conditionAst, currentData, previousData)) {
            const matched = out.find((e) => e.outcome === outcome.name);
            if (matched) return matched;
          }
        }
        return out.find((e) => e.outcome === 'DEFAULT') ?? out.find((e) => e.outcome === 'FALSE') ?? null;
      }
      if (node.config?.conditionAst) {
        const res = evaluateRuleExpressionAst(node.config.conditionAst, currentData, previousData);
        return (
          out.find((e) => e.outcome === (res ? 'TRUE' : 'FALSE')) ??
          out.find((e) => !res && e.outcome === 'DEFAULT') ??
          null
        );
      }
    }

    return out.find((e) => e.outcome === 'DEFAULT') ?? out[0] ?? null;
  }

  /** Processes one leased automation_outbox item inside the tenant's RLS-enforced transaction. */
  async dispatchOutboxItem(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    outboxId: string
  ): Promise<WorkflowExecutionDto[]> {
    const outbox = (
      await client.query<OutboxRow>(
        `SELECT id, tenant_id, idempotency_key, event_type, object_id, record_id,
                target_workflow_id, target_version_number, actor_user_id,
                depth, correlation_id, payload_json, before_data_json, after_data_json,
                status, retry_count, max_retries
         FROM sv_data.automation_outbox WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, outboxId]
      )
    ).rows[0];
    if (!outbox || (outbox.status !== 'PENDING' && outbox.status !== 'PROCESSING')) {
      return [];
    }

    const triggerFilter =
      outbox.event_type === 'RECORD_UPDATED'
        ? ['RECORD_UPDATED', 'FIELD_CHANGED']
        : [outbox.event_type];

    // If outbox is pinned to a specific target_workflow_id (SCHEDULED/DATE_BASED/MANUAL), execute ONLY that workflow!
    const workflows = (
      await client.query<WorkflowDefinitionDto>(
        `SELECT id, tenant_id, api_name, name, description, trigger_type, object_id, trigger_field_api_name,
                entry_condition_json, graph_json, priority, active, status, published_version,
                schedule_cron, next_run_at, date_field_api_name, date_offset_days, max_depth,
                created_by, updated_by, created_at, updated_at
         FROM sv_data.workflow_definition
         WHERE tenant_id = $1
           AND active = true
           AND status = 'PUBLISHED'
           AND trigger_type = ANY($2::text[])
           AND (object_id IS NULL OR object_id = $3)
           AND ($4::uuid IS NULL OR id = $4)
         ORDER BY priority ASC, created_at ASC`,
        [tenantId, triggerFilter, outbox.object_id, outbox.target_workflow_id ?? null]
      )
    ).rows;

    const changedFields = Array.isArray(outbox.payload_json?.['changedFields'])
      ? (outbox.payload_json['changedFields'] as string[])
      : [];
    const results: WorkflowExecutionDto[] = [];

    for (const wf of workflows) {
      if (wf.trigger_type === 'FIELD_CHANGED' && wf.trigger_field_api_name) {
        if (!changedFields.includes(wf.trigger_field_api_name)) continue;
      }
      if (wf.entry_condition_json) {
        const match = evaluateRuleExpressionAst(
          wf.entry_condition_json,
          outbox.after_data_json ?? {},
          outbox.before_data_json ?? null
        );
        if (!match) continue;
      }

      if (outbox.depth + 1 > wf.max_depth) {
        await client.query(
          `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
           VALUES ($1,$2,'WORKFLOW_RECURSION_BLOCKED','workflow',$3,$4::jsonb)`,
          [
            tenantId,
            ctx.userId,
            wf.id,
            JSON.stringify({ depth: outbox.depth + 1, maxDepth: wf.max_depth, correlationId: outbox.correlation_id })
          ]
        );
        continue;
      }

      const pinnedVersion = outbox.target_version_number ?? wf.published_version;
      const execKey = `${outbox.idempotency_key}:wf:${wf.id}:v${pinnedVersion}`;
      const dup = (
        await client.query(`SELECT 1 FROM sv_data.workflow_execution WHERE tenant_id = $1 AND idempotency_key = $2`, [
          tenantId,
          execKey
        ])
      ).rowCount;
      if (dup) continue;

      await assertAndConsumeQuota(client, tenantId, 'automation_executions', 1);

      const execRow = (
        await client.query<WorkflowExecutionDto>(
          `INSERT INTO sv_data.workflow_execution (
             tenant_id, workflow_id, version_number, outbox_id, idempotency_key, trigger_type,
             object_id, record_id, execution_user_id, depth, correlation_id, status, variables_json
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'RUNNING',$12::jsonb)
           RETURNING id, tenant_id, workflow_id, version_number, outbox_id, idempotency_key, trigger_type,
                     object_id, record_id, execution_user_id, depth, correlation_id, status, current_node_id,
                     resume_at, variables_json, retry_count, max_retries, error_message, started_at,
                     completed_at, created_at, updated_at`,
          [
            tenantId,
            wf.id,
            pinnedVersion,
            outbox.id,
            execKey,
            wf.trigger_type,
            outbox.object_id,
            outbox.record_id,
            ctx.userId,
            outbox.depth + 1,
            outbox.correlation_id,
            JSON.stringify({
              __beforeData: outbox.before_data_json ?? null,
              __changedFields: changedFields
            })
          ]
        )
      ).rows[0]!;

      const finished = await this.runExecutionGraph(client, tenantId, ctx, execRow.id);
      results.push(finished);
    }

    await client.query(
      `UPDATE sv_data.automation_outbox
       SET status = 'DONE', processed_at = now(), locked_at = NULL
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, outbox.id]
    );

    return results;
  }

  /**
   * Executes or resumes a workflow_execution using its immutable published workflow_version snapshot.
   * Re-checks cancellation, timeouts, depth, and object/FLS permissions at every mutating action.
   */
  async runExecutionGraph(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    executionId: string
  ): Promise<WorkflowExecutionDto> {
    const exec = (
      await client.query<WorkflowExecutionDto & { timeout_at: string }>(
        `SELECT id, tenant_id, workflow_id, version_number, outbox_id, idempotency_key, trigger_type,
                object_id, record_id, execution_user_id, depth, correlation_id, status, current_node_id,
                resume_at, variables_json, retry_count, max_retries, timeout_at, error_message, started_at,
                completed_at, created_at, updated_at
         FROM sv_data.workflow_execution WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, executionId]
      )
    ).rows[0];
    if (!exec) throw new NotFoundException('Workflow execution not found');
    if (exec.status === 'CANCELLED' || exec.status === 'COMPLETED' || exec.status === 'DEAD_LETTER') {
      return exec;
    }
    if (new Date(exec.timeout_at).getTime() <= Date.now()) {
      return (
        await client.query<WorkflowExecutionDto>(
          `UPDATE sv_data.workflow_execution
           SET status = 'TIMED_OUT', error_message = 'Execution exceeded time limit', completed_at = now(), updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, workflow_id, version_number, outbox_id, idempotency_key, trigger_type,
                     object_id, record_id, execution_user_id, depth, correlation_id, status, current_node_id,
                     resume_at, variables_json, retry_count, max_retries, error_message, started_at,
                     completed_at, created_at, updated_at`,
          [tenantId, exec.id]
        )
      ).rows[0]!;
    }

    const ver = (
      await client.query<WorkflowVersionDto>(
        `SELECT id, workflow_id, version_number, graph_json, trigger_config_json, published_by, published_at
         FROM sv_data.workflow_version
         WHERE tenant_id = $1 AND workflow_id = $2 AND version_number = $3`,
        [tenantId, exec.workflow_id, exec.version_number]
      )
    ).rows[0];
    if (!ver) {
      throw new NotFoundException(`Published workflow snapshot v${exec.version_number} not found`);
    }

    const graph: WorkflowGraphDto = ver.graph_json;
    const nodeMap = new Map(graph.nodes.map((n) => [n.id, n]));
    const variables: Record<string, unknown> = { ...(exec.variables_json ?? {}) };
    const beforeData = (variables['__beforeData'] as Record<string, unknown> | null) ?? null;

    let objectApiName: string | null = null;
    let isStandardObject = false;
    let standardOwnerUserId: string | null = null;
    let currentData: Record<string, unknown> = {};
    if (exec.object_id) {
      const objRow = (
        await client.query<{ api_name: string; is_standard: boolean }>(
          `SELECT api_name, is_standard FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND id = $2`,
          [tenantId, exec.object_id]
        )
      ).rows[0];
      objectApiName = objRow?.api_name ?? null;
      isStandardObject = Boolean(objRow?.is_standard);
      if (isStandardObject && exec.outbox_id) {
        const ob = (
          await client.query<{ after_data_json: Record<string, unknown>; payload_json: Record<string, unknown> }>(
            `SELECT after_data_json, payload_json FROM sv_data.automation_outbox WHERE tenant_id = $1 AND id = $2`,
            [tenantId, exec.outbox_id]
          )
        ).rows[0];
        currentData = { ...(ob?.after_data_json ?? {}) };
        if (typeof ob?.payload_json?.['ownerUserId'] === 'string') {
          standardOwnerUserId = ob.payload_json['ownerUserId'];
        }
      } else if (objectApiName && exec.record_id && !isStandardObject) {
        const rec = await this.recordsService.getRecord(client, tenantId, ctx, objectApiName, exec.record_id);
        currentData = {
          ...(rec.record.data_json ?? {}),
          name: rec.record.name,
          record_number: rec.record.record_number
        };
      }
    }

    let currNode: WorkflowNodeDto | undefined = exec.current_node_id
      ? nodeMap.get(exec.current_node_id)
      : graph.nodes.find((n) => n.type === 'START');

    await client.query(
      `UPDATE sv_data.workflow_execution SET status = 'RUNNING', started_at = COALESCE(started_at, now()), updated_at = now()
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, exec.id]
    );

    let stepsRun = 0;
    while (currNode && stepsRun < 80) {
      stepsRun += 1;

      if (currNode.type === 'END') {
        await this.logStep(client, tenantId, exec.id, currNode, 'COMPLETED', {}, { ended: true });
        return (
          await client.query<WorkflowExecutionDto>(
            `UPDATE sv_data.workflow_execution
             SET status = 'COMPLETED', current_node_id = $3, variables_json = $4::jsonb,
                 completed_at = now(), locked_at = NULL, updated_at = now()
             WHERE tenant_id = $1 AND id = $2
             RETURNING id, tenant_id, workflow_id, version_number, outbox_id, idempotency_key, trigger_type,
                       object_id, record_id, execution_user_id, depth, correlation_id, status, current_node_id,
                       resume_at, variables_json, retry_count, max_retries, error_message, started_at,
                       completed_at, created_at, updated_at`,
            [tenantId, exec.id, currNode.id, JSON.stringify(variables)]
          )
        ).rows[0]!;
      }

      if (currNode.type === 'WAIT') {
        const waitedFlag = `__waited_${currNode.id}`;
        if (!variables[waitedFlag]) {
          variables[waitedFlag] = true;
          const waitMins = Math.max(0, currNode.config?.waitMinutes ?? 1);
          await this.logStep(client, tenantId, exec.id, currNode, 'WAITING', { waitMinutes: waitMins }, {});
          return (
            await client.query<WorkflowExecutionDto>(
              `UPDATE sv_data.workflow_execution
               SET status = 'WAITING',
                   current_node_id = $3,
                   resume_at = now() + pg_catalog.make_interval(mins => $4),
                   variables_json = $5::jsonb,
                   locked_at = NULL,
                   updated_at = now()
               WHERE tenant_id = $1 AND id = $2
               RETURNING id, tenant_id, workflow_id, version_number, outbox_id, idempotency_key, trigger_type,
                         object_id, record_id, execution_user_id, depth, correlation_id, status, current_node_id,
                         resume_at, variables_json, retry_count, max_retries, error_message, started_at,
                         completed_at, created_at, updated_at`,
              [tenantId, exec.id, currNode.id, waitMins, JSON.stringify(variables)]
            )
          ).rows[0]!;
        }
        await this.logStep(client, tenantId, exec.id, currNode, 'COMPLETED', {}, { resumed: true });
        const nextEdge = this.selectNextEdge(graph.edges, currNode, currentData, beforeData);
        currNode = nextEdge ? nodeMap.get(nextEdge.target) : undefined;
        continue;
      }

      if (currNode.type === 'APPROVAL') {
        const approvalDoneFlag = `__approved_${currNode.id}`;
        if (!variables[approvalDoneFlag] && variables['approvalOutcome']) {
          const outcome = String(variables['approvalOutcome']);
          variables[approvalDoneFlag] = outcome;
          delete variables['approvalOutcome'];
          await this.logStep(client, tenantId, exec.id, currNode, 'COMPLETED', {}, { outcome });
          const nextEdge = this.selectNextEdge(graph.edges, currNode, currentData, beforeData, outcome);
          currNode = nextEdge ? nodeMap.get(nextEdge.target) : undefined;
          continue;
        }
        if (!exec.object_id || !exec.record_id || !currNode.config?.approvalProcessId) {
          throw new BadRequestException(`Approval node ${currNode.id} requires object_id, record_id & approvalProcessId`);
        }
        const apReq = await this.approvalService.submitApproval(client, tenantId, ctx, {
          processId: currNode.config.approvalProcessId,
          objectId: exec.object_id,
          recordId: exec.record_id,
          executionId: exec.id
        });
        await this.logStep(client, tenantId, exec.id, currNode, 'WAITING', {}, { approvalRequestId: apReq.id });
        return (
          await client.query<WorkflowExecutionDto>(
            `UPDATE sv_data.workflow_execution
             SET status = 'PAUSED_APPROVAL',
                 current_node_id = $3,
                 variables_json = $4::jsonb,
                 locked_at = NULL,
                 updated_at = now()
             WHERE tenant_id = $1 AND id = $2
             RETURNING id, tenant_id, workflow_id, version_number, outbox_id, idempotency_key, trigger_type,
                       object_id, record_id, execution_user_id, depth, correlation_id, status, current_node_id,
                       resume_at, variables_json, retry_count, max_retries, error_message, started_at,
                       completed_at, created_at, updated_at`,
            [tenantId, exec.id, currNode.id, JSON.stringify(variables)]
          )
        ).rows[0]!;
      }

      if (currNode.type === 'ACTION') {
        await this.executeActionNode(
          client,
          tenantId,
          ctx,
          exec,
          currNode,
          objectApiName,
          isStandardObject,
          standardOwnerUserId,
          currentData,
          variables
        );
        if (currNode.config?.actionKind === 'SUBMIT_APPROVAL') {
          return (
            await client.query<WorkflowExecutionDto>(
              `UPDATE sv_data.workflow_execution
               SET status = 'PAUSED_APPROVAL',
                   current_node_id = $3,
                   variables_json = $4::jsonb,
                   locked_at = NULL,
                   updated_at = now()
               WHERE tenant_id = $1 AND id = $2
               RETURNING id, tenant_id, workflow_id, version_number, outbox_id, idempotency_key, trigger_type,
                         object_id, record_id, execution_user_id, depth, correlation_id, status, current_node_id,
                         resume_at, variables_json, retry_count, max_retries, error_message, started_at,
                         completed_at, created_at, updated_at`,
              [tenantId, exec.id, currNode.id, JSON.stringify(variables)]
            )
          ).rows[0]!;
        }
        // Refresh currentData if dynamic record updated
        if (objectApiName && exec.record_id && !isStandardObject) {
          const refreshed = await this.recordsService.getRecord(client, tenantId, ctx, objectApiName, exec.record_id);
          currentData = {
            ...(refreshed.record.data_json ?? {}),
            name: refreshed.record.name,
            record_number: refreshed.record.record_number
          };
        }
      } else {
        const edge = this.selectNextEdge(graph.edges, currNode, currentData, beforeData);
        await this.logStep(client, tenantId, exec.id, currNode, 'COMPLETED', {}, { outcome: edge?.outcome ?? null });
        currNode = edge ? nodeMap.get(edge.target) : undefined;
        continue;
      }

      const nextEdge = this.selectNextEdge(graph.edges, currNode, currentData, beforeData);
      currNode = nextEdge ? nodeMap.get(nextEdge.target) : undefined;
    }

    throw new ConflictException(`Workflow execution ${exec.id} terminated without reaching END node`);
  }

  private async executeActionNode(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    exec: WorkflowExecutionDto,
    node: WorkflowNodeDto,
    objectApiName: string | null,
    isStandardObject: boolean,
    standardOwnerUserId: string | null,
    currentData: Record<string, unknown>,
    variables: Record<string, unknown>
  ): Promise<void> {
    const cfg = node.config ?? {};
    const kind = cfg.actionKind;

    if (kind === 'EMAIL_STUB' || kind === 'SMS_STUB' || kind === 'WHATSAPP_STUB') {
      throw new BadRequestException(
        `External messaging action ${kind} rejected: no authorized messaging provider configured`
      );
    }

    if (kind === 'SET_VARIABLE') {
      if (cfg.variableName) {
        variables[cfg.variableName] = cfg.variableValue ?? null;
      }
      await this.logStep(client, tenantId, exec.id, node, 'COMPLETED', {}, { variable: cfg.variableName });
      return;
    }

    if (kind === 'CREATE_NOTIFICATION') {
      let recipientId = cfg.notificationUserId ?? standardOwnerUserId ?? undefined;
      if (!recipientId && exec.record_id && !isStandardObject) {
        recipientId = (
          await client.query<{ owner_user_id: string }>(
            `SELECT owner_user_id FROM sv_data.dynamic_record WHERE tenant_id = $1 AND id = $2`,
            [tenantId, exec.record_id]
          )
        ).rows[0]?.owner_user_id;
      }
      recipientId = recipientId ?? ctx.userId;
      await client.query(
        `INSERT INTO sv_data.in_app_notification (
           tenant_id, user_id, title, body, category, link_object_api_name, link_record_id
         ) VALUES ($1,$2,$3,$4,'AUTOMATION',$5,$6)`,
        [
          tenantId,
          recipientId,
          cfg.notificationTitle ?? `Workflow Alert (${node.label})`,
          cfg.notificationBody ?? `Triggered on record ${String(currentData['record_number'] ?? currentData['name'] ?? '')}`,
          objectApiName,
          exec.record_id
        ]
      );
      await this.logStep(client, tenantId, exec.id, node, 'COMPLETED', {}, { notifiedUserId: recipientId });
      return;
    }

    if (kind === 'CREATE_TASK') {
      let assignee = cfg.taskAssignedToUserId ?? standardOwnerUserId ?? undefined;
      if (!assignee && exec.record_id && !isStandardObject) {
        assignee = (
          await client.query<{ owner_user_id: string }>(
            `SELECT owner_user_id FROM sv_data.dynamic_record WHERE tenant_id = $1 AND id = $2`,
            [tenantId, exec.record_id]
          )
        ).rows[0]?.owner_user_id;
      }
      assignee = assignee ?? ctx.userId;
      const dueDate =
        typeof cfg.taskDueDays === 'number'
          ? new Date(Date.now() + cfg.taskDueDays * 86400_000).toISOString().slice(0, 10)
          : null;
      const task = (
        await client.query<{ id: string }>(
          `INSERT INTO sv_data.workflow_task (
             tenant_id, execution_id, object_id, record_id, assigned_to_user_id, created_by_user_id,
             title, description, priority, due_date
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::date)
           RETURNING id`,
          [
            tenantId,
            exec.id,
            exec.object_id,
            exec.record_id,
            assignee,
            ctx.userId,
            cfg.taskTitle ?? node.label,
            cfg.taskDescription ?? '',
            cfg.taskPriority ?? 'MEDIUM',
            dueDate
          ]
        )
      ).rows[0]!;
      await this.logStep(client, tenantId, exec.id, node, 'COMPLETED', {}, { taskId: task.id });
      return;
    }

    if (kind === 'CREATE_RECORD') {
      const targetApi = cfg.targetObjectApiName ?? objectApiName;
      if (!targetApi) throw new BadRequestException('CREATE_RECORD requires targetObjectApiName');
      const created = await this.recordsService.createRecord(
        client,
        tenantId,
        ctx,
        targetApi,
        {
          name: cfg.fieldValuesJson?.['name'] ? String(cfg.fieldValuesJson['name']) : undefined,
          data: Object.fromEntries(Object.entries(cfg.fieldValuesJson ?? {}).filter(([k]) => k !== 'name'))
        },
        { depth: exec.depth, correlationId: `${exec.correlation_id}:node:${node.id}` }
      );
      await this.logStep(client, tenantId, exec.id, node, 'COMPLETED', cfg.fieldValuesJson ?? {}, { createdId: created.id });
      return;
    }

    if (kind === 'UPDATE_RECORD' || kind === 'ASSIGN_OWNER') {
      const targetApi = cfg.targetObjectApiName ?? objectApiName;
      if (!targetApi || !exec.record_id) {
        throw new BadRequestException(`${kind} requires active object_id and record_id`);
      }
      if (isStandardObject && !cfg.targetObjectApiName) {
        throw new BadRequestException(`${kind} on relational standard object ${targetApi} is not permitted inside background automation`);
      }
      const latest = await this.recordsService.getRecord(client, tenantId, ctx, targetApi, exec.record_id);
      const updated = await this.recordsService.updateRecord(
        client,
        tenantId,
        ctx,
        targetApi,
        exec.record_id,
        {
          version: latest.record.version,
          ...(kind === 'ASSIGN_OWNER' && cfg.ownerUserId ? { ownerUserId: cfg.ownerUserId } : {}),
          ...(cfg.fieldValuesJson ? { data: cfg.fieldValuesJson } : {})
        },
        { depth: exec.depth, correlationId: `${exec.correlation_id}:node:${node.id}` }
      );
      await this.logStep(
        client,
        tenantId,
        exec.id,
        node,
        'COMPLETED',
        cfg.fieldValuesJson ?? {},
        { updatedVersion: updated.version }
      );
      return;
    }

    if (kind === 'SUBMIT_APPROVAL') {
      if (!exec.object_id || !exec.record_id || !cfg.approvalProcessId) {
        throw new BadRequestException('SUBMIT_APPROVAL requires object_id, record_id & approvalProcessId');
      }
      const req = await this.approvalService.submitApproval(client, tenantId, ctx, {
        processId: cfg.approvalProcessId,
        objectId: exec.object_id,
        recordId: exec.record_id,
        executionId: exec.id
      });
      await this.logStep(client, tenantId, exec.id, node, 'WAITING', {}, { approvalRequestId: req.id });
      return;
    }

    throw new BadRequestException(`Unsupported actionKind: ${String(kind)}`);
  }

  private async logStep(
    client: PoolClient,
    tenantId: string,
    executionId: string,
    node: WorkflowNodeDto,
    status: WorkflowExecutionStepDto['status'],
    inputJson: Record<string, unknown>,
    outputJson: Record<string, unknown>,
    errorMessage?: string
  ): Promise<void> {
    await client.query(
      `INSERT INTO sv_data.workflow_execution_step (
         tenant_id, execution_id, node_id, node_type, node_label, status, input_json, output_json, error_message
       ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9)`,
      [
        tenantId,
        executionId,
        node.id,
        node.type,
        node.label,
        status,
        JSON.stringify(inputJson),
        JSON.stringify(outputJson),
        errorMessage ?? null
      ]
    );
  }
}
