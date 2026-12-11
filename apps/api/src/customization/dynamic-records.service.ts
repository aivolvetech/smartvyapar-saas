import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import { evaluateRuleExpressionAst, validateAndNormalizeFieldValue } from '@sv/authorization';
import type {
  CustomFieldDto,
  CustomObjectDto,
  CustomObjectPermissionDto,
  DynamicObjectRuntimeBundleDto,
  DynamicRecordDto,
  DynamicRecordHistoryDto,
  ListViewDto,
  ListViewFilterDto,
  PageLayoutDto,
  RecordTypeDto,
  ValidationRuleDto
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';

const apiNameRegex = /^[a-z][a-z0-9_]{1,48}$/;
export const STANDARD_SYSTEM_FIELDS = new Set([
  'name',
  'record_number',
  'created_at',
  'updated_at'
]);

export interface ResolvedObjectRuntime {
  object: CustomObjectDto;
  permissions: {
    canRead: boolean;
    canCreate: boolean;
    canUpdate: boolean;
    canDelete: boolean;
  };
  profileId: string | null;
  allFields: Array<CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }>;
  readableFieldMap: Map<
    string,
    CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }
  >;
  allFieldMap: Map<string, CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }>;
  recordTypes: RecordTypeDto[];
  layouts: PageLayoutDto[];
  listViews: ListViewDto[];
  validationRules: ValidationRuleDto[];
}

export interface RecordMutationEventHook {
  onRecordCommitted?: (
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
  ) => Promise<void>;
}

function formatAutoNumber(format: string, seq: number): string {
  const match = /\{0+\}/.exec(format);
  if (!match) {
    return `${format}-${String(seq).padStart(4, '0')}`;
  }
  const width = match[0].length - 2;
  return format.replace(match[0], String(seq).padStart(width, '0'));
}

export function stripForbiddenFields(
  dataJson: Record<string, unknown>,
  readableFieldMap: ReadonlyMap<
    string,
    CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }
  >
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(dataJson ?? {})) {
    if (readableFieldMap.has(key)) {
      safe[key] = value;
    }
  }
  return safe;
}

@Injectable()
export class DynamicRecordsService {
  private mutationHook?: RecordMutationEventHook;

  /** Registers an optional transactional outbox emitter (wired by AutomationModule in M08). */
  registerMutationHook(hook: RecordMutationEventHook): void {
    this.mutationHook = hook;
  }

  async resolveRuntime(
    client: PoolClient,
    tenantId: string,
    rawApiName: string,
    ctx: VerifiedTenantContext
  ): Promise<ResolvedObjectRuntime> {
    if (!apiNameRegex.test(rawApiName)) {
      throw new BadRequestException('Invalid object API name');
    }

    const obj = (
      await client.query<CustomObjectDto>(
        `SELECT id, tenant_id, api_name, singular_label, plural_label, description, help_text,
                is_standard, record_name_label, record_name_type, auto_number_format,
                auto_number_next::text, status, active, published_version, created_at, updated_at
         FROM sv_data.custom_object_definition
         WHERE tenant_id = $1 AND api_name = $2 AND status = 'PUBLISHED' AND active = true`,
        [tenantId, rawApiName]
      )
    ).rows[0];
    if (!obj) {
      throw new NotFoundException(`Published object ${rawApiName} not found`);
    }

    const assignment = (
      await client.query<{ profile_id: string | null }>(
        `SELECT profile_id FROM sv_data.user_access_assignment WHERE tenant_id = $1 AND user_id = $2`,
        [tenantId, ctx.userId]
      )
    ).rows[0];
    const profileId = assignment?.profile_id ?? null;

    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    let permissions = {
      canRead: false,
      canCreate: false,
      canUpdate: false,
      canDelete: false
    };

    if (isAdmin) {
      permissions = {
        canRead: true,
        canCreate: !ctx.isReadOnly,
        canUpdate: !ctx.isReadOnly,
        canDelete: !ctx.isReadOnly
      };
    } else if (profileId) {
      const objPerm = (
        await client.query<CustomObjectPermissionDto>(
          `SELECT object_id, profile_id, can_read, can_create, can_update, can_delete
           FROM sv_data.custom_object_permission
           WHERE tenant_id = $1 AND object_id = $2 AND profile_id = $3`,
          [tenantId, obj.id, profileId]
        )
      ).rows[0];
      if (objPerm) {
        permissions = {
          canRead: objPerm.can_read,
          canCreate: objPerm.can_create && !ctx.isReadOnly,
          canUpdate: objPerm.can_update && !ctx.isReadOnly,
          canDelete: objPerm.can_delete && !ctx.isReadOnly
        };
      }
    }

    const rawFields = (
      await client.query<CustomFieldDto>(
        `SELECT id, tenant_id, object_id, api_name, label, field_type, required, unique_enforced,
                read_only, max_length, precision, scale, default_value_json, picklist_values,
                lookup_object_id, auto_number_format, help_text, sort_order, status, created_at, updated_at
         FROM sv_data.custom_field_definition
         WHERE tenant_id = $1 AND object_id = $2 AND status = 'PUBLISHED'
         ORDER BY sort_order, created_at`,
        [tenantId, obj.id]
      )
    ).rows;

    const flsMap = new Map<string, { can_read: boolean; can_edit: boolean }>();
    if (profileId) {
      const flsRows = (
        await client.query<{ field_name: string; can_read: boolean; can_edit: boolean }>(
          `SELECT field_name, can_read, can_edit
           FROM sv_data.field_permission
           WHERE tenant_id = $1 AND profile_id = $2 AND object_name = $3`,
          [tenantId, profileId, obj.api_name]
        )
      ).rows;
      for (const row of flsRows) {
        flsMap.set(row.field_name, { can_read: row.can_read, can_edit: row.can_edit });
      }
    }

    const allFields = rawFields.map((field) => {
      const fls = flsMap.get(field.api_name);
      const effectiveRead = fls ? fls.can_read : true;
      const baseEdit = !field.read_only && field.field_type !== 'AUTO_NUMBER' && !ctx.isReadOnly;
      const effectiveEdit = effectiveRead && baseEdit && (fls ? fls.can_edit : true);
      return { ...field, effectiveRead, effectiveEdit };
    });

    const allFieldMap = new Map(allFields.map((f) => [f.api_name, f]));
    const readableFieldMap = new Map(
      allFields.filter((f) => f.effectiveRead).map((f) => [f.api_name, f])
    );

    const allRecordTypes = (
      await client.query<RecordTypeDto>(
        `SELECT id, tenant_id, object_id, developer_name, label, description, active, is_default,
                layout_id, picklist_restrictions_json, allowed_profile_ids, created_at, updated_at
         FROM sv_data.record_type_definition
         WHERE tenant_id = $1 AND object_id = $2 AND active = true
         ORDER BY is_default DESC, label`,
        [tenantId, obj.id]
      )
    ).rows;

    const recordTypes = isAdmin
      ? allRecordTypes
      : allRecordTypes.filter(
          (rt) =>
            rt.allowed_profile_ids.length === 0 ||
            (profileId !== null && rt.allowed_profile_ids.includes(profileId))
        );

    const rawLayouts = (
      await client.query<PageLayoutDto>(
        `SELECT id, tenant_id, object_id, name, layout_type, status, is_default, sections_json,
                related_sections_json, profile_assignments_json, highlights_fields_json, quick_actions_json,
                published_version, created_at, updated_at
         FROM sv_data.page_layout_definition
         WHERE tenant_id = $1 AND object_id = $2 AND status = 'PUBLISHED'
         ORDER BY is_default DESC, created_at`,
        [tenantId, obj.id]
      )
    ).rows;

    const layouts = rawLayouts.map((layout) => ({
      ...layout,
      sections_json: (layout.sections_json ?? []).map((sec) => ({
        ...sec,
        fields: (sec.fields ?? []).filter((f) => readableFieldMap.has(f.fieldApiName))
      })),
      highlights_fields_json: (layout.highlights_fields_json ?? []).filter(
        (fname) => fname === 'name' || fname === 'record_number' || readableFieldMap.has(fname)
      ),
      quick_actions_json: layout.quick_actions_json ?? ['EDIT', 'SUBMIT_APPROVAL', 'ARCHIVE']
    }));

    const listViews = (
      await client.query<ListViewDto>(
        `SELECT id, tenant_id, object_id, name, visibility, owner_user_id, is_default,
                columns_json, filters_json, filter_logic, sort_field, sort_dir, created_at, updated_at
         FROM sv_data.list_view_definition
         WHERE tenant_id = $1 AND object_id = $2
           AND (visibility = 'SHARED' OR owner_user_id = $3)
         ORDER BY is_default DESC, name`,
        [tenantId, obj.id, ctx.userId]
      )
    ).rows;

    const validationRules = (
      await client.query<ValidationRuleDto>(
        `SELECT id, tenant_id, object_id, rule_name, active, description, expression_json,
                error_field_api_name, error_message, created_at, updated_at
         FROM sv_data.validation_rule_definition
         WHERE tenant_id = $1 AND object_id = $2 AND active = true
         ORDER BY rule_name`,
        [tenantId, obj.id]
      )
    ).rows;

    return {
      object: obj,
      permissions,
      profileId,
      allFields,
      readableFieldMap,
      allFieldMap,
      recordTypes,
      layouts,
      listViews,
      validationRules
    };
  }

  assertFieldQueryable(runtime: ResolvedObjectRuntime, fieldName: string): void {
    if (STANDARD_SYSTEM_FIELDS.has(fieldName)) {
      return;
    }
    const existing = runtime.allFieldMap.get(fieldName);
    if (!existing) {
      throw new BadRequestException(`Unknown field: ${fieldName}`);
    }
    if (!existing.effectiveRead) {
      throw new ForbiddenException(
        `Field-level security denies read/filter access to ${fieldName}`
      );
    }
  }

  /**
   * Enforces explicit record-level org/branch/warehouse isolation consistently.
   * When a non-admin caller has explicit scope assignments, NULL/unassigned record scopes
   * are denied so confidential or branch-bound records cannot leak via NULL scope.
   */
  assertRecordScope(
    ctx: VerifiedTenantContext,
    record: {
      organization_id: string | null;
      branch_id: string | null;
      warehouse_id: string | null;
    }
  ): void {
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') {
      return;
    }
    if (ctx.allowedOrganizations.length > 0) {
      if (!record.organization_id || !ctx.allowedOrganizations.includes(record.organization_id)) {
        throw new ForbiddenException(
          'Record belongs to an unassigned or different organization scope'
        );
      }
    }
    if (ctx.allowedBranches.length > 0) {
      if (!record.branch_id || !ctx.allowedBranches.includes(record.branch_id)) {
        throw new ForbiddenException('Record belongs to an unassigned or different branch scope');
      }
    }
    if (ctx.allowedWarehouses.length > 0) {
      if (!record.warehouse_id || !ctx.allowedWarehouses.includes(record.warehouse_id)) {
        throw new ForbiddenException(
          'Record belongs to an unassigned or different warehouse scope'
        );
      }
    }
  }

  /**
   * Validates organization -> branch -> warehouse hierarchy and caller authorization,
   * deriving parent references deterministically when child IDs are supplied.
   */
  async validateAndResolveScopeRefs(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    refs: {
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
    }
  ): Promise<{
    organizationId: string | null;
    branchId: string | null;
    warehouseId: string | null;
  }> {
    let organizationId = refs.organizationId ?? null;
    let branchId = refs.branchId ?? null;
    const warehouseId = refs.warehouseId ?? null;

    if (warehouseId) {
      const wh = (
        await client.query<{ branch_id: string; org_id: string }>(
          `SELECT w.branch_id, b.organization_id AS org_id
           FROM sv_data.warehouse w
           JOIN sv_data.branch b ON b.tenant_id = w.tenant_id AND b.id = w.branch_id
           WHERE w.tenant_id = $1 AND w.id = $2`,
          [tenantId, warehouseId]
        )
      ).rows[0];
      if (!wh) throw new BadRequestException('Invalid warehouseId for tenant');
      if (branchId && wh.branch_id !== branchId) {
        throw new BadRequestException('Warehouse does not belong to selected branch');
      }
      if (organizationId && wh.org_id !== organizationId) {
        throw new BadRequestException('Warehouse does not belong to selected organization');
      }
      branchId = branchId ?? wh.branch_id;
      organizationId = organizationId ?? wh.org_id;
    }

    if (branchId) {
      const br = (
        await client.query<{ organization_id: string }>(
          `SELECT organization_id FROM sv_data.branch WHERE tenant_id = $1 AND id = $2`,
          [tenantId, branchId]
        )
      ).rows[0];
      if (!br) throw new BadRequestException('Invalid branchId for tenant');
      if (organizationId && br.organization_id !== organizationId) {
        throw new BadRequestException('Branch does not belong to selected organization');
      }
      organizationId = organizationId ?? br.organization_id;
    }

    if (organizationId) {
      const orgExists = (
        await client.query(`SELECT 1 FROM sv_data.organization WHERE tenant_id = $1 AND id = $2`, [
          tenantId,
          organizationId
        ])
      ).rowCount;
      if (!orgExists) throw new BadRequestException('Invalid organizationId for tenant');
    }

    this.assertRecordScope(ctx, {
      organization_id: organizationId,
      branch_id: branchId,
      warehouse_id: warehouseId
    });

    return { organizationId, branchId, warehouseId };
  }

  private async validateRecordPayloadAndNormalize(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    runtime: ResolvedObjectRuntime,
    suppliedData: Record<string, unknown>,
    existingData: Record<string, unknown>,
    recordType: RecordTypeDto | null,
    isCreate: boolean,
    generatedAutoNumbers: Map<string, string>,
    systemBypassFls = false
  ): Promise<{
    normalizedData: Record<string, unknown>;
    uniqueKeys: Array<{ fieldApiName: string; normalizedValue: string }>;
  }> {
    for (const [key] of Object.entries(suppliedData)) {
      const field = runtime.allFieldMap.get(key);
      if (!field) {
        throw new BadRequestException(`Unknown field in payload: ${key}`);
      }
      if (
        !field.effectiveEdit &&
        !(systemBypassFls && field.field_type !== 'AUTO_NUMBER' && !field.read_only)
      ) {
        throw new ForbiddenException(`Field ${key} is read-only or denied by field-level security`);
      }
    }

    const merged: Record<string, unknown> = { ...existingData };
    for (const field of runtime.allFields) {
      if (generatedAutoNumbers.has(field.api_name)) {
        merged[field.api_name] = generatedAutoNumbers.get(field.api_name);
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(suppliedData, field.api_name)) {
        merged[field.api_name] = suppliedData[field.api_name];
      } else if (
        isCreate &&
        merged[field.api_name] === undefined &&
        field.default_value_json !== null &&
        field.default_value_json !== undefined
      ) {
        merged[field.api_name] = field.default_value_json;
      }
    }

    const normalizedData: Record<string, unknown> = { ...existingData };
    const uniqueKeys: Array<{ fieldApiName: string; normalizedValue: string }> = [];

    for (const field of runtime.allFields) {
      const rawVal = merged[field.api_name];
      const skipEditValidation =
        !isCreate && !Object.prototype.hasOwnProperty.call(suppliedData, field.api_name);

      if (field.required && field.effectiveRead && !skipEditValidation) {
        const isBlank =
          rawVal === undefined ||
          rawVal === null ||
          (typeof rawVal === 'string' && rawVal.trim().length === 0) ||
          (Array.isArray(rawVal) && rawVal.length === 0);
        if (isBlank && (field.effectiveEdit || isCreate)) {
          throw new BadRequestException(
            `Required field missing: ${field.label} (${field.api_name})`
          );
        }
      }

      if (rawVal === undefined || rawVal === null || rawVal === '') {
        if (Object.prototype.hasOwnProperty.call(suppliedData, field.api_name)) {
          normalizedData[field.api_name] = null;
        }
        continue;
      }

      const picklistOverride =
        recordType &&
        recordType.picklist_restrictions_json &&
        Array.isArray(recordType.picklist_restrictions_json[field.api_name])
          ? recordType.picklist_restrictions_json[field.api_name]
          : undefined;

      if (!skipEditValidation || isCreate) {
        const result = validateAndNormalizeFieldValue(field, rawVal, picklistOverride);
        if (!result.valid) {
          throw new BadRequestException(result.error ?? `Invalid value for ${field.api_name}`);
        }
        normalizedData[field.api_name] = result.normalizedValue;

        if (field.field_type === 'LOOKUP' && typeof result.normalizedValue === 'string') {
          if (!field.lookup_object_id) {
            throw new BadRequestException(
              `Lookup field ${field.api_name} has no target object configured`
            );
          }
          const targetRec = (
            await client.query<{
              organization_id: string | null;
              branch_id: string | null;
              warehouse_id: string | null;
            }>(
              `SELECT organization_id, branch_id, warehouse_id
               FROM sv_data.dynamic_record
               WHERE tenant_id = $1 AND object_id = $2 AND id = $3 AND archived = false`,
              [tenantId, field.lookup_object_id, result.normalizedValue]
            )
          ).rows[0];
          if (!targetRec) {
            throw new BadRequestException(
              `Referenced lookup record not found or belongs to another tenant/object for field ${field.api_name}`
            );
          }
          this.assertRecordScope(ctx, targetRec);
        }

        if (field.unique_enforced && result.normalizedUniqueKey) {
          uniqueKeys.push({
            fieldApiName: field.api_name,
            normalizedValue: result.normalizedUniqueKey
          });
        }
      } else if (field.unique_enforced) {
        const recheck = validateAndNormalizeFieldValue(
          field,
          normalizedData[field.api_name],
          picklistOverride
        );
        if (recheck.valid && recheck.normalizedUniqueKey) {
          uniqueKeys.push({
            fieldApiName: field.api_name,
            normalizedValue: recheck.normalizedUniqueKey
          });
        }
      }
    }

    return { normalizedData, uniqueKeys };
  }

  private evaluateValidationRulesOrThrow(
    rules: ValidationRuleDto[],
    dataContext: Record<string, unknown>
  ): void {
    for (const rule of rules) {
      if (!rule.active) continue;
      if (evaluateRuleExpressionAst(rule.expression_json, dataContext)) {
        throw new BadRequestException({
          message: rule.error_message,
          ruleName: rule.rule_name,
          field: rule.error_field_api_name
        });
      }
    }
  }

  private buildSqlFilterCondition(
    filter: ListViewFilterDto,
    params: unknown[],
    runtime: ResolvedObjectRuntime
  ): string {
    this.assertFieldQueryable(runtime, filter.field);
    const expr =
      filter.field === 'name'
        ? 'r.name'
        : filter.field === 'record_number'
          ? 'r.record_number'
          : filter.field === 'created_at'
            ? 'r.created_at::text'
            : filter.field === 'updated_at'
              ? 'r.updated_at::text'
              : `(r.data_json ->> $${params.push(filter.field)})`;

    const fieldDef = runtime.readableFieldMap.get(filter.field);
    const isNumeric =
      fieldDef && ['INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENTAGE'].includes(fieldDef.field_type);

    const valStr = String(filter.value);
    switch (filter.operator) {
      case 'EQUALS':
        params.push(valStr);
        return `${expr} = $${params.length}`;
      case 'NOT_EQUALS':
        params.push(valStr);
        return `COALESCE(${expr}, '') <> $${params.length}`;
      case 'CONTAINS':
        params.push(`%${valStr}%`);
        return `COALESCE(${expr}, '') ILIKE $${params.length}`;
      case 'GT':
      case 'LT':
      case 'GTE':
      case 'LTE': {
        const sqlOp =
          filter.operator === 'GT'
            ? '>'
            : filter.operator === 'LT'
              ? '<'
              : filter.operator === 'GTE'
                ? '>='
                : '<=';
        if (isNumeric) {
          const num = Number(filter.value);
          if (!Number.isFinite(num)) {
            throw new BadRequestException(
              `Numeric filter value required for field ${filter.field}`
            );
          }
          params.push(num);
          return `(CASE WHEN (${expr}) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (${expr})::numeric ELSE NULL END) ${sqlOp} $${params.length}`;
        }
        params.push(valStr);
        return `${expr} ${sqlOp} $${params.length}`;
      }
    }
  }

  async getRuntimeBundle(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    objectApiName: string
  ): Promise<DynamicObjectRuntimeBundleDto> {
    const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
    if (!runtime.permissions.canRead) {
      throw new ForbiddenException(`Read access denied for object ${objectApiName}`);
    }
    return {
      object: runtime.object,
      permissions: runtime.permissions,
      fields: runtime.allFields.filter((f) => f.effectiveRead),
      recordTypes: runtime.recordTypes,
      layouts: runtime.layouts,
      listViews: runtime.listViews
    };
  }

  async listRecords(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    objectApiName: string,
    opts: {
      viewId?: string;
      search?: string;
      filterField?: string;
      filterOp?: 'EQUALS' | 'NOT_EQUALS' | 'CONTAINS' | 'GT' | 'LT' | 'GTE' | 'LTE';
      filterValue?: string;
      sortField?: string;
      sortDir?: 'ASC' | 'DESC';
      archived?: boolean;
      limit?: number;
      offset?: number;
    }
  ): Promise<{ items: DynamicRecordDto[]; total: number; limit: number; offset: number }> {
    const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
    if (!runtime.permissions.canRead) {
      throw new ForbiddenException(`Read permission denied on ${objectApiName}`);
    }

    const limit = Math.min(Math.max(opts.limit ?? 25, 1), 100);
    const offset = Math.max(opts.offset ?? 0, 0);
    const archived = opts.archived ?? false;

    const whereParams: unknown[] = [tenantId, runtime.object.id, archived];
    const whereClauses: string[] = ['r.tenant_id = $1', 'r.object_id = $2', 'r.archived = $3'];

    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length > 0) {
        whereParams.push(ctx.allowedOrganizations);
        whereClauses.push(`r.organization_id = ANY($${whereParams.length}::uuid[])`);
      }
      if (ctx.allowedBranches.length > 0) {
        whereParams.push(ctx.allowedBranches);
        whereClauses.push(`r.branch_id = ANY($${whereParams.length}::uuid[])`);
      }
      if (ctx.allowedWarehouses.length > 0) {
        whereParams.push(ctx.allowedWarehouses);
        whereClauses.push(`r.warehouse_id = ANY($${whereParams.length}::uuid[])`);
      }
    }

    let effectiveSortField = opts.sortField ?? 'created_at';
    let effectiveSortDir = opts.sortDir === 'ASC' ? 'ASC' : 'DESC';

    if (opts.viewId) {
      const view = runtime.listViews.find((v) => v.id === opts.viewId);
      if (!view) {
        throw new NotFoundException('List view not found or inaccessible');
      }
      if (!opts.sortField) effectiveSortField = view.sort_field || 'created_at';
      if (!opts.sortDir) effectiveSortDir = view.sort_dir === 'ASC' ? 'ASC' : 'DESC';

      const viewFilters = Array.isArray(view.filters_json) ? view.filters_json : [];
      if (viewFilters.length > 0) {
        const joiner = view.filter_logic === 'OR' ? ' OR ' : ' AND ';
        const parts = viewFilters.map((vf) =>
          this.buildSqlFilterCondition(vf, whereParams, runtime)
        );
        whereClauses.push(`(${parts.join(joiner)})`);
      }
    }

    if (opts.filterField) {
      const cond = this.buildSqlFilterCondition(
        {
          field: opts.filterField,
          operator: opts.filterOp ?? 'EQUALS',
          value: opts.filterValue ?? ''
        },
        whereParams,
        runtime
      );
      whereClauses.push(cond);
    }

    if (opts.search && opts.search.trim().length > 0) {
      whereParams.push(`%${opts.search.trim()}%`);
      const sIdx = whereParams.length;
      const readableTextOrParts = [
        'r.name ILIKE $' + sIdx,
        `COALESCE(r.record_number, '') ILIKE $${sIdx}`
      ];
      for (const f of runtime.readableFieldMap.values()) {
        whereParams.push(f.api_name);
        readableTextOrParts.push(
          `COALESCE(r.data_json ->> $${whereParams.length}, '') ILIKE $${sIdx}`
        );
      }
      whereClauses.push(`(${readableTextOrParts.join(' OR ')})`);
    }

    this.assertFieldQueryable(runtime, effectiveSortField);
    const whereSql = whereClauses.join(' AND ');

    // Execute count query strictly using whereParams BEFORE pushing sort/limit/offset parameters!
    const total = Number(
      (
        await client.query<{ total: string }>(
          `SELECT count(*)::text AS total FROM sv_data.dynamic_record r WHERE ${whereSql}`,
          whereParams
        )
      ).rows[0]?.total ?? 0
    );

    const rowParams = [...whereParams];
    let orderByExpr: string;
    if (effectiveSortField === 'name') {
      orderByExpr = 'r.name';
    } else if (effectiveSortField === 'record_number') {
      orderByExpr = 'r.record_number';
    } else if (effectiveSortField === 'created_at') {
      orderByExpr = 'r.created_at';
    } else if (effectiveSortField === 'updated_at') {
      orderByExpr = 'r.updated_at';
    } else {
      const sortDef = runtime.readableFieldMap.get(effectiveSortField)!;
      rowParams.push(sortDef.api_name);
      const pIdx = rowParams.length;
      orderByExpr = ['INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENTAGE'].includes(sortDef.field_type)
        ? `CASE WHEN (r.data_json ->> $${pIdx}) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (r.data_json ->> $${pIdx})::numeric ELSE NULL END`
        : `r.data_json ->> $${pIdx}`;
    }

    rowParams.push(limit, offset);
    const rows = (
      await client.query<DynamicRecordDto>(
        `SELECT r.id, r.tenant_id, r.object_id, r.record_type_id, r.organization_id, r.branch_id,
                r.warehouse_id, r.owner_user_id, r.created_by, r.updated_by, r.record_number,
                r.name, r.data_json, r.archived, r.approval_locked, r.approval_status, r.version, r.created_at, r.updated_at
         FROM sv_data.dynamic_record r
         WHERE ${whereSql}
         ORDER BY ${orderByExpr} ${effectiveSortDir} NULLS LAST, r.id DESC
         LIMIT $${rowParams.length - 1} OFFSET $${rowParams.length}`,
        rowParams
      )
    ).rows;

    return {
      items: rows.map((row) => ({
        ...row,
        data_json: stripForbiddenFields(row.data_json, runtime.readableFieldMap)
      })),
      total,
      limit,
      offset
    };
  }

  async getRecord(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    objectApiName: string,
    recordId: string
  ): Promise<{ record: DynamicRecordDto; history: DynamicRecordHistoryDto[] }> {
    const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
    if (!runtime.permissions.canRead) {
      throw new ForbiddenException(`Read permission denied on ${objectApiName}`);
    }

    const row = (
      await client.query<DynamicRecordDto>(
        `SELECT id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                version, approval_locked, approval_status, created_at, updated_at
         FROM sv_data.dynamic_record
         WHERE tenant_id = $1 AND object_id = $2 AND id = $3`,
        [tenantId, runtime.object.id, recordId]
      )
    ).rows[0];
    if (!row) throw new NotFoundException('Dynamic record not found');
    this.assertRecordScope(ctx, row);

    const historyRows = (
      await client.query<DynamicRecordHistoryDto>(
        `SELECT id, record_id, action, actor_user_id, changes_json, created_at
         FROM sv_data.dynamic_record_history
         WHERE tenant_id = $1 AND record_id = $2
         ORDER BY created_at DESC LIMIT 50`,
        [tenantId, recordId]
      )
    ).rows;

    const safeHistory = historyRows.map((h) => {
      const cleanChanges: Record<string, { before?: unknown; after?: unknown }> = {};
      for (const [k, v] of Object.entries(h.changes_json ?? {})) {
        if (
          STANDARD_SYSTEM_FIELDS.has(k) ||
          runtime.readableFieldMap.has(k) ||
          k === 'record_type_id' ||
          k === 'owner_user_id'
        ) {
          cleanChanges[k] = v;
        }
      }
      return { ...h, changes_json: cleanChanges };
    });

    return {
      record: {
        ...row,
        data_json: stripForbiddenFields(row.data_json, runtime.readableFieldMap)
      },
      history: safeHistory
    };
  }

  async createRecord(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    objectApiName: string,
    data: {
      name?: string;
      recordTypeId?: string | null;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
      ownerUserId?: string;
      data?: Record<string, unknown>;
    },
    automationContext?: { depth?: number; correlationId?: string }
  ): Promise<DynamicRecordDto> {
    const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
    if (runtime.object.is_standard)
      throw new ForbiddenException('Standard records must use their domain workflow');
    if (!runtime.permissions.canCreate) {
      throw new ForbiddenException(`Create permission denied on ${objectApiName}`);
    }

    const resolvedScope = await this.validateAndResolveScopeRefs(client, tenantId, ctx, {
      organizationId: data.organizationId ?? null,
      branchId: data.branchId ?? null,
      warehouseId: data.warehouseId ?? null
    });

    const targetOwnerId = data.ownerUserId ?? ctx.userId;
    if (targetOwnerId !== ctx.userId) {
      const activeMember = (
        await client.query(
          `SELECT 1 FROM sv_control.membership WHERE tenant_id = $1 AND user_id = $2 AND active = true`,
          [tenantId, targetOwnerId]
        )
      ).rowCount;
      if (!activeMember) {
        throw new BadRequestException(
          'Assigned record owner must be an active member of the tenant'
        );
      }
    }

    let chosenRt: RecordTypeDto | null = null;
    if (data.recordTypeId) {
      const rawRt = (
        await client.query<RecordTypeDto>(
          `SELECT id, tenant_id, object_id, developer_name, label, description, active, is_default,
                  layout_id, picklist_restrictions_json, allowed_profile_ids, created_at, updated_at
           FROM sv_data.record_type_definition WHERE tenant_id = $1 AND object_id = $2 AND id = $3`,
          [tenantId, runtime.object.id, data.recordTypeId]
        )
      ).rows[0];
      if (!rawRt || !rawRt.active) {
        throw new BadRequestException('Selected record type is invalid or inactive');
      }
      if (!runtime.recordTypes.some((rt) => rt.id === rawRt.id)) {
        throw new ForbiddenException('Record type is not permitted for your profile');
      }
      chosenRt = rawRt;
    } else {
      chosenRt = runtime.recordTypes.find((rt) => rt.is_default) ?? null;
    }

    let recordNumber: string | null = null;
    let recordName = data.name?.trim() ?? '';
    const generatedAutoNumbers = new Map<string, string>();
    const autoFields = runtime.allFields.filter((f) => f.field_type === 'AUTO_NUMBER');

    if (runtime.object.record_name_type === 'AUTO_NUMBER' || autoFields.length > 0) {
      const seqRow = (
        await client.query<{ seq: string; auto_number_format: string }>(
          `UPDATE sv_data.custom_object_definition
           SET auto_number_next = auto_number_next + 1
           WHERE tenant_id = $1 AND id = $2
           RETURNING (auto_number_next - 1)::text AS seq, auto_number_format`,
          [tenantId, runtime.object.id]
        )
      ).rows[0]!;
      const seqNum = Number(seqRow.seq);
      if (runtime.object.record_name_type === 'AUTO_NUMBER') {
        recordNumber = formatAutoNumber(seqRow.auto_number_format, seqNum);
        if (!recordName) {
          recordName = recordNumber;
        }
      }
      for (const af of autoFields) {
        const val = formatAutoNumber(af.auto_number_format || seqRow.auto_number_format, seqNum);
        generatedAutoNumbers.set(af.api_name, val);
        if (!recordNumber) {
          recordNumber = val;
        }
      }
    }

    if (!recordName) {
      throw new BadRequestException(`${runtime.object.record_name_label} is required`);
    }

    const { normalizedData, uniqueKeys } = await this.validateRecordPayloadAndNormalize(
      client,
      tenantId,
      ctx,
      runtime,
      data.data ?? {},
      {},
      chosenRt,
      true,
      generatedAutoNumbers
    );

    this.evaluateValidationRulesOrThrow(runtime.validationRules, {
      ...normalizedData,
      name: recordName,
      record_number: recordNumber
    });

    const inserted = (
      await client.query<DynamicRecordDto>(
        `INSERT INTO sv_data.dynamic_record (
           tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
           owner_user_id, created_by, updated_by, record_number, name, data_json
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11::jsonb)
         RETURNING id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                   owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                   version, approval_locked, approval_status, created_at, updated_at`,
        [
          tenantId,
          runtime.object.id,
          chosenRt?.id ?? null,
          resolvedScope.organizationId,
          resolvedScope.branchId,
          resolvedScope.warehouseId,
          targetOwnerId,
          ctx.userId,
          recordNumber,
          recordName,
          JSON.stringify(normalizedData)
        ]
      )
    ).rows[0]!;

    for (const uk of uniqueKeys) {
      try {
        await client.query(
          `INSERT INTO sv_data.dynamic_record_unique_index (
             tenant_id, object_id, field_api_name, normalized_value, record_id
           ) VALUES ($1,$2,$3,$4,$5)`,
          [tenantId, runtime.object.id, uk.fieldApiName, uk.normalizedValue, inserted.id]
        );
      } catch (err: unknown) {
        if ((err as { code?: string })?.code === '23505') {
          throw new ConflictException(
            `Duplicate value violates unique constraint on field ${uk.fieldApiName}`
          );
        }
        throw err;
      }
    }

    const changes: Record<string, { after: unknown }> = {
      name: { after: recordName }
    };
    for (const [k, v] of Object.entries(normalizedData)) {
      changes[k] = { after: v };
    }

    await client.query(
      `INSERT INTO sv_data.dynamic_record_history (tenant_id, object_id, record_id, action, actor_user_id, changes_json)
       VALUES ($1,$2,$3,'CREATED',$4,$5::jsonb)`,
      [tenantId, runtime.object.id, inserted.id, ctx.userId, JSON.stringify(changes)]
    );

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'DYNAMIC_RECORD_CREATED',$3,$4,$5::jsonb)`,
      [
        tenantId,
        ctx.userId,
        `dynamic:${objectApiName}`,
        inserted.id,
        JSON.stringify({ record_number: recordNumber })
      ]
    );

    if (this.mutationHook?.onRecordCommitted) {
      await this.mutationHook.onRecordCommitted(client, {
        tenantId,
        eventType: 'RECORD_CREATED',
        object: runtime.object,
        record: inserted,
        actorUserId: ctx.userId,
        beforeData: null,
        afterData: { ...normalizedData, name: recordName, record_number: recordNumber },
        changedFields: Object.keys(normalizedData),
        depth: automationContext?.depth ?? 0,
        correlationId: automationContext?.correlationId
      });
    }

    return {
      ...inserted,
      data_json: stripForbiddenFields(inserted.data_json, runtime.readableFieldMap)
    };
  }

  async updateRecord(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    objectApiName: string,
    recordId: string,
    data: {
      version: number;
      name?: string;
      recordTypeId?: string | null;
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
      ownerUserId?: string;
      data?: Record<string, unknown>;
    },
    options?: { bypassApprovalLock?: boolean; depth?: number; correlationId?: string }
  ): Promise<DynamicRecordDto> {
    const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
    if (runtime.object.is_standard)
      throw new ForbiddenException('Standard records must use their domain workflow');
    if (!runtime.permissions.canUpdate) {
      throw new ForbiddenException(`Update permission denied on ${objectApiName}`);
    }

    const existing = (
      await client.query<DynamicRecordDto & { approval_locked?: boolean }>(
        `SELECT id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                version, approval_locked, approval_status, created_at, updated_at
         FROM sv_data.dynamic_record
         WHERE tenant_id = $1 AND object_id = $2 AND id = $3
         FOR UPDATE`,
        [tenantId, runtime.object.id, recordId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Dynamic record not found');
    this.assertRecordScope(ctx, existing);
    if (existing.archived) {
      throw new BadRequestException(
        'Archived records cannot be modified; restore the record first'
      );
    }
    if (!options?.bypassApprovalLock && existing.approval_locked) {
      throw new ConflictException('Record is locked while an approval request is pending');
    }

    if (data.version !== existing.version) {
      throw new ConflictException(
        `Optimistic concurrency conflict: expected version ${existing.version}, received ${data.version}`
      );
    }

    const resolvedScope = await this.validateAndResolveScopeRefs(client, tenantId, ctx, {
      organizationId:
        data.organizationId === undefined ? existing.organization_id : data.organizationId,
      branchId: data.branchId === undefined ? existing.branch_id : data.branchId,
      warehouseId: data.warehouseId === undefined ? existing.warehouse_id : data.warehouseId
    });

    const nextOwnerUserId = data.ownerUserId ?? existing.owner_user_id;
    if (data.ownerUserId && data.ownerUserId !== existing.owner_user_id) {
      const activeMember = (
        await client.query(
          `SELECT 1 FROM sv_control.membership WHERE tenant_id = $1 AND user_id = $2 AND active = true`,
          [tenantId, data.ownerUserId]
        )
      ).rowCount;
      if (!activeMember) {
        throw new BadRequestException('Target record owner must be an active tenant member');
      }
    }

    let chosenRt: RecordTypeDto | null = null;
    const targetRtId =
      data.recordTypeId === undefined ? existing.record_type_id : data.recordTypeId;
    if (targetRtId) {
      const rawRt = (
        await client.query<RecordTypeDto>(
          `SELECT id, tenant_id, object_id, developer_name, label, description, active, is_default,
                  layout_id, picklist_restrictions_json, allowed_profile_ids, created_at, updated_at
           FROM sv_data.record_type_definition WHERE tenant_id = $1 AND object_id = $2 AND id = $3`,
          [tenantId, runtime.object.id, targetRtId]
        )
      ).rows[0];
      if (!rawRt || !rawRt.active) {
        throw new BadRequestException('Target record type is invalid or inactive');
      }
      if (
        data.recordTypeId !== undefined &&
        !runtime.recordTypes.some((rt) => rt.id === rawRt.id)
      ) {
        throw new ForbiddenException('Record type is not permitted for your profile');
      }
      chosenRt = rawRt;
    }

    const nextName = data.name?.trim() ?? existing.name;
    const { normalizedData, uniqueKeys } = await this.validateRecordPayloadAndNormalize(
      client,
      tenantId,
      ctx,
      runtime,
      data.data ?? {},
      existing.data_json ?? {},
      chosenRt,
      false,
      new Map()
    );

    this.evaluateValidationRulesOrThrow(runtime.validationRules, {
      ...normalizedData,
      name: nextName,
      record_number: existing.record_number
    });

    await client.query(
      `DELETE FROM sv_data.dynamic_record_unique_index WHERE tenant_id = $1 AND record_id = $2`,
      [tenantId, existing.id]
    );
    for (const uk of uniqueKeys) {
      try {
        await client.query(
          `INSERT INTO sv_data.dynamic_record_unique_index (
             tenant_id, object_id, field_api_name, normalized_value, record_id
           ) VALUES ($1,$2,$3,$4,$5)`,
          [tenantId, runtime.object.id, uk.fieldApiName, uk.normalizedValue, existing.id]
        );
      } catch (err: unknown) {
        if ((err as { code?: string })?.code === '23505') {
          throw new ConflictException(
            `Duplicate value violates unique constraint on field ${uk.fieldApiName}`
          );
        }
        throw err;
      }
    }

    const updated = (
      await client.query<DynamicRecordDto>(
        `UPDATE sv_data.dynamic_record SET
           record_type_id = $4,
           organization_id = $5,
           branch_id = $6,
           warehouse_id = $7,
           owner_user_id = $8,
           updated_by = $9,
           name = $10,
           data_json = $11::jsonb,
           version = version + 1,
           updated_at = now()
         WHERE tenant_id = $1 AND object_id = $2 AND id = $3
         RETURNING id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                   owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                   version, approval_locked, approval_status, created_at, updated_at`,
        [
          tenantId,
          runtime.object.id,
          existing.id,
          targetRtId,
          resolvedScope.organizationId,
          resolvedScope.branchId,
          resolvedScope.warehouseId,
          nextOwnerUserId,
          ctx.userId,
          nextName,
          JSON.stringify(normalizedData)
        ]
      )
    ).rows[0]!;

    const changes: Record<string, { before?: unknown; after?: unknown }> = {};
    if (nextName !== existing.name) {
      changes['name'] = { before: existing.name, after: nextName };
    }
    if (targetRtId !== existing.record_type_id) {
      changes['record_type_id'] = { before: existing.record_type_id, after: targetRtId };
    }
    if (nextOwnerUserId !== existing.owner_user_id) {
      changes['owner_user_id'] = { before: existing.owner_user_id, after: nextOwnerUserId };
    }
    for (const k of Object.keys(data.data ?? {})) {
      const beforeVal = (existing.data_json ?? {})[k];
      const afterVal = normalizedData[k];
      if (JSON.stringify(beforeVal) !== JSON.stringify(afterVal)) {
        changes[k] = { before: beforeVal, after: afterVal };
      }
    }

    if (Object.keys(changes).length > 0) {
      await client.query(
        `INSERT INTO sv_data.dynamic_record_history (tenant_id, object_id, record_id, action, actor_user_id, changes_json)
         VALUES ($1,$2,$3,'UPDATED',$4,$5::jsonb)`,
        [tenantId, runtime.object.id, existing.id, ctx.userId, JSON.stringify(changes)]
      );
    }

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'DYNAMIC_RECORD_UPDATED',$3,$4,$5::jsonb)`,
      [
        tenantId,
        ctx.userId,
        `dynamic:${objectApiName}`,
        existing.id,
        JSON.stringify({ version: updated.version })
      ]
    );

    if (this.mutationHook?.onRecordCommitted) {
      await this.mutationHook.onRecordCommitted(client, {
        tenantId,
        eventType: 'RECORD_UPDATED',
        object: runtime.object,
        record: updated,
        actorUserId: ctx.userId,
        beforeData: {
          ...(existing.data_json ?? {}),
          name: existing.name,
          record_number: existing.record_number
        },
        afterData: { ...normalizedData, name: nextName, record_number: updated.record_number },
        changedFields: Object.keys(changes),
        depth: options?.depth ?? 0,
        correlationId: options?.correlationId
      });
    }

    return {
      ...updated,
      data_json: stripForbiddenFields(updated.data_json, runtime.readableFieldMap)
    };
  }

  async archiveRecord(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    objectApiName: string,
    recordId: string
  ): Promise<DynamicRecordDto> {
    const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
    if (!runtime.permissions.canDelete && !runtime.permissions.canUpdate) {
      throw new ForbiddenException(`Archive permission denied on ${objectApiName}`);
    }

    const existing = (
      await client.query<DynamicRecordDto>(
        `SELECT id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                version, approval_locked, approval_status, created_at, updated_at
         FROM sv_data.dynamic_record
         WHERE tenant_id = $1 AND object_id = $2 AND id = $3
         FOR UPDATE`,
        [tenantId, runtime.object.id, recordId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Dynamic record not found');
    this.assertRecordScope(ctx, existing);
    if (existing.approval_locked) {
      throw new ConflictException('Record is locked while an approval request is pending');
    }

    await client.query(
      `DELETE FROM sv_data.dynamic_record_unique_index WHERE tenant_id = $1 AND record_id = $2`,
      [tenantId, existing.id]
    );

    const updated = (
      await client.query<DynamicRecordDto>(
        `UPDATE sv_data.dynamic_record SET archived = true, updated_by = $4, version = version + 1, updated_at = now()
         WHERE tenant_id = $1 AND object_id = $2 AND id = $3
         RETURNING id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                   owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                   version, approval_locked, approval_status, created_at, updated_at`,
        [tenantId, runtime.object.id, existing.id, ctx.userId]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_data.dynamic_record_history (tenant_id, object_id, record_id, action, actor_user_id, changes_json)
       VALUES ($1,$2,$3,'ARCHIVED',$4,$5::jsonb)`,
      [
        tenantId,
        runtime.object.id,
        existing.id,
        ctx.userId,
        JSON.stringify({ archived: { before: false, after: true } })
      ]
    );

    if (this.mutationHook?.onRecordCommitted) {
      await this.mutationHook.onRecordCommitted(client, {
        tenantId,
        eventType: 'RECORD_ARCHIVED',
        object: runtime.object,
        record: updated,
        actorUserId: ctx.userId,
        beforeData: { ...(existing.data_json ?? {}), archived: false, name: existing.name },
        afterData: { ...(updated.data_json ?? {}), archived: true, name: updated.name },
        changedFields: ['archived']
      });
    }

    return {
      ...updated,
      data_json: stripForbiddenFields(updated.data_json, runtime.readableFieldMap)
    };
  }

  async restoreRecord(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    objectApiName: string,
    recordId: string
  ): Promise<DynamicRecordDto> {
    const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
    if (!runtime.permissions.canUpdate && !runtime.permissions.canCreate) {
      throw new ForbiddenException(`Restore permission denied on ${objectApiName}`);
    }

    const existing = (
      await client.query<DynamicRecordDto>(
        `SELECT id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                version, approval_locked, approval_status, created_at, updated_at
         FROM sv_data.dynamic_record
         WHERE tenant_id = $1 AND object_id = $2 AND id = $3
         FOR UPDATE`,
        [tenantId, runtime.object.id, recordId]
      )
    ).rows[0];
    if (!existing) throw new NotFoundException('Dynamic record not found');
    this.assertRecordScope(ctx, existing);
    if (existing.approval_locked) {
      throw new ConflictException('Record is locked while an approval request is pending');
    }

    for (const field of runtime.allFields) {
      if (!field.unique_enforced) continue;
      const val = (existing.data_json ?? {})[field.api_name];
      if (val === undefined || val === null || val === '') continue;
      const res = validateAndNormalizeFieldValue(field, val);
      if (res.valid && res.normalizedUniqueKey) {
        try {
          await client.query(
            `INSERT INTO sv_data.dynamic_record_unique_index (
               tenant_id, object_id, field_api_name, normalized_value, record_id
             ) VALUES ($1,$2,$3,$4,$5)`,
            [tenantId, runtime.object.id, field.api_name, res.normalizedUniqueKey, existing.id]
          );
        } catch (err: unknown) {
          if ((err as { code?: string })?.code === '23505') {
            throw new ConflictException(
              `Cannot restore: duplicate unique value on ${field.api_name}`
            );
          }
          throw err;
        }
      }
    }

    const updated = (
      await client.query<DynamicRecordDto>(
        `UPDATE sv_data.dynamic_record SET archived = false, updated_by = $4, version = version + 1, updated_at = now()
         WHERE tenant_id = $1 AND object_id = $2 AND id = $3
         RETURNING id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                   owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                   version, approval_locked, approval_status, created_at, updated_at`,
        [tenantId, runtime.object.id, existing.id, ctx.userId]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_data.dynamic_record_history (tenant_id, object_id, record_id, action, actor_user_id, changes_json)
       VALUES ($1,$2,$3,'RESTORED',$4,$5::jsonb)`,
      [
        tenantId,
        runtime.object.id,
        existing.id,
        ctx.userId,
        JSON.stringify({ archived: { before: true, after: false } })
      ]
    );

    return {
      ...updated,
      data_json: stripForbiddenFields(updated.data_json, runtime.readableFieldMap)
    };
  }
}
