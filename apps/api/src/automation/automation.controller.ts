import { salesCatalog, type SalesKind } from '../sales/sales.schemas.js';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { validateRuleExpressionAst, validateWorkflowGraph } from '@sv/authorization';
import type {
  AuthenticatedIdentity,
  ApprovalProcessDto,
  ApprovalRequestDto,
  ApprovalStepInstanceDto,
  InAppNotificationDto,
  WorkflowDefinitionDto,
  WorkflowExecutionDto,
  WorkflowExecutionStepDto,
  WorkflowGraphDto,
  WorkflowTaskDto,
  WorkflowVersionDto
} from '@sv/shared-types';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { ApprovalService } from './approval.service.js';
import {
  AutomationEngineService,
  type MessagingProviderStatus
} from './automation-engine.service.js';
import { AutomationWorkerService } from './automation-worker.service.js';

const apiNameRegex = /^[a-z][a-z0-9_]{1,63}$/;

const triggerEnum = z.enum([
  'RECORD_CREATED',
  'RECORD_UPDATED',
  'RECORD_ARCHIVED',
  'FIELD_CHANGED',
  'MANUAL',
  'SCHEDULED',
  'DATE_BASED'
]);

const nodeSchema = z
  .object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
    type: z.enum(['START', 'DECISION', 'ACTION', 'APPROVAL', 'WAIT', 'END']),
    label: z.string().trim().min(1).max(120),
    x: z.number().finite(),
    y: z.number().finite(),
    config: z.record(z.string(), z.unknown()).default({})
  })
  .strict();

const edgeSchema = z
  .object({
    id: z.string().min(1).max(64),
    source: z.string().min(1).max(64),
    target: z.string().min(1).max(64),
    outcome: z.string().max(64).optional(),
    label: z.string().max(80).optional()
  })
  .strict();

const graphSchema = z
  .object({
    nodes: z.array(nodeSchema).max(60),
    edges: z.array(edgeSchema).max(120)
  })
  .strict();

const createWorkflowSchema = z
  .object({
    apiName: z.string().regex(apiNameRegex),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    triggerType: triggerEnum,
    objectId: z.uuid().nullable().optional(),
    triggerFieldApiName: z
      .string()
      .regex(/^[a-z][a-z0-9_]{1,48}$/)
      .nullable()
      .optional(),
    entryConditionJson: z.unknown().nullable().optional(),
    graphJson: graphSchema.optional(),
    priority: z.number().int().min(1).max(1000).optional(),
    scheduleCron: z.enum(['@hourly', '@daily']).nullable().optional(),
    dateFieldApiName: z
      .string()
      .regex(/^[a-z][a-z0-9_]{1,48}$/)
      .nullable()
      .optional(),
    dateOffsetDays: z.number().int().min(-365).max(365).optional(),
    maxDepth: z.number().int().min(1).max(5).optional()
  })
  .strict();

const updateWorkflowSchema = createWorkflowSchema.omit({ apiName: true }).partial().strict();

const cloneWorkflowSchema = z
  .object({
    apiName: z.string().regex(apiNameRegex),
    name: z.string().trim().min(1).max(120)
  })
  .strict();

const dryRunSchema = z
  .object({
    recordId: z.uuid().optional(),
    sampleData: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const manualRunSchema = z
  .object({
    recordId: z.uuid().nullable().optional(),
    idempotencyKey: z.string().trim().min(4).max(128).optional()
  })
  .strict();

const approvalStepCfgSchema = z
  .object({
    stepOrder: z.number().int().min(1).max(20),
    stepName: z.string().trim().min(1).max(100),
    approverType: z.enum(['USER', 'ROLE', 'MANAGER']),
    targetUserId: z.uuid().optional(),
    targetRoleId: z.uuid().optional()
  })
  .strict();

const approvalActionCfgSchema = z
  .object({
    actionKind: z.enum(['UPDATE_RECORD', 'CREATE_NOTIFICATION', 'CREATE_TASK']),
    fieldValuesJson: z.record(z.string(), z.unknown()).optional(),
    notificationTitle: z.string().trim().max(150).optional(),
    notificationBody: z.string().trim().max(400).optional(),
    taskTitle: z.string().trim().max(150).optional()
  })
  .strict();

const createApprovalProcessSchema = z
  .object({
    apiName: z.string().regex(apiNameRegex),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(400).optional(),
    objectId: z.uuid(),
    entryConditionJson: z.unknown().nullable().optional(),
    recordLockOnSubmit: z.boolean().optional(),
    allowRecall: z.boolean().optional(),
    allowSelfApproval: z.boolean().optional(),
    active: z.boolean().optional(),
    steps: z.array(approvalStepCfgSchema).min(1).max(10),
    onApproveActions: z.array(approvalActionCfgSchema).max(10).optional(),
    onRejectActions: z.array(approvalActionCfgSchema).max(10).optional()
  })
  .strict();

const updateApprovalProcessSchema = createApprovalProcessSchema
  .omit({ apiName: true, objectId: true })
  .partial()
  .strict();

const submitApprovalSchema = z
  .object({
    processId: z.uuid(),
    objectId: z.uuid(),
    recordId: z.uuid(),
    summary: z.string().trim().max(240).optional()
  })
  .strict();

const decideStepSchema = z
  .object({
    decision: z.enum(['APPROVED', 'REJECTED']),
    comment: z.string().trim().max(500).optional(),
    version: z.number().int().min(1).optional()
  })
  .strict();

const reassignStepSchema = z
  .object({
    newAssigneeUserId: z.uuid(),
    comment: z.string().trim().max(300).optional()
  })
  .strict();

const updateTaskSchema = z
  .object({
    status: z.enum(['OPEN', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED'])
  })
  .strict();

const setManagerSchema = z
  .object({
    managerUserId: z.uuid().nullable()
  })
  .strict();

@ApiTags('M08 Workflow, Automation & Approval Engine')
@ApiBearerAuth()
@Controller('v1/tenants/:id/automation')
export class AutomationController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Inject(ApprovalService) private readonly approvalService: ApprovalService,
    @Inject(AutomationEngineService) private readonly engine: AutomationEngineService,
    @Inject(AutomationWorkerService) private readonly worker: AutomationWorkerService
  ) {}

  private async getAllowedFieldsForObject(
    client: import('pg').PoolClient,
    tenantId: string,
    objectId: string | null
  ): Promise<Set<string>> {
    const allowed = new Set<string>(['name', 'record_number', 'created_at', 'updated_at']);
    if (!objectId) return allowed;
    const rows = (
      await client.query<{ api_name: string }>(
        `SELECT api_name FROM sv_data.custom_field_definition
         WHERE tenant_id = $1 AND object_id = $2 AND status <> 'ARCHIVED'`,
        [tenantId, objectId]
      )
    ).rows;
    for (const r of rows) allowed.add(r.api_name);
    return allowed;
  }

  @Get('workflows')
  @ApiOperation({ summary: 'List tenant workflow definitions' })
  async listWorkflows(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('search') search?: string
  ): Promise<WorkflowDefinitionDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const rows = (
        await client.query<WorkflowDefinitionDto>(
          `SELECT w.id, w.tenant_id, w.api_name, w.name, w.description, w.trigger_type, w.object_id,
                  co.api_name AS object_api_name, w.trigger_field_api_name, w.entry_condition_json,
                  w.graph_json, w.priority, w.active, w.status, w.published_version, w.schedule_cron,
                  w.next_run_at, w.date_field_api_name, w.date_offset_days, w.max_depth, w.created_by,
                  w.updated_by, w.created_at, w.updated_at
           FROM sv_data.workflow_definition w
           LEFT JOIN sv_data.custom_object_definition co ON co.tenant_id = w.tenant_id AND co.id = w.object_id
           WHERE w.tenant_id = $1
             AND ($2::text IS NULL OR w.name ILIKE $2 OR w.api_name ILIKE $2 OR w.description ILIKE $2)
           ORDER BY w.priority ASC, w.name ASC`,
          [tenantId, search?.trim() ? `%${search.trim()}%` : null]
        )
      ).rows;
      return rows;
    });
  }

  @Post('workflows')
  @ApiOperation({ summary: 'Create a draft workflow definition (requires Admin + MFA)' })
  async createWorkflow(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<WorkflowDefinitionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createWorkflowSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });

      if (data.objectId) {
        const exists = (
          await client.query(
            `SELECT 1 FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND id = $2`,
            [tenantId, data.objectId]
          )
        ).rowCount;
        if (!exists) throw new BadRequestException('Invalid objectId for tenant');
      }

      const allowedFields = await this.getAllowedFieldsForObject(
        client,
        tenantId,
        data.objectId ?? null
      );
      if (data.entryConditionJson) {
        const astRes = validateRuleExpressionAst(data.entryConditionJson, allowedFields);
        if (!astRes.valid)
          throw new BadRequestException(astRes.error ?? 'Invalid entryConditionJson');
      }

      const defaultGraph: WorkflowGraphDto = (data.graphJson as WorkflowGraphDto) ?? {
        nodes: [
          { id: 'start_1', type: 'START', label: 'Start', x: 80, y: 120, config: {} },
          { id: 'end_1', type: 'END', label: 'End', x: 380, y: 120, config: {} }
        ],
        edges: [{ id: 'e_1', source: 'start_1', target: 'end_1', outcome: 'DEFAULT' }]
      };

      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.workflow_definition WHERE tenant_id = $1 AND api_name = $2`,
          [tenantId, data.apiName]
        )
      ).rowCount;
      if (dup) throw new ConflictException(`Workflow API name ${data.apiName} already exists`);

      return (
        await client.query<WorkflowDefinitionDto>(
          `INSERT INTO sv_data.workflow_definition (
             tenant_id, api_name, name, description, trigger_type, object_id, trigger_field_api_name,
             entry_condition_json, graph_json, priority, schedule_cron, date_field_api_name,
             date_offset_days, max_depth, created_by, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$14,$15,$15)
           RETURNING id, tenant_id, api_name, name, description, trigger_type, object_id, trigger_field_api_name,
                     entry_condition_json, graph_json, priority, active, status, published_version,
                     schedule_cron, next_run_at, date_field_api_name, date_offset_days, max_depth,
                     created_by, updated_by, created_at, updated_at`,
          [
            tenantId,
            data.apiName,
            data.name,
            data.description ?? '',
            data.triggerType,
            data.objectId ?? null,
            data.triggerFieldApiName ?? null,
            data.entryConditionJson ? JSON.stringify(data.entryConditionJson) : null,
            JSON.stringify(defaultGraph),
            data.priority ?? 100,
            data.scheduleCron ?? null,
            data.dateFieldApiName ?? null,
            data.dateOffsetDays ?? 0,
            data.maxDepth ?? 3,
            identity.id
          ]
        )
      ).rows[0]!;
    });
  }

  @Patch('workflows/:workflowId')
  @ApiOperation({ summary: 'Update workflow definition draft & visual flow graph' })
  async updateWorkflow(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('workflowId') rawWfId: string,
    @Body() body: unknown
  ): Promise<WorkflowDefinitionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const workflowId = validateInput(uuidSchema, rawWfId);
    const data = validateInput(updateWorkflowSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });

      const existing = (
        await client.query<WorkflowDefinitionDto>(
          `SELECT id, object_id FROM sv_data.workflow_definition WHERE tenant_id = $1 AND id = $2`,
          [tenantId, workflowId]
        )
      ).rows[0];
      if (!existing) throw new NotFoundException('Workflow not found');

      const effectiveObjId = data.objectId === undefined ? existing.object_id : data.objectId;
      const allowedFields = await this.getAllowedFieldsForObject(client, tenantId, effectiveObjId);
      if (data.entryConditionJson) {
        const astRes = validateRuleExpressionAst(data.entryConditionJson, allowedFields);
        if (!astRes.valid)
          throw new BadRequestException(astRes.error ?? 'Invalid entryConditionJson');
      }

      return (
        await client.query<WorkflowDefinitionDto>(
          `UPDATE sv_data.workflow_definition SET
             name = COALESCE($3, name),
             description = COALESCE($4, description),
             trigger_type = COALESCE($5, trigger_type),
             object_id = CASE WHEN $6::boolean THEN $7 ELSE object_id END,
             trigger_field_api_name = COALESCE($8, trigger_field_api_name),
             entry_condition_json = CASE WHEN $9::boolean THEN $10::jsonb ELSE entry_condition_json END,
             graph_json = COALESCE($11::jsonb, graph_json),
             priority = COALESCE($12, priority),
             schedule_cron = COALESCE($13, schedule_cron),
             date_field_api_name = COALESCE($14, date_field_api_name),
             date_offset_days = COALESCE($15, date_offset_days),
             max_depth = COALESCE($16, max_depth),
             updated_by = $17,
             updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, api_name, name, description, trigger_type, object_id, trigger_field_api_name,
                     entry_condition_json, graph_json, priority, active, status, published_version,
                     schedule_cron, next_run_at, date_field_api_name, date_offset_days, max_depth,
                     created_by, updated_by, created_at, updated_at`,
          [
            tenantId,
            workflowId,
            data.name ?? null,
            data.description ?? null,
            data.triggerType ?? null,
            data.objectId !== undefined,
            data.objectId ?? null,
            data.triggerFieldApiName ?? null,
            data.entryConditionJson !== undefined,
            data.entryConditionJson ? JSON.stringify(data.entryConditionJson) : null,
            data.graphJson ? JSON.stringify(data.graphJson) : null,
            data.priority ?? null,
            data.scheduleCron ?? null,
            data.dateFieldApiName ?? null,
            data.dateOffsetDays ?? null,
            data.maxDepth ?? null,
            identity.id
          ]
        )
      ).rows[0]!;
    });
  }

  @Post('workflows/:workflowId/clone')
  @ApiOperation({ summary: 'Clone an existing workflow definition into a new draft' })
  async cloneWorkflow(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('workflowId') rawWfId: string,
    @Body() body: unknown
  ): Promise<WorkflowDefinitionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const workflowId = validateInput(uuidSchema, rawWfId);
    const data = validateInput(cloneWorkflowSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });

      const src = (
        await client.query<WorkflowDefinitionDto>(
          `SELECT * FROM sv_data.workflow_definition WHERE tenant_id = $1 AND id = $2`,
          [tenantId, workflowId]
        )
      ).rows[0];
      if (!src) throw new NotFoundException('Source workflow not found');

      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.workflow_definition WHERE tenant_id = $1 AND api_name = $2`,
          [tenantId, data.apiName]
        )
      ).rowCount;
      if (dup) throw new ConflictException(`Workflow API name ${data.apiName} already exists`);

      return (
        await client.query<WorkflowDefinitionDto>(
          `INSERT INTO sv_data.workflow_definition (
             tenant_id, api_name, name, description, trigger_type, object_id, trigger_field_api_name,
             entry_condition_json, graph_json, priority, schedule_cron, date_field_api_name,
             date_offset_days, max_depth, created_by, updated_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::jsonb,$10,$11,$12,$13,$14,$15,$15)
           RETURNING id, tenant_id, api_name, name, description, trigger_type, object_id, trigger_field_api_name,
                     entry_condition_json, graph_json, priority, active, status, published_version,
                     schedule_cron, next_run_at, date_field_api_name, date_offset_days, max_depth,
                     created_by, updated_by, created_at, updated_at`,
          [
            tenantId,
            data.apiName,
            data.name,
            src.description,
            src.trigger_type,
            src.object_id,
            src.trigger_field_api_name,
            src.entry_condition_json ? JSON.stringify(src.entry_condition_json) : null,
            JSON.stringify(src.graph_json),
            src.priority,
            src.schedule_cron,
            src.date_field_api_name,
            src.date_offset_days,
            src.max_depth,
            identity.id
          ]
        )
      ).rows[0]!;
    });
  }

  @Post('workflows/:workflowId/validate')
  @ApiOperation({ summary: 'Validate visual flow graph structure and safety before activation' })
  async validateWorkflow(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('workflowId') rawWfId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const workflowId = validateInput(uuidSchema, rawWfId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });
      const wf = (
        await client.query<WorkflowDefinitionDto>(
          `SELECT id, object_id, graph_json FROM sv_data.workflow_definition WHERE tenant_id = $1 AND id = $2`,
          [tenantId, workflowId]
        )
      ).rows[0];
      if (!wf) throw new NotFoundException('Workflow not found');
      const allowedFields = await this.getAllowedFieldsForObject(client, tenantId, wf.object_id);
      return validateWorkflowGraph(wf.graph_json, allowedFields);
    });
  }

  @Post('workflows/:workflowId/publish')
  @ApiOperation({
    summary: 'Validate, snapshot immutable workflow version, and publish active automation'
  })
  async publishWorkflow(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('workflowId') rawWfId: string
  ): Promise<WorkflowDefinitionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const workflowId = validateInput(uuidSchema, rawWfId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });

      const wf = (
        await client.query<WorkflowDefinitionDto>(
          `SELECT * FROM sv_data.workflow_definition WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, workflowId]
        )
      ).rows[0];
      if (!wf) throw new NotFoundException('Workflow not found');

      const allowedFields = await this.getAllowedFieldsForObject(client, tenantId, wf.object_id);
      const graphCheck = validateWorkflowGraph(wf.graph_json, allowedFields);
      if (!graphCheck.valid) {
        throw new BadRequestException({
          message: 'Workflow graph validation failed before publication',
          errors: graphCheck.errors
        });
      }

      const nextVer = (wf.published_version ?? 0) + 1;
      await client.query(
        `INSERT INTO sv_data.workflow_version (
           tenant_id, workflow_id, version_number, graph_json, trigger_config_json, published_by
         ) VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6)`,
        [
          tenantId,
          wf.id,
          nextVer,
          JSON.stringify(wf.graph_json),
          JSON.stringify({
            triggerType: wf.trigger_type,
            objectId: wf.object_id,
            triggerFieldApiName: wf.trigger_field_api_name,
            entryCondition: wf.entry_condition_json,
            scheduleCron: wf.schedule_cron,
            dateFieldApiName: wf.date_field_api_name,
            dateOffsetDays: wf.date_offset_days
          }),
          identity.id
        ]
      );

      const needsSchedule = wf.trigger_type === 'SCHEDULED' || wf.trigger_type === 'DATE_BASED';
      const published = (
        await client.query<WorkflowDefinitionDto>(
          `UPDATE sv_data.workflow_definition
           SET status = 'PUBLISHED',
               active = true,
               published_version = $3,
               next_run_at = CASE WHEN $4::boolean THEN COALESCE(next_run_at, now()) ELSE NULL END,
               updated_by = $5,
               updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, api_name, name, description, trigger_type, object_id, trigger_field_api_name,
                     entry_condition_json, graph_json, priority, active, status, published_version,
                     schedule_cron, next_run_at, date_field_api_name, date_offset_days, max_depth,
                     created_by, updated_by, created_at, updated_at`,
          [tenantId, wf.id, nextVer, needsSchedule, identity.id]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1,$2,'WORKFLOW_PUBLISHED','workflow',$3,$4::jsonb)`,
        [tenantId, identity.id, wf.id, JSON.stringify({ version: nextVer, apiName: wf.api_name })]
      );

      return published;
    });
  }

  @Post('workflows/:workflowId/activate')
  @ApiOperation({ summary: 'Activate published workflow' })
  async activateWorkflow(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('workflowId') rawWfId: string
  ): Promise<WorkflowDefinitionDto> {
    return this.toggleWorkflowActive(req, rawId, rawWfId, true);
  }

  @Post('workflows/:workflowId/deactivate')
  @ApiOperation({ summary: 'Deactivate workflow without losing published versions' })
  async deactivateWorkflow(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('workflowId') rawWfId: string
  ): Promise<WorkflowDefinitionDto> {
    return this.toggleWorkflowActive(req, rawId, rawWfId, false);
  }

  private async toggleWorkflowActive(
    req: Request,
    rawId: string,
    rawWfId: string,
    active: boolean
  ): Promise<WorkflowDefinitionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const workflowId = validateInput(uuidSchema, rawWfId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });

      const wf = (
        await client.query<WorkflowDefinitionDto>(
          `SELECT id, status, published_version, graph_json, object_id FROM sv_data.workflow_definition
           WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, workflowId]
        )
      ).rows[0];
      if (!wf) throw new NotFoundException('Workflow not found');
      if (active && (wf.status !== 'PUBLISHED' || wf.published_version < 1)) {
        throw new BadRequestException('Publish workflow before activating');
      }

      const updated = (
        await client.query<WorkflowDefinitionDto>(
          `UPDATE sv_data.workflow_definition SET active = $3, updated_by = $4, updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, api_name, name, description, trigger_type, object_id, trigger_field_api_name,
                     entry_condition_json, graph_json, priority, active, status, published_version,
                     schedule_cron, next_run_at, date_field_api_name, date_offset_days, max_depth,
                     created_by, updated_by, created_at, updated_at`,
          [tenantId, workflowId, active, identity.id]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1,$2,$3,'workflow',$4,$5::jsonb)`,
        [
          tenantId,
          identity.id,
          active ? 'WORKFLOW_ACTIVATED' : 'WORKFLOW_DEACTIVATED',
          workflowId,
          JSON.stringify({ active })
        ]
      );
      return updated;
    });
  }

  @Get('workflows/:workflowId/versions')
  @ApiOperation({ summary: 'List immutable published versions for a workflow' })
  async listWorkflowVersions(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('workflowId') rawWfId: string
  ): Promise<WorkflowVersionDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const workflowId = validateInput(uuidSchema, rawWfId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<WorkflowVersionDto>(
          `SELECT id, workflow_id, version_number, graph_json, trigger_config_json, published_by, published_at
           FROM sv_data.workflow_version WHERE tenant_id = $1 AND workflow_id = $2
           ORDER BY version_number DESC`,
          [tenantId, workflowId]
        )
      ).rows;
    });
  }

  @Post('workflows/:workflowId/dry-run')
  @ApiOperation({
    summary: 'Simulate workflow execution cleanly without side effects or quota consumption'
  })
  async dryRun(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('workflowId') rawWfId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const workflowId = validateInput(uuidSchema, rawWfId);
    const data = validateInput(dryRunSchema, body ?? {});
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.engine.dryRunWorkflow(
        client,
        tenantId,
        ctx,
        workflowId,
        data.recordId,
        data.sampleData
      );
    });
  }

  @Post('workflows/:workflowId/run')
  @ApiOperation({
    summary: 'Trigger manual workflow execution respecting caller permissions & quotas'
  })
  async manualRun(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('workflowId') rawWfId: string,
    @Body() body: unknown
  ): Promise<WorkflowExecutionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const workflowId = validateInput(uuidSchema, rawWfId);
    const data = validateInput(manualRunSchema, body ?? {});
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.engine.enqueueManualExecution(
        client,
        tenantId,
        ctx,
        workflowId,
        data.recordId ?? null,
        data.idempotencyKey
      );
    });
  }

  @Get('executions')
  @ApiOperation({ summary: 'List tenant workflow execution history' })
  async listExecutions(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('workflowId') rawWfId?: string
  ): Promise<WorkflowExecutionDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const workflowId = rawWfId ? validateInput(uuidSchema, rawWfId) : null;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<WorkflowExecutionDto>(
          `SELECT e.id, e.tenant_id, e.workflow_id, w.name AS workflow_name, e.version_number, e.outbox_id,
                  e.idempotency_key, e.trigger_type, e.object_id, e.record_id, e.execution_user_id, e.depth,
                  e.correlation_id, e.status, e.current_node_id, e.resume_at, e.variables_json, e.retry_count,
                  e.max_retries, e.error_message, e.started_at, e.completed_at, e.created_at, e.updated_at
           FROM sv_data.workflow_execution e
           JOIN sv_data.workflow_definition w ON w.tenant_id = e.tenant_id AND w.id = e.workflow_id
           WHERE e.tenant_id = $1 AND ($2::uuid IS NULL OR e.workflow_id = $2)
           ORDER BY e.created_at DESC LIMIT 100`,
          [tenantId, workflowId]
        )
      ).rows;
    });
  }

  @Get('executions/:executionId')
  @ApiOperation({ summary: 'Get workflow execution detail & step audit log' })
  async getExecution(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('executionId') rawExecId: string
  ): Promise<{ execution: WorkflowExecutionDto; steps: WorkflowExecutionStepDto[] }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const executionId = validateInput(uuidSchema, rawExecId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });
      const execution = (
        await client.query<WorkflowExecutionDto>(
          `SELECT e.id, e.tenant_id, e.workflow_id, w.name AS workflow_name, e.version_number, e.outbox_id,
                  e.idempotency_key, e.trigger_type, e.object_id, e.record_id, e.execution_user_id, e.depth,
                  e.correlation_id, e.status, e.current_node_id, e.resume_at, e.variables_json, e.retry_count,
                  e.max_retries, e.error_message, e.started_at, e.completed_at, e.created_at, e.updated_at
           FROM sv_data.workflow_execution e
           JOIN sv_data.workflow_definition w ON w.tenant_id = e.tenant_id AND w.id = e.workflow_id
           WHERE e.tenant_id = $1 AND e.id = $2`,
          [tenantId, executionId]
        )
      ).rows[0];
      if (!execution) throw new NotFoundException('Workflow execution not found');
      const steps = (
        await client.query<WorkflowExecutionStepDto>(
          `SELECT id, execution_id, node_id, node_type, node_label, status, input_json, output_json, error_message, executed_at
           FROM sv_data.workflow_execution_step WHERE tenant_id = $1 AND execution_id = $2
           ORDER BY executed_at ASC`,
          [tenantId, executionId]
        )
      ).rows;
      return { execution, steps };
    });
  }

  @Post('executions/:executionId/cancel')
  @ApiOperation({ summary: 'Cancel an active or waiting workflow execution' })
  async cancelExecution(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('executionId') rawExecId: string
  ): Promise<WorkflowExecutionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const executionId = validateInput(uuidSchema, rawExecId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });
      const updated = (
        await client.query<WorkflowExecutionDto>(
          `UPDATE sv_data.workflow_execution
           SET status = 'CANCELLED', completed_at = now(), locked_at = NULL, updated_at = now()
           WHERE tenant_id = $1 AND id = $2 AND status IN ('QUEUED','RUNNING','WAITING','PAUSED_APPROVAL')
           RETURNING id, tenant_id, workflow_id, version_number, outbox_id, idempotency_key, trigger_type,
                     object_id, record_id, execution_user_id, depth, correlation_id, status, current_node_id,
                     resume_at, variables_json, retry_count, max_retries, error_message, started_at,
                     completed_at, created_at, updated_at`,
          [tenantId, executionId]
        )
      ).rows[0];
      if (!updated)
        throw new ConflictException('Execution cannot be cancelled in its current state');
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1,$2,'WORKFLOW_EXECUTION_CANCELLED','workflow_execution',$3,'{}'::jsonb)`,
        [tenantId, identity.id, executionId]
      );
      return updated;
    });
  }

  @Get('messaging-providers')
  @ApiOperation({
    summary:
      'Inspect configured external messaging providers (Email/SMS/WhatsApp disabled until configured)'
  })
  async listMessagingProviders(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<MessagingProviderStatus[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.engine.getMessagingProvidersStatus();
    });
  }

  @Post('worker/sweep')
  @ApiOperation({
    summary: 'Run one immediate persistent sv_worker_api queue & schedule sweep (Admin + MFA)'
  })
  async runWorkerSweep(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('limit') rawLimit?: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const batchLimit = rawLimit ? Math.min(Math.max(Number(rawLimit) || 25, 1), 50) : 25;
    await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });
    });
    return this.worker.processOnce(batchLimit);
  }

  // Approval Process Definitions
  @Get('approval-processes')
  @ApiOperation({ summary: 'List tenant approval processes' })
  async listApprovalProcesses(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<ApprovalProcessDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<ApprovalProcessDto>(
          `SELECT ap.id, ap.tenant_id, ap.api_name, ap.name, ap.description, ap.object_id,
                  co.api_name AS object_api_name, ap.entry_condition_json, ap.record_lock_on_submit,
                  ap.allow_recall, ap.allow_self_approval, ap.active, ap.steps_json,
                  ap.on_approve_actions_json, ap.on_reject_actions_json, ap.created_at, ap.updated_at
           FROM sv_data.approval_process_definition ap
           JOIN sv_data.custom_object_definition co ON co.tenant_id = ap.tenant_id AND co.id = ap.object_id
           WHERE ap.tenant_id = $1 ORDER BY ap.name`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Post('approval-processes')
  @ApiOperation({ summary: 'Create a sequential multi-level approval process' })
  async createApprovalProcess(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<ApprovalProcessDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createApprovalProcessSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });

      const objExists = (
        await client.query(
          `SELECT 1 FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND id = $2`,
          [tenantId, data.objectId]
        )
      ).rowCount;
      if (!objExists) throw new BadRequestException('Invalid objectId');

      const allowedFields = await this.getAllowedFieldsForObject(client, tenantId, data.objectId);
      if (data.entryConditionJson) {
        const astRes = validateRuleExpressionAst(data.entryConditionJson, allowedFields);
        if (!astRes.valid)
          throw new BadRequestException(astRes.error ?? 'Invalid entryConditionJson');
      }

      const dup = (
        await client.query(
          `SELECT 1 FROM sv_data.approval_process_definition WHERE tenant_id = $1 AND api_name = $2`,
          [tenantId, data.apiName]
        )
      ).rowCount;
      if (dup)
        throw new ConflictException(`Approval process API name ${data.apiName} already exists`);

      return (
        await client.query<ApprovalProcessDto>(
          `INSERT INTO sv_data.approval_process_definition (
             tenant_id, api_name, name, description, object_id, entry_condition_json,
             record_lock_on_submit, allow_recall, allow_self_approval, active, steps_json,
             on_approve_actions_json, on_reject_actions_json, created_by
           ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8,$9,$10,$11::jsonb,$12::jsonb,$13::jsonb,$14)
           RETURNING id, tenant_id, api_name, name, description, object_id, entry_condition_json,
                     record_lock_on_submit, allow_recall, allow_self_approval, active, steps_json,
                     on_approve_actions_json, on_reject_actions_json, created_at, updated_at`,
          [
            tenantId,
            data.apiName,
            data.name,
            data.description ?? '',
            data.objectId,
            data.entryConditionJson ? JSON.stringify(data.entryConditionJson) : null,
            data.recordLockOnSubmit ?? true,
            data.allowRecall ?? true,
            data.allowSelfApproval ?? false,
            data.active ?? true,
            JSON.stringify(data.steps),
            JSON.stringify(data.onApproveActions ?? []),
            JSON.stringify(data.onRejectActions ?? []),
            identity.id
          ]
        )
      ).rows[0]!;
    });
  }

  @Patch('approval-processes/:processId')
  @ApiOperation({ summary: 'Update approval process configuration' })
  async updateApprovalProcess(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('processId') rawProcId: string,
    @Body() body: unknown
  ): Promise<ApprovalProcessDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const processId = validateInput(uuidSchema, rawProcId);
    const data = validateInput(updateApprovalProcessSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.automation',
        declaredChannel: extractDeclaredChannel(req)
      });
      const updated = (
        await client.query<ApprovalProcessDto>(
          `UPDATE sv_data.approval_process_definition SET
             name = COALESCE($3, name),
             description = COALESCE($4, description),
             entry_condition_json = CASE WHEN $5::boolean THEN $6::jsonb ELSE entry_condition_json END,
             record_lock_on_submit = COALESCE($7, record_lock_on_submit),
             allow_recall = COALESCE($8, allow_recall),
             allow_self_approval = COALESCE($9, allow_self_approval),
             active = COALESCE($10, active),
             steps_json = COALESCE($11::jsonb, steps_json),
             on_approve_actions_json = COALESCE($12::jsonb, on_approve_actions_json),
             on_reject_actions_json = COALESCE($13::jsonb, on_reject_actions_json),
             updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, api_name, name, description, object_id, entry_condition_json,
                     record_lock_on_submit, allow_recall, allow_self_approval, active, steps_json,
                     on_approve_actions_json, on_reject_actions_json, created_at, updated_at`,
          [
            tenantId,
            processId,
            data.name ?? null,
            data.description ?? null,
            data.entryConditionJson !== undefined,
            data.entryConditionJson ? JSON.stringify(data.entryConditionJson) : null,
            data.recordLockOnSubmit ?? null,
            data.allowRecall ?? null,
            data.allowSelfApproval ?? null,
            data.active ?? null,
            data.steps ? JSON.stringify(data.steps) : null,
            data.onApproveActions ? JSON.stringify(data.onApproveActions) : null,
            data.onRejectActions ? JSON.stringify(data.onRejectActions) : null
          ]
        )
      ).rows[0];
      if (!updated) throw new NotFoundException('Approval process not found');
      return updated;
    });
  }

  private async verifyPurchaseApproval(
    client: PoolClient,
    identity: AuthenticatedIdentity,
    tenantId: string,
    req: Request,
    subject: { stepId: string } | { requestId: string },
    change: 'approve' | 'recall' | 'reassign'
  ) {
    const byStep = 'stepId' in subject;
    const scope = (
      await client.query<{ organization_id: string; branch_id: string; warehouse_id: string }>(
        `SELECT d.organization_id, d.branch_id, d.warehouse_id
       FROM sv_data.approval_request a
       JOIN sv_data.purchase_document d ON (d.tenant_id,d.id)=(a.tenant_id,a.purchase_order_id)
       WHERE a.tenant_id=$1 AND ${
         byStep
           ? `EXISTS (
         SELECT 1 FROM sv_data.approval_step_instance s WHERE s.tenant_id=a.tenant_id
           AND s.approval_request_id=a.id AND s.id=$2)`
           : 'a.id=$2'
       }`,
        [tenantId, byStep ? subject.stepId : subject.requestId]
      )
    ).rows[0];
    if (!scope) return;
    const ctx = await verifyTenantContext(client, identity, tenantId, {
      category: 'COMMERCIAL_MODULE',
      featureCode: 'purchase_orders',
      moduleCode: 'purchase_orders',
      requireModuleImplemented: true,
      write: true,
      admin: change !== 'recall',
      requiredPermission: change === 'recall' ? 'purchase.order.edit' : 'purchase.order.approve',
      targetOrganizationId: scope.organization_id,
      targetBranchId: scope.branch_id,
      targetWarehouseId: scope.warehouse_id,
      declaredChannel: extractDeclaredChannel(req)
    });
    if (
      ctx.role !== 'OWNER' &&
      ctx.role !== 'ADMIN' &&
      (!ctx.allowedBranches.includes(scope.branch_id) ||
        !ctx.allowedWarehouses.includes(scope.warehouse_id))
    ) {
      throw new ForbiddenException('Purchase approval is outside assigned warehouse scope');
    }
  }

  private async verifySalesApproval(
    client: PoolClient,
    identity: AuthenticatedIdentity,
    tenantId: string,
    req: Request,
    subject: { stepId: string } | { requestId: string },
    change: 'approve' | 'recall' | 'reassign'
  ) {
    const byStep = 'stepId' in subject;
    const d = (
      await client.query<{
        kind: SalesKind;
        organization_id: string;
        branch_id: string;
        warehouse_id: string;
      }>(
        `SELECT d.* FROM sv_data.approval_request a JOIN sv_data.sales_document d ON(d.tenant_id,d.id)=(a.tenant_id,a.sales_document_id) WHERE a.tenant_id=$1 AND ${byStep ? 'EXISTS(SELECT 1 FROM sv_data.approval_step_instance si WHERE si.tenant_id=a.tenant_id AND si.approval_request_id=a.id AND si.id=$2)' : 'a.id=$2'}`,
        [tenantId, byStep ? subject.stepId : subject.requestId]
      )
    ).rows[0];
    if (!d) return;
    const feature = salesCatalog[d.kind].feature;
    await verifyTenantContext(client, identity, tenantId, {
      category: 'COMMERCIAL_MODULE',
      featureCode: feature,
      moduleCode: feature,
      requireModuleImplemented: true,
      write: true,
      admin: change !== 'recall',
      requiredPermission: change === 'recall' ? 'sales.order.edit' : 'sales.approve',
      targetOrganizationId: d.organization_id,
      targetBranchId: d.branch_id,
      targetWarehouseId: d.warehouse_id,
      declaredChannel: extractDeclaredChannel(req)
    });
  }

  // My Approvals & Tasks Workspace Endpoints
  @Get('approval-requests')
  @ApiOperation({
    summary: 'List approval requests filtered for current user inbox/submitted/history'
  })
  async listApprovalRequests(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('scope') scope = 'all'
  ): Promise<ApprovalRequestDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
      let purchaseWarehouses: string[] = [];
      try {
        const purchase = await verifyTenantContext(client, identity, tenantId, {
          category: 'COMMERCIAL_MODULE',
          featureCode: 'purchase_orders',
          moduleCode: 'purchase_orders',
          requireModuleImplemented: true,
          write: false,
          admin: false,
          requiredPermission: 'purchase.read',
          declaredChannel: extractDeclaredChannel(req)
        });
        const rows = await client.query<{ id: string }>(
          `SELECT id FROM sv_data.warehouse WHERE tenant_id=$1 AND active
           AND id=ANY($2::uuid[]) AND branch_id=ANY($3::uuid[])`,
          [tenantId, purchase.allowedWarehouses, purchase.allowedBranches]
        );
        purchaseWarehouses = rows.rows.map((row) => row.id);
      } catch (error) {
        if (!(error instanceof ForbiddenException)) throw error;
      }

      const salesIds: string[] = [];
      for (const kind of Object.keys(salesCatalog) as SalesKind[]) {
        try {
          const cfg = salesCatalog[kind];
          const sales = await verifyTenantContext(client, identity, tenantId, {
            category: 'COMMERCIAL_MODULE',
            featureCode: cfg.feature,
            moduleCode: cfg.feature,
            requireModuleImplemented: true,
            write: false,
            admin: false,
            requiredPermission: 'sales.read',
            declaredChannel: extractDeclaredChannel(req)
          });
          const rows = await client.query<{ id: string }>(
            `SELECT d.id FROM sv_data.sales_document d WHERE d.tenant_id=$1 AND d.kind=$2 AND d.warehouse_id=ANY($3::uuid[]) AND d.branch_id=ANY($4::uuid[]) AND NOT EXISTS(SELECT 1 FROM sv_data.user_access_assignment ua JOIN sv_data.field_permission fp ON(fp.tenant_id,fp.profile_id)=(ua.tenant_id,ua.profile_id) WHERE ua.tenant_id=$1 AND ua.user_id=$5 AND fp.object_name=$6 AND fp.field_name='number' AND NOT fp.can_read)`,
            [
              tenantId,
              kind,
              sales.allowedWarehouses,
              sales.allowedBranches,
              identity.id,
              cfg.object
            ]
          );
          salesIds.push(...rows.rows.map((r) => r.id));
        } catch (error) {
          if (!(error instanceof ForbiddenException)) throw error;
        }
      }
      const requests = (
        await client.query<ApprovalRequestDto>(
          `SELECT ar.id, ar.tenant_id, ar.process_id, ap.name AS process_name, ar.execution_id,
                  ar.object_id, co.api_name AS object_api_name, ar.record_id, coalesce(dr.name,d.number,sd.number) AS record_name,
                  coalesce(dr.record_number,d.number,sd.number) AS record_number, ar.submitted_by, u.email AS submitted_by_email,
                  ar.current_step_order, ar.status, ar.summary, ar.lock_released_at, ar.resolved_at,
                  ar.created_at, ar.updated_at
           FROM sv_data.approval_request ar
           JOIN sv_data.approval_process_definition ap ON ap.tenant_id = ar.tenant_id AND ap.id = ar.process_id
           JOIN sv_data.custom_object_definition co ON co.tenant_id = ar.tenant_id AND co.id = ar.object_id
           LEFT JOIN sv_data.dynamic_record dr ON (dr.tenant_id,dr.object_id,dr.id)=(ar.tenant_id,ar.object_id,ar.dynamic_record_id)
           LEFT JOIN sv_data.purchase_document d ON (d.tenant_id,d.id)=(ar.tenant_id,ar.purchase_order_id)
           LEFT JOIN sv_data.sales_document sd ON(sd.tenant_id,sd.id)=(ar.tenant_id,ar.sales_document_id)
           LEFT JOIN sv_auth.user u ON u.id = ar.submitted_by
           WHERE ar.tenant_id = $1
             AND (dr.id IS NOT NULL OR (d.kind='ORDER' AND d.warehouse_id=ANY($5::uuid[])) OR sd.id=ANY($6::uuid[]))
             AND (
               $2::text = 'all' AND ($3::boolean OR ar.submitted_by = $4 OR EXISTS (
                 SELECT 1 FROM sv_data.approval_step_instance si
                 WHERE si.tenant_id = ar.tenant_id AND si.approval_request_id = ar.id AND si.assigned_user_id = $4
               ))
               OR $2::text = 'assigned' AND ar.status = 'PENDING' AND EXISTS (
                 SELECT 1 FROM sv_data.approval_step_instance si
                 WHERE si.tenant_id = ar.tenant_id AND si.approval_request_id = ar.id
                   AND si.status = 'PENDING' AND si.assigned_user_id = $4
               )
               OR $2::text = 'submitted' AND ar.submitted_by = $4
               OR $2::text = 'completed' AND ar.status = 'APPROVED' AND ($3::boolean OR ar.submitted_by = $4 OR EXISTS (
                 SELECT 1 FROM sv_data.approval_step_instance si
                 WHERE si.tenant_id = ar.tenant_id AND si.approval_request_id = ar.id AND si.assigned_user_id = $4
               ))
               OR $2::text = 'rejected' AND ar.status = 'REJECTED' AND ($3::boolean OR ar.submitted_by = $4 OR EXISTS (
                 SELECT 1 FROM sv_data.approval_step_instance si
                 WHERE si.tenant_id = ar.tenant_id AND si.approval_request_id = ar.id AND si.assigned_user_id = $4
               ))
             )
           ORDER BY ar.created_at DESC LIMIT 100`,
          [tenantId, scope, isAdmin, identity.id, purchaseWarehouses, salesIds]
        )
      ).rows;

      if (requests.length === 0) return [];
      const reqIds = requests.map((r) => r.id);
      const steps = (
        await client.query<ApprovalStepInstanceDto>(
          `SELECT id, approval_request_id, step_order, step_name, approver_type,
                  target_user_id, target_role_id, assigned_user_id, status, decision_by,
                  comment, decided_at, reassigned_from_user_id, reassigned_by, version, created_at
           FROM sv_data.approval_step_instance
           WHERE tenant_id = $1 AND approval_request_id = ANY($2::uuid[])
           ORDER BY step_order ASC, created_at ASC`,
          [tenantId, reqIds]
        )
      ).rows;

      return requests.map((r) => ({
        ...r,
        steps: steps.filter((s) => s.approval_request_id === r.id)
      }));
    });
  }

  @Post('approvals/submit')
  @ApiOperation({ summary: 'Submit a record for approval' })
  async submitApproval(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<ApprovalRequestDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(submitApprovalSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.approvalService.submitApproval(client, tenantId, ctx, data);
    });
  }

  @Post('approvals/steps/:stepId/decide')
  @ApiOperation({
    summary: 'Approve or Reject an assigned approval step with concurrency & authorization checks'
  })
  async decideStep(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('stepId') rawStepId: string,
    @Body() body: unknown
  ): Promise<ApprovalRequestDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const stepId = validateInput(uuidSchema, rawStepId);
    const data = validateInput(decideStepSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      await this.verifyPurchaseApproval(client, identity, tenantId, req, { stepId }, 'approve');
      await this.verifySalesApproval(client, identity, tenantId, req, { stepId }, 'approve');
      return this.approvalService.decideStep(
        client,
        tenantId,
        ctx,
        stepId,
        data.decision,
        data.comment,
        data.version
      );
    });
  }

  @Post('approvals/:requestId/recall')
  @ApiOperation({ summary: 'Recall a pending approval request and release record lock' })
  async recallApproval(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('requestId') rawReqId: string,
    @Body() body: unknown
  ): Promise<ApprovalRequestDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const requestId = validateInput(uuidSchema, rawReqId);
    const comment =
      typeof (body as { comment?: unknown })?.comment === 'string'
        ? (body as { comment: string }).comment
        : undefined;
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      await this.verifyPurchaseApproval(client, identity, tenantId, req, { requestId }, 'recall');
      await this.verifySalesApproval(client, identity, tenantId, req, { requestId }, 'recall');
      return this.approvalService.recallRequest(client, tenantId, ctx, requestId, comment);
    });
  }

  @Post('approvals/steps/:stepId/reassign')
  @ApiOperation({ summary: 'Reassign pending approval step to an authorized active member' })
  async reassignStep(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('stepId') rawStepId: string,
    @Body() body: unknown
  ): Promise<ApprovalStepInstanceDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const stepId = validateInput(uuidSchema, rawStepId);
    const data = validateInput(reassignStepSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      await this.verifyPurchaseApproval(client, identity, tenantId, req, { stepId }, 'reassign');
      await this.verifySalesApproval(client, identity, tenantId, req, { stepId }, 'reassign');
      return this.approvalService.reassignStep(
        client,
        tenantId,
        ctx,
        stepId,
        data.newAssigneeUserId,
        data.comment
      );
    });
  }

  @Get('tasks')
  @ApiOperation({
    summary: 'List workflow tasks assigned to current user (or all for tenant admin)'
  })
  async listTasks(@Req() req: Request, @Param('id') rawId: string): Promise<WorkflowTaskDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
      return (
        await client.query<WorkflowTaskDto>(
          `SELECT id, tenant_id, execution_id, object_id, record_id, assigned_to_user_id, created_by_user_id,
                  title, description, priority, status, due_date::text, completed_at, created_at, updated_at
           FROM sv_data.workflow_task
           WHERE tenant_id = $1 AND ($2::boolean OR assigned_to_user_id = $3 OR created_by_user_id = $3)
           ORDER BY status ASC, due_date ASC NULLS LAST, created_at DESC LIMIT 100`,
          [tenantId, isAdmin, identity.id]
        )
      ).rows;
    });
  }

  @Patch('tasks/:taskId')
  @ApiOperation({ summary: 'Update assigned workflow task status' })
  async updateTask(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('taskId') rawTaskId: string,
    @Body() body: unknown
  ): Promise<WorkflowTaskDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const taskId = validateInput(uuidSchema, rawTaskId);
    const data = validateInput(updateTaskSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const existing = (
        await client.query<{ assigned_to_user_id: string }>(
          `SELECT assigned_to_user_id FROM sv_data.workflow_task WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, taskId]
        )
      ).rows[0];
      if (!existing) throw new NotFoundException('Task not found');
      const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
      if (existing.assigned_to_user_id !== identity.id && !isAdmin) {
        throw new ForbiddenException('Cannot update another user task');
      }
      return (
        await client.query<WorkflowTaskDto>(
          `UPDATE sv_data.workflow_task
           SET status = $3,
               completed_at = CASE WHEN $3 = 'COMPLETED' THEN now() ELSE NULL END,
               updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, execution_id, object_id, record_id, assigned_to_user_id, created_by_user_id,
                     title, description, priority, status, due_date::text, completed_at, created_at, updated_at`,
          [tenantId, taskId, data.status]
        )
      ).rows[0]!;
    });
  }

  @Get('notifications')
  @ApiOperation({
    summary: 'List current user in-app notifications generated by workflows & approvals'
  })
  async listNotifications(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<InAppNotificationDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<InAppNotificationDto>(
          `SELECT id, tenant_id, user_id, title, body, category, link_object_api_name, link_record_id, read_at, created_at
           FROM sv_data.in_app_notification
           WHERE tenant_id = $1 AND user_id = $2
           ORDER BY created_at DESC LIMIT 60`,
          [tenantId, identity.id]
        )
      ).rows;
    });
  }

  @Post('notifications/:notificationId/read')
  @ApiOperation({ summary: 'Mark an in-app notification as read' })
  async markNotificationRead(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('notificationId') rawNotifId: string
  ): Promise<InAppNotificationDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const notifId = validateInput(uuidSchema, rawNotifId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const updated = (
        await client.query<InAppNotificationDto>(
          `UPDATE sv_data.in_app_notification SET read_at = COALESCE(read_at, now())
           WHERE tenant_id = $1 AND user_id = $2 AND id = $3
           RETURNING id, tenant_id, user_id, title, body, category, link_object_api_name, link_record_id, read_at, created_at`,
          [tenantId, identity.id, notifId]
        )
      ).rows[0];
      if (!updated) throw new NotFoundException('Notification not found');
      return updated;
    });
  }

  @Patch('users/:userId/manager')
  @ApiOperation({
    summary: 'Configure direct manager for a tenant member (supports Manager-based approvals)'
  })
  async setUserManager(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('userId') rawUserId: string,
    @Body() body: unknown
  ): Promise<{ userId: string; managerUserId: string | null }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const userId = validateInput(uuidSchema, rawUserId);
    const data = validateInput(setManagerSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.users',
        declaredChannel: extractDeclaredChannel(req)
      });
      if (data.managerUserId === userId) {
        throw new BadRequestException('User cannot be configured as their own manager');
      }
      if (data.managerUserId) {
        const mgrValid = (
          await client.query(
            `SELECT 1 FROM sv_control.membership WHERE tenant_id = $1 AND user_id = $2 AND active = true`,
            [tenantId, data.managerUserId]
          )
        ).rowCount;
        if (!mgrValid) throw new BadRequestException('Manager must be an active tenant member');
      }
      await client.query(
        `INSERT INTO sv_data.user_access_assignment (tenant_id, user_id, manager_user_id)
         VALUES ($1,$2,$3)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET manager_user_id = excluded.manager_user_id, updated_at = now()`,
        [tenantId, userId, data.managerUserId]
      );
      return { userId, managerUserId: data.managerUserId };
    });
  }
}
