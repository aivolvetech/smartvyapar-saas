/* eslint-disable @typescript-eslint/no-explicit-any */
import { createHash, randomBytes } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import type { PoolClient } from 'pg';
import type {
  VyaparAiActionAuditDto,
  VyaparAiActionPlanDto,
  VyaparAiActionPreviewDto,
  VyaparAiLanguage,
  VyaparAiWorkflowPlanDto,
  VyaparAiWorkflowStepDto
} from '@sv/shared-types';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import type { TenantAiConfigRecord } from './ai-provider-adapter.service.js';
import {
  BusinessActionRegistryService,
  buildActionRuntime
} from './business-action-registry.service.js';

export interface ProposedWorkflowStepInput {
  actionId: string;
  title?: string;
  rawInput: Record<string, unknown>;
  dependsOnStepNumbers?: number[];
  inputBindings?: Record<string, { fromStepNumber: number; field: string }>;
}

const CONFIRMATION_TTL_MINUTES = 15;

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
    a.localeCompare(b)
  );
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function resolveTemplateBindings(
  rawInput: Record<string, unknown>,
  inputBindings: Record<string, { fromStepNumber: number; field: string }> | undefined,
  priorResults: Map<number, Record<string, unknown>>
): Record<string, unknown> {
  if (!inputBindings) return { ...rawInput };
  const resolved: Record<string, unknown> = { ...rawInput };
  for (const [targetKey, binding] of Object.entries(inputBindings)) {
    const srcData = priorResults.get(binding.fromStepNumber);
    if (srcData && srcData[binding.field] !== undefined) {
      resolved[targetKey] = srcData[binding.field];
    }
  }
  return resolved;
}

@Injectable()
export class ActionWorkflowEngineService {
  constructor(
    @Inject(BusinessActionRegistryService)
    private readonly registry: BusinessActionRegistryService
  ) {}

  async checkAndConsumeDailyActionLimit(
    client: PoolClient,
    tenantId: string,
    dailyActionLimit: number
  ): Promise<void> {
    const countRow = (
      await client.query<{ count: string }>(
        `SELECT count(*)::text
         FROM sv_data.ai_action_audit
         WHERE tenant_id = $1
           AND event_type = 'ACTION_EXECUTED'
           AND created_at >= date_trunc('day', now())`,
        [tenantId]
      )
    ).rows[0];
    const used = Number(countRow?.count ?? '0');
    if (used >= dailyActionLimit) {
      throw new ForbiddenException(
        `Daily AI action execution limit (${dailyActionLimit}) reached for this tenant.`
      );
    }
  }

  async writeAudit(
    client: PoolClient,
    params: {
      tenantId: string;
      userId: string;
      conversationId?: string | null;
      actionPlanId?: string | null;
      workflowPlanId?: string | null;
      actionId?: string | null;
      eventType: string;
      actorAal?: 'aal1' | 'aal2';
      outcome: 'SUCCESS' | 'DENIED' | 'FAILED' | 'CANCELLED' | 'EXPIRED';
      payloadHash?: string | null;
      recordRefs?: unknown[];
      details?: Record<string, unknown>;
    }
  ): Promise<void> {
    await client.query(
      `INSERT INTO sv_data.ai_action_audit
         (tenant_id, user_id, conversation_id, action_plan_id, workflow_plan_id, action_id, event_type, actor_aal, outcome, record_refs_json, details_json)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11::jsonb)`,
      [
        params.tenantId,
        params.userId,
        params.conversationId ?? null,
        params.actionPlanId ?? null,
        params.workflowPlanId ?? null,
        params.actionId ?? 'system',
        params.eventType,
        params.actorAal ?? 'aal1',
        params.outcome,
        JSON.stringify(params.recordRefs ?? []),
        JSON.stringify({ ...(params.details ?? {}), ...(params.payloadHash ? { payloadHash: params.payloadHash } : {}) })
      ]
    );
  }

  async createSingleActionPlan(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    config: TenantAiConfigRecord,
    params: {
      conversationId?: string | null;
      actionId: string;
      rawInput: Record<string, unknown>;
      actorAal?: 'aal1' | 'aal2';
      language: VyaparAiLanguage;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
      providerUsed: string;
      idempotencyKey: string;
    }
  ): Promise<{
    plan: VyaparAiActionPlanDto;
    clarificationPrompt?: string;
    clarificationOptions?: string[];
    missingFields?: string[];
  }> {
    const runtime = buildActionRuntime(client, ctx, {
      actorAal: params.actorAal,
      language: params.language,
      organizationId: params.organizationId,
      branchId: params.branchId,
      warehouseId: params.warehouseId,
      idempotencyKey: params.idempotencyKey
    });

    const { definition, validation, preview } = await this.registry.validateAndPreview(
      runtime,
      config,
      params.actionId,
      params.rawInput
    );

    const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MINUTES * 60_000).toISOString();
    const effectiveRequiresMfa = this.registry.isActionMfaRequired(ctx, definition);

    if (!validation.valid || !preview) {
      const state = validation.missingFields?.length ? 'CLARIFICATION_REQUIRED' : 'FAILED';
      const emptyHash = sha256Hex(canonicalJson({ actionId: definition.actionId, rawInput: params.rawInput }));
      const inserted = (
        await client.query<any>(
          `INSERT INTO sv_data.ai_action_plan
             (tenant_id, user_id, conversation_id, action_id, action_version, category, risk_level, status,
              language, organization_id, branch_id, warehouse_id, raw_intent, validated_payload_json,
              payload_hash, clarification_json, error_message, requires_mfa, requires_approval, expires_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14::jsonb,$15,$16::jsonb,$17,$18,$19,$20::timestamptz)
           RETURNING *`,
          [
            ctx.tenantId,
            ctx.userId,
            params.conversationId ?? null,
            definition.actionId,
            definition.version,
            definition.category,
            definition.riskLevel,
            state,
            params.language,
            params.organizationId ?? null,
            params.branchId ?? null,
            params.warehouseId ?? null,
            definition.actionId,
            JSON.stringify(params.rawInput),
            emptyHash,
            JSON.stringify({
              prompt: validation.clarificationPrompt ?? 'Clarification required',
              missingFields: validation.missingFields ?? [],
              options: validation.clarificationOptions ?? []
            }),
            validation.validationErrors?.join('; ') ?? validation.clarificationPrompt ?? 'Clarification required',
            effectiveRequiresMfa,
            definition.supportsApprovalWorkflow,
            expiresAt
          ]
        )
      ).rows[0]!;
      await this.writeAudit(client, {
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        conversationId: params.conversationId,
        actionPlanId: inserted.id,
        actionId: definition.actionId,
        eventType: 'ACTION_VALIDATION_INCOMPLETE',
        actorAal: params.actorAal,
        outcome: 'DENIED',
        details: { missingFields: validation.missingFields ?? [], errors: validation.validationErrors ?? [] }
      });
      return {
        plan: this.mapActionPlanRow(inserted, null),
        clarificationPrompt: validation.clarificationPrompt,
        clarificationOptions: validation.clarificationOptions,
        missingFields: validation.missingFields
      };
    }

    const payloadHash = sha256Hex(canonicalJson({ actionId: definition.actionId, payload: preview.payload ?? {} }));
    const rawToken = randomBytes(24).toString('base64url');
    const tokenHash = sha256Hex(rawToken);

    const inserted = (
      await client.query<any>(
        `INSERT INTO sv_data.ai_action_plan
           (tenant_id, user_id, conversation_id, action_id, action_version, category, risk_level, status,
            language, organization_id, branch_id, warehouse_id, raw_intent, validated_payload_json,
            payload_hash, preview_json, requires_mfa, requires_approval, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,'CONFIRMATION_REQUIRED',$8,$9,$10,$11,$12,$13::jsonb,$14,$15::jsonb,$16,$17,$18::timestamptz)
         RETURNING *`,
        [
          ctx.tenantId,
          ctx.userId,
          params.conversationId ?? null,
          definition.actionId,
          definition.version,
          definition.category,
          definition.riskLevel,
          params.language,
          params.organizationId ?? null,
          params.branchId ?? null,
          params.warehouseId ?? null,
          definition.actionId,
          JSON.stringify(params.rawInput),
          payloadHash,
          JSON.stringify(preview),
          effectiveRequiresMfa,
          definition.supportsApprovalWorkflow,
          expiresAt
        ]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_data.ai_action_confirmation
         (tenant_id, user_id, action_plan_id, token_hash, payload_hash, confirmed_aal, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz)`,
      [ctx.tenantId, ctx.userId, inserted.id, tokenHash, payloadHash, params.actorAal ?? 'aal1', expiresAt]
    );

    await this.writeAudit(client, {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      conversationId: params.conversationId,
      actionPlanId: inserted.id,
      actionId: definition.actionId,
      eventType: 'ACTION_PREVIEW_CREATED',
      actorAal: params.actorAal,
      outcome: 'SUCCESS',
      payloadHash,
      details: { riskLevel: definition.riskLevel, requiresMfa: effectiveRequiresMfa, provider: params.providerUsed }
    });

    return {
      plan: this.mapActionPlanRow(inserted, rawToken)
    };
  }

  async confirmAndExecuteActionPlan(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    config: TenantAiConfigRecord,
    params: {
      actionPlanId: string;
      confirmationToken: string;
      payloadHash: string;
      actorAal?: 'aal1' | 'aal2';
      language: VyaparAiLanguage;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
    }
  ): Promise<VyaparAiActionPlanDto> {
    const plan = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_action_plan
         WHERE tenant_id = $1 AND user_id = $2 AND id = $3
         FOR UPDATE`,
        [ctx.tenantId, ctx.userId, params.actionPlanId]
      )
    ).rows[0];
    if (!plan) {
      throw new NotFoundException('Action plan not found.');
    }
    if (plan.status === 'SUCCEEDED') {
      throw new ConflictException('This action confirmation has already been executed.');
    }
    if (plan.status === 'CANCELLED') {
      throw new ConflictException('This action plan was cancelled.');
    }
    if (plan.status === 'EXPIRED' || (plan.expires_at && new Date(plan.expires_at).getTime() <= Date.now())) {
      await client.query(
        `UPDATE sv_data.ai_action_plan SET status = 'EXPIRED', updated_at = now() WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, plan.id]
      );
      throw new ConflictException('Action confirmation expired. Please request a fresh preview.');
    }
    if (plan.status !== 'CONFIRMATION_REQUIRED') {
      throw new ConflictException(`Action plan is not awaiting confirmation (status: ${plan.status}).`);
    }
    if (plan.payload_hash !== params.payloadHash) {
      await this.writeAudit(client, {
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        actionPlanId: plan.id,
        actionId: plan.action_id,
        eventType: 'ACTION_CONFIRMATION_TAMPERED',
        actorAal: params.actorAal,
        outcome: 'DENIED',
        payloadHash: params.payloadHash,
        details: { expectedHash: plan.payload_hash }
      });
      throw new ForbiddenException('Payload hash mismatch: preview was modified or tampered with.');
    }

    const tokenHash = sha256Hex(params.confirmationToken);
    const conf = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_action_confirmation
         WHERE tenant_id = $1 AND user_id = $2 AND action_plan_id = $3 AND token_hash = $4
         FOR UPDATE`,
        [ctx.tenantId, ctx.userId, plan.id, tokenHash]
      )
    ).rows[0];
    if (!conf) {
      throw new ForbiddenException('Invalid action confirmation token.');
    }
    if (conf.consumed_at) {
      throw new ConflictException('Action confirmation token has already been used.');
    }
    if (new Date(conf.expires_at).getTime() <= Date.now()) {
      throw new ConflictException('Action confirmation token has expired.');
    }

    await this.checkAndConsumeDailyActionLimit(client, ctx.tenantId, config.daily_action_limit ?? 100);

    const consumed = await client.query<{ id: string }>(
      `UPDATE sv_data.ai_action_confirmation
       SET consumed_at = now(), confirmed_aal = $3
       WHERE tenant_id = $1 AND id = $2 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
       RETURNING id`,
      [ctx.tenantId, conf.id, params.actorAal ?? 'aal1']
    );
    if (!consumed.rowCount) {
      throw new ConflictException('Action confirmation token was already consumed, revoked, or expired.');
    }
    await client.query(
      `UPDATE sv_data.ai_action_plan SET status = 'EXECUTING', confirmed_at = now(), updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [ctx.tenantId, plan.id]
    );

    const runtime = buildActionRuntime(client, ctx, {
      actorAal: params.actorAal,
      language: params.language,
      organizationId: params.organizationId ?? plan.organization_id ?? null,
      branchId: params.branchId ?? plan.branch_id ?? null,
      warehouseId: params.warehouseId ?? plan.warehouse_id ?? null,
      idempotencyKey: `ai-action:${plan.id}`
    });

    try {
      const { result } = await this.registry.executeAuthorized(
        runtime,
        config,
        plan.action_id,
        plan.validated_payload_json ?? {}
      );
      const updated = (
        await client.query<any>(
          `UPDATE sv_data.ai_action_plan
           SET status = 'SUCCEEDED',
               result_json = $3::jsonb,
               executed_at = now(),
               updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING *`,
          [ctx.tenantId, plan.id, JSON.stringify(result)]
        )
      ).rows[0]!;

      await this.writeAudit(client, {
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        conversationId: plan.conversation_id,
        actionPlanId: plan.id,
        actionId: plan.action_id,
        eventType: 'ACTION_EXECUTED',
        actorAal: params.actorAal,
        outcome: 'SUCCESS',
        payloadHash: plan.payload_hash,
        recordRefs: result.recordReferences
      });

      return this.mapActionPlanRow(updated, null);
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : 'Action execution failed';
      await this.writeAudit(client, {
        tenantId: ctx.tenantId,
        userId: ctx.userId,
        conversationId: plan.conversation_id,
        actionPlanId: plan.id,
        actionId: plan.action_id,
        eventType: 'ACTION_EXECUTION_FAILED',
        actorAal: params.actorAal,
        outcome: 'FAILED',
        payloadHash: plan.payload_hash,
        details: { error: errMsg }
      });
      throw error;
    }
  }

  async cancelActionPlan(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    actionPlanId: string
  ): Promise<VyaparAiActionPlanDto> {
    const plan = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_action_plan WHERE tenant_id = $1 AND user_id = $2 AND id = $3 FOR UPDATE`,
        [ctx.tenantId, ctx.userId, actionPlanId]
      )
    ).rows[0];
    if (!plan) throw new NotFoundException('Action plan not found.');
    if (['SUCCEEDED', 'CANCELLED'].includes(plan.status)) {
      throw new ConflictException(`Cannot cancel action plan in status ${plan.status}.`);
    }
    const updated = (
      await client.query<any>(
        `UPDATE sv_data.ai_action_plan SET status = 'CANCELLED', updated_at = now() WHERE tenant_id = $1 AND id = $2 RETURNING *`,
        [ctx.tenantId, actionPlanId]
      )
    ).rows[0]!;
    await this.writeAudit(client, {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      conversationId: plan.conversation_id,
      actionPlanId: plan.id,
      actionId: plan.action_id,
      eventType: 'ACTION_CANCELLED',
      outcome: 'CANCELLED'
    });
    return this.mapActionPlanRow(updated, null);
  }

  async createWorkflowPlan(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    config: TenantAiConfigRecord,
    params: {
      conversationId?: string | null;
      title: string;
      goalSummary?: string;
      steps: ProposedWorkflowStepInput[];
      actorAal?: 'aal1' | 'aal2';
      language: VyaparAiLanguage;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
      idempotencyKey: string;
    }
  ): Promise<VyaparAiWorkflowPlanDto> {
    if (!config.action_agent_enabled || !config.multi_step_workflow_enabled) {
      throw new ForbiddenException(
        'Multi-step AI workflow execution is disabled for this tenant.'
      );
    }
    if (params.steps.length === 0) {
      throw new BadRequestException('Workflow plan requires at least one step.');
    }
    const maxSteps = config.max_workflow_steps ?? 6;
    if (params.steps.length > maxSteps) {
      throw new ForbiddenException(
        `Workflow has ${params.steps.length} steps, exceeding tenant maxWorkflowSteps (${maxSteps}).`
      );
    }

    const runtime = buildActionRuntime(client, ctx, {
      actorAal: params.actorAal,
      language: params.language,
      organizationId: params.organizationId,
      branchId: params.branchId,
      warehouseId: params.warehouseId,
      idempotencyKey: params.idempotencyKey
    });

    const stepSnapshots: Array<{
      stepIndex: number;
      stepKey: string;
      def: ReturnType<BusinessActionRegistryService['getDefinition']>;
      stepInput: ProposedWorkflowStepInput;
      preview: VyaparAiActionPreviewDto | null;
    }> = [];

    for (let i = 0; i < params.steps.length; i++) {
      const stepInput = params.steps[i]!;
      const def = this.registry.getDefinition(stepInput.actionId);
      this.registry.assertActionAuthorized(ctx, config, def, { requireMfaNow: false, actorAal: params.actorAal });

      let preview: VyaparAiActionPreviewDto | null = null;
      if (!stepInput.inputBindings || Object.keys(stepInput.inputBindings).length === 0) {
        const check = await this.registry.validateAndPreview(runtime, config, def.actionId, stepInput.rawInput);
        preview = check.preview;
      } else {
        const effectiveRequiresMfa = this.registry.isActionMfaRequired(ctx, def);
        preview = {
          actionId: def.actionId,
          actionVersion: def.version,
          category: def.category,
          riskLevel: def.riskLevel,
          title: stepInput.title ?? def.title,
          summary: `${def.title} (receives output from step(s) ${[...new Set(Object.values(stepInput.inputBindings).map((b) => b.fromStepNumber))].join(', ')})`,
          resolvedRecords: [],
          requiredApprovals: effectiveRequiresMfa ? ['MFA (AAL2)'] : [],
          warnings: [],
          dependencies: (stepInput.dependsOnStepNumbers ?? []).map((n) => `step_${n}`),
          requiresMfa: effectiveRequiresMfa,
          expiresAt: new Date(Date.now() + CONFIRMATION_TTL_MINUTES * 60_000).toISOString(),
          payload: stepInput.rawInput
        };
      }
      stepSnapshots.push({ stepIndex: i, stepKey: `step_${i + 1}`, def, stepInput, preview });
    }

    const payloadHash = sha256Hex(
      canonicalJson(
        stepSnapshots.map((s) => ({
          stepIndex: s.stepIndex,
          actionId: s.def.actionId,
          rawInput: s.stepInput.rawInput,
          inputBindings: s.stepInput.inputBindings ?? null
        }))
      )
    );
    const expiresAt = new Date(Date.now() + CONFIRMATION_TTL_MINUTES * 60_000).toISOString();
    const rawToken = randomBytes(24).toString('base64url');
    const tokenHash = sha256Hex(rawToken);

    const wfRow = (
      await client.query<any>(
        `INSERT INTO sv_data.ai_workflow_plan
           (tenant_id, user_id, conversation_id, title, status, step_count, current_step_index, payload_hash, expires_at)
         VALUES ($1,$2,$3,$4,'CONFIRMATION_REQUIRED',$5,0,$6,$7::timestamptz)
         RETURNING *`,
        [
          ctx.tenantId,
          ctx.userId,
          params.conversationId ?? null,
          params.title,
          stepSnapshots.length,
          payloadHash,
          expiresAt
        ]
      )
    ).rows[0]!;

    const stepRows: any[] = [];
    for (const s of stepSnapshots) {
      const insertedStep = (
        await client.query<any>(
          `INSERT INTO sv_data.ai_workflow_step
             (tenant_id, workflow_plan_id, user_id, step_index, step_key, depends_on_steps, action_id, action_version,
              status, input_template_json, preview_json, compensation_action_id)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PENDING',$9::jsonb,$10::jsonb,$11)
           RETURNING *`,
          [
            ctx.tenantId,
            wfRow.id,
            ctx.userId,
            s.stepIndex,
            s.stepKey,
            (s.stepInput.dependsOnStepNumbers ?? []).map((n) => `step_${n}`),
            s.def.actionId,
            s.def.version,
            JSON.stringify({
              rawInput: s.stepInput.rawInput,
              inputBindings: s.stepInput.inputBindings ?? {}
            }),
            s.preview ? JSON.stringify(s.preview) : null,
            s.def.reversalActionId
          ]
        )
      ).rows[0]!;
      stepRows.push(insertedStep);
    }

    await client.query(
      `INSERT INTO sv_data.ai_action_confirmation
         (tenant_id, user_id, workflow_plan_id, token_hash, payload_hash, confirmed_aal, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7::timestamptz)`,
      [ctx.tenantId, ctx.userId, wfRow.id, tokenHash, payloadHash, params.actorAal ?? 'aal1', expiresAt]
    );

    await this.writeAudit(client, {
      tenantId: ctx.tenantId,
      userId: ctx.userId,
      conversationId: params.conversationId,
      workflowPlanId: wfRow.id,
      actionId: 'workflow.plan',
      eventType: 'WORKFLOW_PREVIEW_CREATED',
      actorAal: params.actorAal,
      outcome: 'SUCCESS',
      payloadHash,
      details: { stepCount: stepSnapshots.length }
    });

    return this.mapWorkflowPlanRow(wfRow, stepRows, rawToken);
  }

  async confirmAndExecuteWorkflowPlan(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    config: TenantAiConfigRecord,
    params: {
      workflowPlanId: string;
      confirmationToken: string;
      payloadHash: string;
      actorAal?: 'aal1' | 'aal2';
      language: VyaparAiLanguage;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
    }
  ): Promise<VyaparAiWorkflowPlanDto> {
    if (!config.action_agent_enabled || !config.multi_step_workflow_enabled) {
      throw new ForbiddenException('Multi-step AI workflow execution is disabled for this tenant.');
    }
    const wf = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_workflow_plan WHERE tenant_id = $1 AND user_id = $2 AND id = $3 FOR UPDATE`,
        [ctx.tenantId, ctx.userId, params.workflowPlanId]
      )
    ).rows[0];
    if (!wf) throw new NotFoundException('Workflow plan not found.');
    if (wf.status === 'SUCCEEDED') throw new ConflictException('Workflow plan has already completed.');
    if (wf.status === 'CANCELLED') throw new ConflictException('Workflow plan was cancelled.');
    if (wf.expires_at && new Date(wf.expires_at).getTime() <= Date.now()) {
      await client.query(
        `UPDATE sv_data.ai_workflow_plan SET status = 'EXPIRED', updated_at = now() WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, wf.id]
      );
      throw new ConflictException('Workflow confirmation expired.');
    }
    if (wf.payload_hash !== params.payloadHash) {
      throw new ForbiddenException('Workflow payload hash mismatch.');
    }

    const tokenHash = sha256Hex(params.confirmationToken);
    const conf = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_action_confirmation
         WHERE tenant_id = $1 AND user_id = $2 AND workflow_plan_id = $3 AND token_hash = $4
         FOR UPDATE`,
        [ctx.tenantId, ctx.userId, wf.id, tokenHash]
      )
    ).rows[0];
    if (!conf || conf.consumed_at) {
      throw new ConflictException('Workflow confirmation token is invalid or already consumed.');
    }

    await this.checkAndConsumeDailyActionLimit(client, ctx.tenantId, config.daily_action_limit ?? 100);

    const wfConsumed = await client.query<{ id: string }>(
      `UPDATE sv_data.ai_action_confirmation
       SET consumed_at = now(), confirmed_aal = $3
       WHERE tenant_id = $1 AND id = $2 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
       RETURNING id`,
      [ctx.tenantId, conf.id, params.actorAal ?? 'aal1']
    );
    if (!wfConsumed.rowCount) {
      throw new ConflictException('Workflow confirmation token was already consumed, revoked, or expired.');
    }
    await client.query(
      `UPDATE sv_data.ai_workflow_plan SET status = 'EXECUTING', confirmed_at = now(), updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [ctx.tenantId, wf.id]
    );

    const steps = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_workflow_step WHERE tenant_id = $1 AND workflow_plan_id = $2 ORDER BY step_index ASC FOR UPDATE`,
        [ctx.tenantId, wf.id]
      )
    ).rows;

    const priorResults = new Map<number, Record<string, unknown>>();
    let completedCount = 0;

    for (const step of steps) {
      const stepNum = Number(step.step_index) + 1;
      if (step.status === 'SUCCEEDED') {
        priorResults.set(stepNum, step.result_json?.data ?? {});
        completedCount += 1;
        continue;
      }

      const inputEnvelope = (step.input_template_json ?? {}) as {
        rawInput?: Record<string, unknown>;
        inputBindings?: Record<string, { fromStepNumber: number; field: string }>;
      };
      const boundInput = resolveTemplateBindings(
        inputEnvelope.rawInput ?? {},
        inputEnvelope.inputBindings,
        priorResults
      );

      const stepRuntime = buildActionRuntime(client, ctx, {
        actorAal: params.actorAal,
        language: params.language,
        organizationId: params.organizationId,
        branchId: params.branchId,
        warehouseId: params.warehouseId,
        idempotencyKey: `ai-wf:${wf.id}:step:${stepNum}`
      });

      await client.query(
        `UPDATE sv_data.ai_workflow_step SET status = 'EXECUTING', updated_at = now() WHERE tenant_id = $1 AND id = $2`,
        [ctx.tenantId, step.id]
      );

      try {
        const { result } = await this.registry.executeAuthorized(
          stepRuntime,
          config,
          step.action_id,
          boundInput
        );
        await client.query(
          `UPDATE sv_data.ai_workflow_step
           SET status = 'SUCCEEDED', result_json = $3::jsonb, updated_at = now()
           WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenantId, step.id, JSON.stringify(result)]
        );
        priorResults.set(stepNum, result.data ?? {});
        completedCount += 1;
        await this.writeAudit(client, {
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          conversationId: wf.conversation_id,
          workflowPlanId: wf.id,
          actionId: step.action_id,
          eventType: 'ACTION_EXECUTED',
          actorAal: params.actorAal,
          outcome: 'SUCCESS',
          recordRefs: result.recordReferences,
          details: { stepIndex: step.step_index }
        });
      } catch (error) {
        const errMsg = error instanceof Error ? error.message : 'Step execution failed';
        await client.query(
          `UPDATE sv_data.ai_workflow_step
           SET status = 'FAILED', error_message = $3, updated_at = now()
           WHERE tenant_id = $1 AND id = $2`,
          [ctx.tenantId, step.id, errMsg]
        );
        await this.writeAudit(client, {
          tenantId: ctx.tenantId,
          userId: ctx.userId,
          conversationId: wf.conversation_id,
          workflowPlanId: wf.id,
          actionId: step.action_id,
          eventType: 'WORKFLOW_STEP_FAILED',
          actorAal: params.actorAal,
          outcome: 'FAILED',
          details: { stepIndex: step.step_index, error: errMsg }
        });
        throw error;
      }
    }

    const updatedWf = (
      await client.query<any>(
        `UPDATE sv_data.ai_workflow_plan
         SET status = 'SUCCEEDED', current_step_index = $3, completed_at = now(), updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING *`,
        [ctx.tenantId, wf.id, completedCount]
      )
    ).rows[0]!;

    const finalSteps = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_workflow_step WHERE tenant_id = $1 AND workflow_plan_id = $2 ORDER BY step_index ASC`,
        [ctx.tenantId, wf.id]
      )
    ).rows;

    return this.mapWorkflowPlanRow(updatedWf, finalSteps, null);
  }

  async cancelWorkflowPlan(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    workflowPlanId: string
  ): Promise<VyaparAiWorkflowPlanDto> {
    const wf = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_workflow_plan WHERE tenant_id = $1 AND user_id = $2 AND id = $3 FOR UPDATE`,
        [ctx.tenantId, ctx.userId, workflowPlanId]
      )
    ).rows[0];
    if (!wf) throw new NotFoundException('Workflow plan not found.');
    if (['SUCCEEDED', 'CANCELLED'].includes(wf.status)) {
      throw new ConflictException(`Cannot cancel workflow in status ${wf.status}.`);
    }
    const updated = (
      await client.query<any>(
        `UPDATE sv_data.ai_workflow_plan SET status = 'CANCELLED', updated_at = now() WHERE tenant_id = $1 AND id = $2 RETURNING *`,
        [ctx.tenantId, workflowPlanId]
      )
    ).rows[0]!;
    await client.query(
      `UPDATE sv_data.ai_workflow_step SET status = 'CANCELLED', updated_at = now()
       WHERE tenant_id = $1 AND workflow_plan_id = $2 AND status = 'PENDING'`,
      [ctx.tenantId, workflowPlanId]
    );
    const steps = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_workflow_step WHERE tenant_id = $1 AND workflow_plan_id = $2 ORDER BY step_index ASC`,
        [ctx.tenantId, workflowPlanId]
      )
    ).rows;
    return this.mapWorkflowPlanRow(updated, steps, null);
  }

  async listActionHistory(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    limit = 50
  ): Promise<{
    actions: VyaparAiActionPlanDto[];
    workflows: VyaparAiWorkflowPlanDto[];
    audits: VyaparAiActionAuditDto[];
  }> {
    const actionRows = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_action_plan
         WHERE tenant_id = $1 AND user_id = $2
         ORDER BY created_at DESC LIMIT $3`,
        [ctx.tenantId, ctx.userId, Math.min(limit, 100)]
      )
    ).rows;
    const wfRows = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_workflow_plan
         WHERE tenant_id = $1 AND user_id = $2
         ORDER BY created_at DESC LIMIT $3`,
        [ctx.tenantId, ctx.userId, Math.min(limit, 50)]
      )
    ).rows;
    const auditRows = (
      await client.query<any>(
        `SELECT * FROM sv_data.ai_action_audit
         WHERE tenant_id = $1 AND user_id = $2
         ORDER BY created_at DESC LIMIT $3`,
        [ctx.tenantId, ctx.userId, Math.min(limit, 100)]
      )
    ).rows;

    const workflows: VyaparAiWorkflowPlanDto[] = [];
    for (const wf of wfRows) {
      const steps = (
        await client.query<any>(
          `SELECT * FROM sv_data.ai_workflow_step WHERE tenant_id = $1 AND workflow_plan_id = $2 ORDER BY step_index ASC`,
          [ctx.tenantId, wf.id]
        )
      ).rows;
      workflows.push(this.mapWorkflowPlanRow(wf, steps, null));
    }

    return {
      actions: actionRows.map((row) => this.mapActionPlanRow(row, null)),
      workflows,
      audits: auditRows.map((row) => ({
        id: row.id,
        action_plan_id: row.action_plan_id,
        workflow_plan_id: row.workflow_plan_id,
        action_id: row.action_id,
        event_type: row.event_type,
        actor_aal: row.actor_aal ?? 'aal1',
        outcome: row.outcome,
        record_refs_json: row.record_refs_json ?? [],
        details_json: row.details_json ?? {},
        created_at: new Date(row.created_at).toISOString()
      }))
    };
  }

  private mapActionPlanRow(row: any, confirmationToken: string | null): VyaparAiActionPlanDto {
    return {
      id: row.id,
      conversationId: row.conversation_id ?? null,
      actionId: row.action_id,
      actionVersion: row.action_version,
      category: row.category,
      riskLevel: row.risk_level,
      status: row.status,
      payloadHash: row.payload_hash,
      confirmationToken,
      preview: row.preview_json ?? null,
      clarification: row.clarification_json ?? null,
      result: row.result_json ?? null,
      errorMessage: row.error_message ?? null,
      requiresMfa: Boolean(row.requires_mfa),
      requiresApproval: Boolean(row.requires_approval),
      expiresAt: new Date(row.expires_at).toISOString(),
      confirmedAt: row.confirmed_at ? new Date(row.confirmed_at).toISOString() : null,
      executedAt: row.executed_at ? new Date(row.executed_at).toISOString() : null,
      createdAt: new Date(row.created_at).toISOString()
    };
  }

  private mapWorkflowPlanRow(
    wf: any,
    stepRows: any[],
    confirmationToken: string | null
  ): VyaparAiWorkflowPlanDto {
    return {
      id: wf.id,
      conversationId: wf.conversation_id ?? null,
      title: wf.title,
      status: wf.status,
      stepCount: Number(wf.step_count),
      currentStepIndex: Number(wf.current_step_index),
      payloadHash: wf.payload_hash,
      confirmationToken,
      expiresAt: new Date(wf.expires_at).toISOString(),
      confirmedAt: wf.confirmed_at ? new Date(wf.confirmed_at).toISOString() : null,
      completedAt: wf.completed_at ? new Date(wf.completed_at).toISOString() : null,
      steps: stepRows.map((s): VyaparAiWorkflowStepDto => ({
        id: s.id,
        stepIndex: Number(s.step_index),
        stepKey: s.step_key,
        dependsOnSteps: (s.depends_on_steps ?? []) as string[],
        actionId: s.action_id,
        actionVersion: s.action_version,
        status: s.status,
        preview: s.preview_json ?? null,
        result: s.result_json ?? null,
        errorMessage: s.error_message ?? null,
        compensationActionId: s.compensation_action_id ?? null,
        compensationStatus: s.compensation_status ?? null,
        retryCount: Number(s.retry_count ?? 0)
      })),
      createdAt: new Date(wf.created_at).toISOString()
    };
  }
}
