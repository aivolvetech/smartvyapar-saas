import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { evaluateRuleExpressionAst } from '@sv/authorization';
import type {
  ApprovalActionConfigDto,
  ApprovalProcessDto,
  ApprovalProcessStepConfigDto,
  ApprovalRequestDto,
  ApprovalStepInstanceDto
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { DynamicRecordsService } from '../customization/dynamic-records.service.js';

@Injectable()
export class ApprovalService {
  constructor(
    @Inject(DynamicRecordsService) private readonly recordsService: DynamicRecordsService
  ) {}

  private async resolveApproverUserId(
    client: PoolClient,
    tenantId: string,
    submittedBy: string,
    step: ApprovalProcessStepConfigDto
  ): Promise<string> {
    if (step.approverType === 'USER') {
      if (!step.targetUserId) {
        throw new BadRequestException(`Approval step "${step.stepName}" requires targetUserId`);
      }
      const active = (
        await client.query<{ ok: boolean }>(
          `SELECT sv_control.is_active_tenant_member($1, $2) AS ok`,
          [tenantId, step.targetUserId]
        )
      ).rows[0]?.ok;
      if (!active) {
        throw new BadRequestException(
          `Configured user approver is inactive or not a tenant member`
        );
      }
      return step.targetUserId;
    }

    if (step.approverType === 'ROLE') {
      if (!step.targetRoleId) {
        throw new BadRequestException(`Approval step "${step.stepName}" requires targetRoleId`);
      }
      const assigneeId = (
        await client.query<{ user_id: string | null }>(
          `SELECT sv_control.resolve_role_approver_user_id($1, $2, $3) AS user_id`,
          [tenantId, step.targetRoleId, submittedBy]
        )
      ).rows[0]?.user_id;
      if (!assigneeId) {
        throw new BadRequestException(
          `No active user found holding approval role for step "${step.stepName}"`
        );
      }
      return assigneeId;
    }

    // MANAGER
    const mgr = (
      await client.query<{ manager_user_id: string | null }>(
        `SELECT manager_user_id FROM sv_data.user_access_assignment WHERE tenant_id = $1 AND user_id = $2`,
        [tenantId, submittedBy]
      )
    ).rows[0]?.manager_user_id;
    if (!mgr) {
      throw new BadRequestException(
        'Submitter has no manager configured for manager-based approval'
      );
    }
    const mgrActive = (
      await client.query<{ ok: boolean }>(
        `SELECT sv_control.is_active_tenant_member($1, $2) AS ok`,
        [tenantId, mgr]
      )
    ).rows[0]?.ok;
    if (!mgrActive) {
      throw new BadRequestException('Assigned manager account is inactive');
    }
    return mgr;
  }

  private async runApprovalOutcomeActions(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    objectApiName: string,
    recordId: string,
    actions: ApprovalActionConfigDto[],
    fallbackNotifyUserId: string
  ): Promise<void> {
    for (const act of actions ?? []) {
      if (
        act.actionKind === 'UPDATE_RECORD' &&
        act.fieldValuesJson &&
        objectApiName !== 'purchase_order' &&
        !objectApiName.startsWith('sales_')
      ) {
        const rec = (
          await client.query<{ version: number }>(
            `SELECT version FROM sv_data.dynamic_record WHERE tenant_id = $1 AND id = $2`,
            [tenantId, recordId]
          )
        ).rows[0];
        if (rec) {
          await this.recordsService.updateRecord(
            client,
            tenantId,
            ctx,
            objectApiName,
            recordId,
            { version: rec.version, data: act.fieldValuesJson },
            { bypassApprovalLock: true }
          );
        }
      } else if (act.actionKind === 'CREATE_NOTIFICATION') {
        await client.query(
          `INSERT INTO sv_data.in_app_notification (
             tenant_id, user_id, title, body, category, link_object_api_name, link_record_id
           ) VALUES ($1,$2,$3,$4,'APPROVAL',$5,$6)`,
          [
            tenantId,
            fallbackNotifyUserId,
            act.notificationTitle ?? 'Approval Update',
            act.notificationBody ?? '',
            objectApiName,
            recordId
          ]
        );
      } else if (act.actionKind === 'CREATE_TASK') {
        await client.query(
          `INSERT INTO sv_data.workflow_task (
             tenant_id, object_id, record_id, assigned_to_user_id, created_by_user_id, title
           )
           SELECT $1, id, $2, $3, $4, $5
           FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND api_name = $6`,
          [
            tenantId,
            recordId,
            fallbackNotifyUserId,
            ctx.userId,
            act.taskTitle ?? 'Approval follow-up',
            objectApiName
          ]
        );
      }
    }
  }

  async submitApproval(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    params: {
      processId: string;
      objectId: string;
      recordId: string;
      summary?: string;
      executionId?: string | null;
      purchaseOrder?: boolean;
      salesDocument?: boolean;
    }
  ): Promise<ApprovalRequestDto> {
    const proc = (
      await client.query<ApprovalProcessDto>(
        `SELECT id, tenant_id, api_name, name, description, object_id, entry_condition_json,
                record_lock_on_submit, allow_recall, allow_self_approval, active, steps_json,
                on_approve_actions_json, on_reject_actions_json, created_at, updated_at
         FROM sv_data.approval_process_definition
         WHERE tenant_id = $1 AND id = $2 AND object_id = $3 AND active = true`,
        [tenantId, params.processId, params.objectId]
      )
    ).rows[0];
    if (!proc) {
      throw new NotFoundException('Active approval process not found for object');
    }

    const sortedSteps = [...(proc.steps_json ?? [])].sort((a, b) => a.stepOrder - b.stepOrder);
    if (sortedSteps.length === 0) {
      throw new BadRequestException('Approval process defines no approval steps');
    }

    const recordQuery = params.salesDocument
      ? `SELECT d.id,d.number AS name,d.number AS record_number,d.custom_data_json || jsonb_build_object('status',d.status,'customer_id',d.customer_id) data_json,false archived,d.organization_id,d.branch_id,d.warehouse_id FROM sv_data.sales_document d JOIN sv_data.custom_object_definition o ON o.tenant_id=d.tenant_id AND o.id=$2 AND o.api_name=CASE d.kind WHEN 'ORDER' THEN 'sales_order' WHEN 'QUOTATION' THEN 'sales_quotation' WHEN 'RETURN' THEN 'sales_return' WHEN 'CREDIT_NOTE' THEN 'sales_credit_note' END WHERE d.tenant_id=$1 AND d.id=$3 AND d.status='DRAFT' FOR UPDATE OF d`
      : params.purchaseOrder
        ? `SELECT d.id, d.number AS name, d.number AS record_number,
                d.custom_data_json || jsonb_build_object('status', d.status, 'supplier_id', d.supplier_id,
                  'document_date', d.document_date) AS data_json,
                false AS archived, d.organization_id, d.branch_id, d.warehouse_id
         FROM sv_data.purchase_document d
         JOIN sv_data.custom_object_definition o ON o.tenant_id=d.tenant_id AND o.id=$2 AND o.api_name='purchase_order'
         WHERE d.tenant_id=$1 AND d.id=$3 AND d.kind='ORDER' AND d.status='DRAFT' FOR UPDATE OF d`
        : `SELECT id, name, record_number, data_json, archived, organization_id, branch_id, warehouse_id
         FROM sv_data.dynamic_record WHERE tenant_id=$1 AND object_id=$2 AND id=$3 FOR UPDATE`;
    const record = (
      await client.query<{
        id: string;
        name: string;
        record_number: string | null;
        data_json: Record<string, unknown>;
        archived: boolean;
        organization_id: string | null;
        branch_id: string | null;
        warehouse_id: string | null;
      }>(recordQuery, [tenantId, params.objectId, params.recordId])
    ).rows[0];
    if (!record || record.archived) {
      throw new NotFoundException('Active record not found for approval submission');
    }
    this.recordsService.assertRecordScope(ctx, record);

    const existingPending = (
      await client.query(
        `SELECT 1 FROM sv_data.approval_request
         WHERE tenant_id = $1 AND record_id = $2 AND status = 'PENDING'`,
        [tenantId, params.recordId]
      )
    ).rowCount;
    if (existingPending) {
      throw new ConflictException('Record already has a pending approval request');
    }

    if (proc.entry_condition_json) {
      const ok = evaluateRuleExpressionAst(proc.entry_condition_json, {
        ...(record.data_json ?? {}),
        name: record.name,
        record_number: record.record_number
      });
      if (!ok) {
        throw new BadRequestException('Record does not satisfy approval process entry conditions');
      }
    }

    const firstStep = sortedSteps[0]!;
    const assignedUserId = await this.resolveApproverUserId(
      client,
      tenantId,
      ctx.userId,
      firstStep
    );
    if (
      (!proc.allow_self_approval || params.purchaseOrder || params.salesDocument) &&
      assignedUserId === ctx.userId
    ) {
      throw new ForbiddenException('Self-approval is prohibited by approval process configuration');
    }

    const reqRow = (
      await client.query<ApprovalRequestDto>(
        `INSERT INTO sv_data.approval_request (
           tenant_id, process_id, execution_id, object_id, record_id, submitted_by,
           current_step_order, status, summary, purchase_order_id, sales_document_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'PENDING',$8,$9,$10)
         RETURNING id, tenant_id, process_id, execution_id, object_id, record_id, submitted_by,
                   current_step_order, status, summary, lock_released_at, resolved_at, created_at, updated_at`,
        [
          tenantId,
          proc.id,
          params.executionId ?? null,
          params.objectId,
          params.recordId,
          ctx.userId,
          firstStep.stepOrder,
          params.summary?.trim() || `${proc.name}: ${record.record_number ?? record.name}`,
          params.purchaseOrder ? record.id : null,
          params.salesDocument ? record.id : null
        ]
      )
    ).rows[0]!;

    const stepRow = (
      await client.query<ApprovalStepInstanceDto>(
        `INSERT INTO sv_data.approval_step_instance (
           tenant_id, approval_request_id, step_order, step_name, approver_type,
           target_user_id, target_role_id, assigned_user_id, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PENDING')
         RETURNING id, approval_request_id, step_order, step_name, approver_type,
                   target_user_id, target_role_id, assigned_user_id, status, decision_by,
                   comment, decided_at, reassigned_from_user_id, reassigned_by, version, created_at`,
        [
          tenantId,
          reqRow.id,
          firstStep.stepOrder,
          firstStep.stepName,
          firstStep.approverType,
          firstStep.targetUserId ?? null,
          firstStep.targetRoleId ?? null,
          assignedUserId
        ]
      )
    ).rows[0]!;

    if (!params.purchaseOrder && !params.salesDocument)
      await client.query(
        `UPDATE sv_data.dynamic_record
       SET approval_locked = $4, approval_status = 'PENDING', updated_at = now()
       WHERE tenant_id = $1 AND object_id = $2 AND id = $3`,
        [tenantId, params.objectId, params.recordId, proc.record_lock_on_submit]
      );

    const objMeta = (
      await client.query<{ api_name: string }>(
        `SELECT api_name FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND id = $2`,
        [tenantId, params.objectId]
      )
    ).rows[0];

    await client.query(
      `INSERT INTO sv_data.in_app_notification (
         tenant_id, user_id, title, body, category, link_object_api_name, link_record_id
       ) VALUES ($1,$2,$3,$4,'APPROVAL',$5,$6)`,
      [
        tenantId,
        assignedUserId,
        `Approval Requested: ${record.record_number ?? record.name}`,
        `Step "${firstStep.stepName}" awaits your review (${proc.name}).`,
        objMeta?.api_name ?? null,
        params.recordId
      ]
    );

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'APPROVAL_SUBMITTED','approval_request',$3,$4::jsonb)`,
      [
        tenantId,
        ctx.userId,
        reqRow.id,
        JSON.stringify({ processId: proc.id, recordId: params.recordId, assignedUserId })
      ]
    );

    return { ...reqRow, steps: [stepRow] };
  }

  private async resolveSalesApproval(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    id: string,
    result: 'APPROVED' | 'REJECTED' | 'RECALLED',
    comment?: string
  ) {
    const doc = (
      await client.query(
        'SELECT * FROM sv_data.sales_document WHERE tenant_id=$1 AND id=$2 FOR UPDATE',
        [ctx.tenantId, id]
      )
    ).rows[0];
    if (!doc || doc.status !== 'PENDING_APPROVAL')
      throw new ConflictException('Sales approval is no longer pending');
    this.recordsService.assertRecordScope(ctx, doc);
    if (!ctx.effectivePermissions.includes('sales.approve'))
      throw new ForbiddenException('Sales approval permission required');
    const status = result === 'RECALLED' ? 'DRAFT' : result;
    await client.query(
      'UPDATE sv_data.sales_document SET status=$3,version=version+1 WHERE tenant_id=$1 AND id=$2',
      [ctx.tenantId, id, status]
    );
    await client.query(
      'INSERT INTO sv_data.sales_document_history(tenant_id,document_id,version,action,status,reason,actor_user_id) VALUES($1,$2,$3,$4,$5,$6,$7)',
      [ctx.tenantId, id, doc.version + 1, `APPROVAL_${result}`, status, comment ?? null, ctx.userId]
    );
  }

  private async resolvePurchaseApproval(
    client: PoolClient,
    ctx: VerifiedTenantContext,
    orderId: string,
    result: 'APPROVED' | 'REJECTED' | 'RECALLED',
    comment?: string
  ) {
    const status = result === 'APPROVED' ? 'APPROVED' : 'DRAFT';
    const { rows } = await client.query<{ version: number }>(
      `UPDATE sv_data.purchase_document SET status=$3, version=version+1
       WHERE tenant_id=$1 AND id=$2 AND kind='ORDER' AND status='PENDING_APPROVAL' RETURNING version`,
      [ctx.tenantId, orderId, status]
    );
    if (!rows[0]) throw new ConflictException('Purchase order is no longer pending approval');
    await client.query(
      `INSERT INTO sv_data.purchase_document_history
         (tenant_id,document_id,action,status,version,reason,actor_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [
        ctx.tenantId,
        orderId,
        `APPROVAL_${result}`,
        status,
        rows[0].version,
        comment?.trim() || null,
        ctx.userId
      ]
    );
  }

  async decideStep(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    stepId: string,
    decision: 'APPROVED' | 'REJECTED',
    comment?: string,
    expectedVersion?: number
  ): Promise<ApprovalRequestDto> {
    if (ctx.isReadOnly) {
      throw new ForbiddenException('Read-only licenses cannot execute approval decisions');
    }

    const step = (
      await client.query<ApprovalStepInstanceDto & { approval_request_id: string }>(
        `SELECT id, approval_request_id, step_order, step_name, approver_type,
                target_user_id, target_role_id, assigned_user_id, status, decision_by,
                comment, decided_at, reassigned_from_user_id, reassigned_by, version, created_at
         FROM sv_data.approval_step_instance
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [tenantId, stepId]
      )
    ).rows[0];
    if (!step) throw new NotFoundException('Approval step not found');
    if (step.status !== 'PENDING') {
      throw new ConflictException(
        `Approval step already resolved (${step.status}); duplicate decisions rejected`
      );
    }
    if (expectedVersion !== undefined && expectedVersion !== step.version) {
      throw new ConflictException(`Concurrent approval modification (expected v${step.version})`);
    }

    const reqRow = (
      await client.query<
        ApprovalRequestDto & { purchase_order_id: string | null; sales_document_id: string | null }
      >(
        `SELECT id, tenant_id, process_id, execution_id, object_id, record_id, submitted_by, purchase_order_id, sales_document_id,
                current_step_order, status, summary, lock_released_at, resolved_at, created_at, updated_at
         FROM sv_data.approval_request
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [tenantId, step.approval_request_id]
      )
    ).rows[0];
    if (!reqRow || reqRow.status !== 'PENDING') {
      throw new ConflictException('Approval request is no longer pending');
    }

    const proc = (
      await client.query<ApprovalProcessDto>(
        `SELECT id, tenant_id, api_name, name, description, object_id, entry_condition_json,
                record_lock_on_submit, allow_recall, allow_self_approval, active, steps_json,
                on_approve_actions_json, on_reject_actions_json, created_at, updated_at
         FROM sv_data.approval_process_definition WHERE tenant_id = $1 AND id = $2`,
        [tenantId, reqRow.process_id]
      )
    ).rows[0]!;

    // Verify caller authorization strictly against assigned user or role
    let authorizedApprover = step.assigned_user_id === ctx.userId;
    if (!authorizedApprover && step.approver_type === 'ROLE' && step.target_role_id) {
      const holdsRole = (
        await client.query(
          `SELECT 1 FROM sv_data.user_access_assignment
           WHERE tenant_id = $1 AND user_id = $2 AND role_id = $3`,
          [tenantId, ctx.userId, step.target_role_id]
        )
      ).rowCount;
      authorizedApprover = Boolean(holdsRole);
    }
    if (!authorizedApprover) {
      throw new ForbiddenException('You are not an authorized approver for this approval step');
    }
    if (
      (!proc.allow_self_approval || reqRow.purchase_order_id || reqRow.sales_document_id) &&
      reqRow.submitted_by === ctx.userId
    ) {
      throw new ForbiddenException('Self-approval is prohibited by approval process policy');
    }

    await client.query(
      `UPDATE sv_data.approval_step_instance
       SET status = $3, decision_by = $4, comment = $5, decided_at = now(), version = version + 1
       WHERE tenant_id = $1 AND id = $2`,
      [tenantId, step.id, decision, ctx.userId, comment?.trim() ?? '']
    );

    const objMeta = (
      await client.query<{ api_name: string }>(
        `SELECT api_name FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND id = $2`,
        [tenantId, reqRow.object_id]
      )
    ).rows[0]!;

    if (decision === 'REJECTED') {
      const updatedReq = (
        await client.query<ApprovalRequestDto>(
          `UPDATE sv_data.approval_request
           SET status = 'REJECTED', lock_released_at = now(), resolved_at = now(), updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, process_id, execution_id, object_id, record_id, submitted_by,
                     current_step_order, status, summary, lock_released_at, resolved_at, created_at, updated_at`,
          [tenantId, reqRow.id]
        )
      ).rows[0]!;

      if (reqRow.purchase_order_id) {
        await this.resolvePurchaseApproval(
          client,
          ctx,
          reqRow.purchase_order_id,
          'REJECTED',
          comment
        );
      } else if (reqRow.sales_document_id) {
        await this.resolveSalesApproval(client, ctx, reqRow.sales_document_id, 'REJECTED', comment);
      } else
        await client.query(
          `UPDATE sv_data.dynamic_record
         SET approval_locked = false, approval_status = 'REJECTED', updated_at = now()
         WHERE tenant_id = $1 AND object_id = $2 AND id = $3`,
          [tenantId, reqRow.object_id, reqRow.record_id]
        );

      await this.runApprovalOutcomeActions(
        client,
        tenantId,
        ctx,
        objMeta.api_name,
        reqRow.record_id,
        proc.on_reject_actions_json ?? [],
        reqRow.submitted_by
      );

      await client.query(
        `INSERT INTO sv_data.in_app_notification (
           tenant_id, user_id, title, body, category, link_object_api_name, link_record_id
         ) VALUES ($1,$2,$3,$4,'APPROVAL',$5,$6)`,
        [
          tenantId,
          reqRow.submitted_by,
          `Approval Rejected: ${reqRow.summary}`,
          comment?.trim() || 'Your approval request was rejected.',
          objMeta.api_name,
          reqRow.record_id
        ]
      );

      if (reqRow.execution_id) {
        await client.query(
          `UPDATE sv_data.workflow_execution
           SET status = 'QUEUED',
               variables_json = variables_json || $3::jsonb,
               locked_at = NULL,
               updated_at = now()
           WHERE tenant_id = $1 AND id = $2 AND status = 'PAUSED_APPROVAL'`,
          [tenantId, reqRow.execution_id, JSON.stringify({ approvalOutcome: 'REJECTED' })]
        );
      }

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1,$2,'APPROVAL_REJECTED','approval_request',$3,$4::jsonb)`,
        [
          tenantId,
          ctx.userId,
          reqRow.id,
          JSON.stringify({ stepId: step.id, comment: comment ?? '' })
        ]
      );

      return updatedReq;
    }

    // APPROVED: check if another sequential step follows
    const nextStepCfg = [...(proc.steps_json ?? [])]
      .sort((a, b) => a.stepOrder - b.stepOrder)
      .find((s) => s.stepOrder > step.step_order);

    if (nextStepCfg) {
      const nextAssignee = await this.resolveApproverUserId(
        client,
        tenantId,
        reqRow.submitted_by,
        nextStepCfg
      );
      if (
        (!proc.allow_self_approval || reqRow.purchase_order_id || reqRow.sales_document_id) &&
        nextAssignee === reqRow.submitted_by
      ) {
        throw new ForbiddenException('Next approval step resolves to submitter, which is blocked');
      }
      await client.query(
        `INSERT INTO sv_data.approval_step_instance (
           tenant_id, approval_request_id, step_order, step_name, approver_type,
           target_user_id, target_role_id, assigned_user_id, status
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'PENDING')`,
        [
          tenantId,
          reqRow.id,
          nextStepCfg.stepOrder,
          nextStepCfg.stepName,
          nextStepCfg.approverType,
          nextStepCfg.targetUserId ?? null,
          nextStepCfg.targetRoleId ?? null,
          nextAssignee
        ]
      );
      const progressed = (
        await client.query<ApprovalRequestDto>(
          `UPDATE sv_data.approval_request
           SET current_step_order = $3, updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, process_id, execution_id, object_id, record_id, submitted_by,
                     current_step_order, status, summary, lock_released_at, resolved_at, created_at, updated_at`,
          [tenantId, reqRow.id, nextStepCfg.stepOrder]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_data.in_app_notification (
           tenant_id, user_id, title, body, category, link_object_api_name, link_record_id
         ) VALUES ($1,$2,$3,$4,'APPROVAL',$5,$6)`,
        [
          tenantId,
          nextAssignee,
          `Level ${nextStepCfg.stepOrder} Approval Needed: ${reqRow.summary}`,
          `Previous step approved. Step "${nextStepCfg.stepName}" requires your review.`,
          objMeta.api_name,
          reqRow.record_id
        ]
      );

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1,$2,'APPROVAL_STEP_APPROVED','approval_request',$3,$4::jsonb)`,
        [
          tenantId,
          ctx.userId,
          reqRow.id,
          JSON.stringify({ stepOrder: step.step_order, nextStepOrder: nextStepCfg.stepOrder })
        ]
      );

      return progressed;
    }

    // Final approval!
    const approvedReq = (
      await client.query<ApprovalRequestDto>(
        `UPDATE sv_data.approval_request
         SET status = 'APPROVED', lock_released_at = now(), resolved_at = now(), updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, process_id, execution_id, object_id, record_id, submitted_by,
                   current_step_order, status, summary, lock_released_at, resolved_at, created_at, updated_at`,
        [tenantId, reqRow.id]
      )
    ).rows[0]!;

    if (reqRow.purchase_order_id) {
      await this.resolvePurchaseApproval(
        client,
        ctx,
        reqRow.purchase_order_id,
        'APPROVED',
        comment
      );
    } else if (reqRow.sales_document_id) {
      await this.resolveSalesApproval(client, ctx, reqRow.sales_document_id, 'APPROVED', comment);
    } else
      await client.query(
        `UPDATE sv_data.dynamic_record
       SET approval_locked = false, approval_status = 'APPROVED', updated_at = now()
       WHERE tenant_id = $1 AND object_id = $2 AND id = $3`,
        [tenantId, reqRow.object_id, reqRow.record_id]
      );

    await this.runApprovalOutcomeActions(
      client,
      tenantId,
      ctx,
      objMeta.api_name,
      reqRow.record_id,
      proc.on_approve_actions_json ?? [],
      reqRow.submitted_by
    );

    await client.query(
      `INSERT INTO sv_data.in_app_notification (
         tenant_id, user_id, title, body, category, link_object_api_name, link_record_id
       ) VALUES ($1,$2,$3,$4,'APPROVAL',$5,$6)`,
      [
        tenantId,
        reqRow.submitted_by,
        `Approval Granted: ${reqRow.summary}`,
        comment?.trim() || 'Your approval request has been fully approved.',
        objMeta.api_name,
        reqRow.record_id
      ]
    );

    if (reqRow.execution_id) {
      await client.query(
        `UPDATE sv_data.workflow_execution
         SET status = 'QUEUED',
             variables_json = variables_json || $3::jsonb,
             locked_at = NULL,
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2 AND status = 'PAUSED_APPROVAL'`,
        [tenantId, reqRow.execution_id, JSON.stringify({ approvalOutcome: 'APPROVED' })]
      );
    }

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'APPROVAL_FINAL_APPROVED','approval_request',$3,$4::jsonb)`,
      [tenantId, ctx.userId, reqRow.id, JSON.stringify({ stepId: step.id, comment: comment ?? '' })]
    );

    return approvedReq;
  }

  async recallRequest(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    requestId: string,
    comment?: string
  ): Promise<ApprovalRequestDto> {
    const reqRow = (
      await client.query<
        ApprovalRequestDto & { purchase_order_id: string | null; sales_document_id: string | null }
      >(
        `SELECT id, tenant_id, process_id, execution_id, object_id, record_id, submitted_by, purchase_order_id, sales_document_id,
                current_step_order, status, summary, lock_released_at, resolved_at, created_at, updated_at
         FROM sv_data.approval_request
         WHERE tenant_id = $1 AND id = $2
         FOR UPDATE`,
        [tenantId, requestId]
      )
    ).rows[0];
    if (!reqRow) throw new NotFoundException('Approval request not found');
    if (reqRow.status !== 'PENDING') {
      throw new ConflictException('Only pending approval requests can be recalled');
    }
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    if (reqRow.submitted_by !== ctx.userId && !isAdmin) {
      throw new ForbiddenException(
        'Only the submitter or tenant administrator can recall this request'
      );
    }

    const proc = (
      await client.query<{ allow_recall: boolean }>(
        `SELECT allow_recall FROM sv_data.approval_process_definition WHERE tenant_id = $1 AND id = $2`,
        [tenantId, reqRow.process_id]
      )
    ).rows[0];
    if (proc && !proc.allow_recall) {
      throw new ForbiddenException('Approval process does not allow recall');
    }

    await client.query(
      `UPDATE sv_data.approval_step_instance
       SET status = 'RECALLED', decision_by = $3, comment = $4, decided_at = now(), version = version + 1
       WHERE tenant_id = $1 AND approval_request_id = $2 AND status = 'PENDING'`,
      [tenantId, reqRow.id, ctx.userId, comment?.trim() ?? 'Recalled']
    );

    if (reqRow.purchase_order_id) {
      await this.resolvePurchaseApproval(
        client,
        ctx,
        reqRow.purchase_order_id,
        'RECALLED',
        comment
      );
    } else if (reqRow.sales_document_id) {
      await this.resolveSalesApproval(client, ctx, reqRow.sales_document_id, 'RECALLED', comment);
    } else
      await client.query(
        `UPDATE sv_data.dynamic_record
       SET approval_locked = false, approval_status = 'NONE', updated_at = now()
       WHERE tenant_id = $1 AND object_id = $2 AND id = $3`,
        [tenantId, reqRow.object_id, reqRow.record_id]
      );

    const recalled = (
      await client.query<ApprovalRequestDto>(
        `UPDATE sv_data.approval_request
         SET status = 'RECALLED', lock_released_at = now(), resolved_at = now(), updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, process_id, execution_id, object_id, record_id, submitted_by,
                   current_step_order, status, summary, lock_released_at, resolved_at, created_at, updated_at`,
        [tenantId, reqRow.id]
      )
    ).rows[0]!;

    if (reqRow.execution_id) {
      await client.query(
        `UPDATE sv_data.workflow_execution
         SET status = 'CANCELLED', completed_at = now(), updated_at = now()
         WHERE tenant_id = $1 AND id = $2 AND status = 'PAUSED_APPROVAL'`,
        [tenantId, reqRow.execution_id]
      );
    }

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'APPROVAL_RECALLED','approval_request',$3,$4::jsonb)`,
      [tenantId, ctx.userId, reqRow.id, JSON.stringify({ comment: comment ?? '' })]
    );

    return recalled;
  }

  async reassignStep(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    stepId: string,
    newAssigneeUserId: string,
    comment?: string
  ): Promise<ApprovalStepInstanceDto> {
    const step = (
      await client.query<ApprovalStepInstanceDto & { approval_request_id: string }>(
        `SELECT id, approval_request_id, step_order, step_name, approver_type,
                target_user_id, target_role_id, assigned_user_id, status, decision_by,
                comment, decided_at, reassigned_from_user_id, reassigned_by, version, created_at
         FROM sv_data.approval_step_instance WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, stepId]
      )
    ).rows[0];
    if (!step) throw new NotFoundException('Approval step not found');
    if (step.status !== 'PENDING') {
      throw new ConflictException('Only pending approval steps can be reassigned');
    }

    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    if (step.assigned_user_id !== ctx.userId && !isAdmin) {
      throw new ForbiddenException(
        'Only assigned approver or tenant admin can reassign this approval step'
      );
    }

    const reqRow = (
      await client.query<{
        submitted_by: string;
        process_id: string;
        summary: string;
        record_id: string;
      }>(
        `SELECT submitted_by, process_id, summary, record_id FROM sv_data.approval_request WHERE tenant_id = $1 AND id = $2`,
        [tenantId, step.approval_request_id]
      )
    ).rows[0]!;
    const proc = (
      await client.query<{ allow_self_approval: boolean }>(
        `SELECT allow_self_approval FROM sv_data.approval_process_definition WHERE tenant_id = $1 AND id = $2`,
        [tenantId, reqRow.process_id]
      )
    ).rows[0]!;

    if (!proc.allow_self_approval && newAssigneeUserId === reqRow.submitted_by) {
      throw new ForbiddenException('Cannot reassign approval step to the original submitter');
    }

    const targetValid = (
      await client.query<{ ok: boolean }>(
        `SELECT sv_control.is_active_tenant_member($1, $2) AS ok`,
        [tenantId, newAssigneeUserId]
      )
    ).rows[0]?.ok;
    if (!targetValid) {
      throw new BadRequestException('Reassignment target must be an active tenant member');
    }

    const updated = (
      await client.query<ApprovalStepInstanceDto>(
        `UPDATE sv_data.approval_step_instance
         SET assigned_user_id = $3,
             reassigned_from_user_id = $4,
             reassigned_by = $5,
             comment = COALESCE(NULLIF($6, ''), comment),
             version = version + 1
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, approval_request_id, step_order, step_name, approver_type,
                   target_user_id, target_role_id, assigned_user_id, status, decision_by,
                   comment, decided_at, reassigned_from_user_id, reassigned_by, version, created_at`,
        [
          tenantId,
          step.id,
          newAssigneeUserId,
          step.assigned_user_id,
          ctx.userId,
          comment?.trim() ?? ''
        ]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_data.in_app_notification (
         tenant_id, user_id, title, body, category, link_record_id
       ) VALUES ($1,$2,$3,$4,'APPROVAL',$5)`,
      [
        tenantId,
        newAssigneeUserId,
        `Reassigned Approval: ${reqRow.summary}`,
        comment?.trim() || 'An approval step has been reassigned to you.',
        reqRow.record_id
      ]
    );

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'APPROVAL_REASSIGNED','approval_step',$3,$4::jsonb)`,
      [
        tenantId,
        ctx.userId,
        step.id,
        JSON.stringify({ from: step.assigned_user_id, to: newAssigneeUserId })
      ]
    );

    return updated;
  }
}
