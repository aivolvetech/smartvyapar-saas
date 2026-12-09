import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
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
import {
  evaluateRuleExpressionAst,
  validateAndNormalizeFieldValue
} from '@sv/authorization';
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
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext, type VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';

const apiNameRegex = /^[a-z][a-z0-9_]{1,48}$/;

const listViewFilterSchema = z
  .object({
    field: z.string().min(1).max(64),
    operator: z.enum(['EQUALS', 'NOT_EQUALS', 'CONTAINS', 'GT', 'LT', 'GTE', 'LTE']),
    value: z.union([z.string().max(500), z.number().finite(), z.boolean()])
  })
  .strict();

const createViewSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    visibility: z.enum(['PERSONAL', 'SHARED']),
    isDefault: z.boolean().optional(),
    columns: z.array(z.string().min(1).max(64)).min(1).max(25),
    filters: z.array(listViewFilterSchema).max(15).optional(),
    filterLogic: z.enum(['AND', 'OR']).optional(),
    sortField: z.string().min(1).max(64).optional(),
    sortDir: z.enum(['ASC', 'DESC']).optional()
  })
  .strict();

const updateViewSchema = createViewSchema.partial().strict();

const createRecordSchema = z
  .object({
    name: z.string().trim().min(1).max(240).optional(),
    recordTypeId: z.uuid().nullable().optional(),
    organizationId: z.uuid().nullable().optional(),
    branchId: z.uuid().nullable().optional(),
    warehouseId: z.uuid().nullable().optional(),
    data: z.record(z.string(), z.unknown()).default({})
  })
  .strict();

const updateRecordSchema = z
  .object({
    version: z.number().int().min(1),
    name: z.string().trim().min(1).max(240).optional(),
    recordTypeId: z.uuid().nullable().optional(),
    organizationId: z.uuid().nullable().optional(),
    branchId: z.uuid().nullable().optional(),
    warehouseId: z.uuid().nullable().optional(),
    data: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const STANDARD_SYSTEM_FIELDS = new Set(['name', 'record_number', 'created_at', 'updated_at']);

interface ResolvedObjectRuntime {
  object: CustomObjectDto;
  permissions: {
    canRead: boolean;
    canCreate: boolean;
    canUpdate: boolean;
    canDelete: boolean;
  };
  profileId: string | null;
  allFields: Array<CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }>;
  readableFieldMap: Map<string, CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }>;
  allFieldMap: Map<string, CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }>;
  recordTypes: RecordTypeDto[];
  layouts: PageLayoutDto[];
  listViews: ListViewDto[];
  validationRules: ValidationRuleDto[];
}

function formatAutoNumber(format: string, seq: number): string {
  const match = /\{0+\}/.exec(format);
  if (!match) {
    return `${format}-${String(seq).padStart(4, '0')}`;
  }
  const width = match[0].length - 2;
  return format.replace(match[0], String(seq).padStart(width, '0'));
}

function stripForbiddenFields(
  dataJson: Record<string, unknown>,
  readableFieldMap: ReadonlyMap<string, CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }>
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(dataJson ?? {})) {
    if (readableFieldMap.has(key)) {
      safe[key] = value;
    }
  }
  return safe;
}

@ApiTags('M07 Dynamic Records & Views')
@ApiBearerAuth()
@Controller('v1/tenants/:id/objects/:objectApiName')
export class DynamicRecordsController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService
  ) {}

  private async resolveRuntime(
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
    const readableFieldMap = new Map(allFields.filter((f) => f.effectiveRead).map((f) => [f.api_name, f]));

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
                related_sections_json, profile_assignments_json, published_version, created_at, updated_at
         FROM sv_data.page_layout_definition
         WHERE tenant_id = $1 AND object_id = $2 AND status = 'PUBLISHED'
         ORDER BY is_default DESC, created_at`,
        [tenantId, obj.id]
      )
    ).rows;

    // Strip FLS-hidden fields out of published layout sections; layouts NEVER override FLS.
    const layouts = rawLayouts.map((layout) => ({
      ...layout,
      sections_json: (layout.sections_json ?? []).map((sec) => ({
        ...sec,
        fields: (sec.fields ?? []).filter((f) => readableFieldMap.has(f.fieldApiName))
      }))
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

  private assertFieldQueryable(runtime: ResolvedObjectRuntime, fieldName: string): void {
    if (STANDARD_SYSTEM_FIELDS.has(fieldName)) {
      return;
    }
    const existing = runtime.allFieldMap.get(fieldName);
    if (!existing) {
      throw new BadRequestException(`Unknown field: ${fieldName}`);
    }
    if (!existing.effectiveRead) {
      throw new ForbiddenException(`Field-level security denies read/filter access to ${fieldName}`);
    }
  }

  private assertRecordScope(
    ctx: VerifiedTenantContext,
    record: { branch_id: string | null; warehouse_id: string | null }
  ): void {
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') {
      return;
    }
    if (record.branch_id && ctx.allowedBranches.length > 0 && !ctx.allowedBranches.includes(record.branch_id)) {
      throw new ForbiddenException('Record belongs to an unassigned branch scope');
    }
    if (
      record.warehouse_id &&
      ctx.allowedWarehouses.length > 0 &&
      !ctx.allowedWarehouses.includes(record.warehouse_id)
    ) {
      throw new ForbiddenException('Record belongs to an unassigned warehouse scope');
    }
  }

  private async validateScopeRefs(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    refs: {
      organizationId?: string | null;
      branchId?: string | null;
      warehouseId?: string | null;
    }
  ): Promise<void> {
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    if (refs.organizationId) {
      const exists = (
        await client.query(`SELECT 1 FROM sv_data.organization WHERE tenant_id = $1 AND id = $2`, [
          tenantId,
          refs.organizationId
        ])
      ).rowCount;
      if (!exists) throw new BadRequestException('Invalid organizationId for tenant');
      if (!isAdmin && ctx.allowedOrganizations.length > 0 && !ctx.allowedOrganizations.includes(refs.organizationId)) {
        throw new ForbiddenException('User is not authorized for the target organization');
      }
    }
    if (refs.branchId) {
      const exists = (
        await client.query(`SELECT 1 FROM sv_data.branch WHERE tenant_id = $1 AND id = $2`, [tenantId, refs.branchId])
      ).rowCount;
      if (!exists) throw new BadRequestException('Invalid branchId for tenant');
      if (!isAdmin && ctx.allowedBranches.length > 0 && !ctx.allowedBranches.includes(refs.branchId)) {
        throw new ForbiddenException('User is not authorized for the target branch');
      }
    }
    if (refs.warehouseId) {
      const exists = (
        await client.query(`SELECT 1 FROM sv_data.warehouse WHERE tenant_id = $1 AND id = $2`, [
          tenantId,
          refs.warehouseId
        ])
      ).rowCount;
      if (!exists) throw new BadRequestException('Invalid warehouseId for tenant');
      if (!isAdmin && ctx.allowedWarehouses.length > 0 && !ctx.allowedWarehouses.includes(refs.warehouseId)) {
        throw new ForbiddenException('User is not authorized for the target warehouse');
      }
    }
  }

  private async validateRecordPayloadAndNormalize(
    client: PoolClient,
    tenantId: string,
    runtime: ResolvedObjectRuntime,
    suppliedData: Record<string, unknown>,
    existingData: Record<string, unknown>,
    recordType: RecordTypeDto | null,
    isCreate: boolean,
    generatedAutoNumbers: Map<string, string>
  ): Promise<{
    normalizedData: Record<string, unknown>;
    uniqueKeys: Array<{ fieldApiName: string; normalizedValue: string }>;
  }> {
    for (const [key] of Object.entries(suppliedData)) {
      const field = runtime.allFieldMap.get(key);
      if (!field) {
        throw new BadRequestException(`Unknown field in payload: ${key}`);
      }
      if (!field.effectiveEdit) {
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
      const skipEditValidation = !isCreate && !Object.prototype.hasOwnProperty.call(suppliedData, field.api_name);

      // Required field enforcement when field is editable or during creation.
      if (field.required && field.effectiveRead && !skipEditValidation) {
        const isBlank =
          rawVal === undefined ||
          rawVal === null ||
          (typeof rawVal === 'string' && rawVal.trim().length === 0) ||
          (Array.isArray(rawVal) && rawVal.length === 0);
        if (isBlank && (field.effectiveEdit || isCreate)) {
          throw new BadRequestException(`Required field missing: ${field.label} (${field.api_name})`);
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
            throw new BadRequestException(`Lookup field ${field.api_name} has no target object configured`);
          }
          const targetExists = (
            await client.query(
              `SELECT 1 FROM sv_data.dynamic_record
               WHERE tenant_id = $1 AND object_id = $2 AND id = $3 AND archived = false`,
              [tenantId, field.lookup_object_id, result.normalizedValue]
            )
          ).rowCount;
          if (!targetExists) {
            throw new BadRequestException(
              `Referenced lookup record not found or belongs to another tenant/object for field ${field.api_name}`
            );
          }
        }

        if (field.unique_enforced && result.normalizedUniqueKey) {
          uniqueKeys.push({ fieldApiName: field.api_name, normalizedValue: result.normalizedUniqueKey });
        }
      } else if (field.unique_enforced) {
        const recheck = validateAndNormalizeFieldValue(field, normalizedData[field.api_name], picklistOverride);
        if (recheck.valid && recheck.normalizedUniqueKey) {
          uniqueKeys.push({ fieldApiName: field.api_name, normalizedValue: recheck.normalizedUniqueKey });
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
          filter.operator === 'GT' ? '>' : filter.operator === 'LT' ? '<' : filter.operator === 'GTE' ? '>=' : '<=';
        if (isNumeric) {
          const num = Number(filter.value);
          if (!Number.isFinite(num)) {
            throw new BadRequestException(`Numeric filter value required for field ${filter.field}`);
          }
          params.push(num);
          return `NULLIF(${expr}, '')::numeric ${sqlOp} $${params.length}`;
        }
        params.push(valStr);
        return `${expr} ${sqlOp} $${params.length}`;
      }
    }
  }

  @Get('runtime')
  @ApiOperation({ summary: 'Get runtime object metadata bundle filtered by profile permissions and FLS' })
  async getRuntime(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') objectApiName: string
  ): Promise<DynamicObjectRuntimeBundleDto> {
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
    });
  }

  @Get('views')
  @ApiOperation({ summary: 'List dynamic list views visible to the authenticated user' })
  async listViews(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') objectApiName: string
  ): Promise<ListViewDto[]> {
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
      const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
      if (!runtime.permissions.canRead) {
        throw new ForbiddenException(`Read access denied for object ${objectApiName}`);
      }
      return runtime.listViews;
    });
  }

  @Post('views')
  @ApiOperation({ summary: 'Create a personal or shared dynamic list view' })
  async createView(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') objectApiName: string,
    @Body() body: unknown
  ): Promise<ListViewDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createViewSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
      if (!runtime.permissions.canRead) {
        throw new ForbiddenException(`Read access denied for object ${objectApiName}`);
      }
      if (data.visibility === 'SHARED' && ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
        throw new ForbiddenException('Only tenant administrators may create shared list views');
      }

      for (const col of data.columns) {
        this.assertFieldQueryable(runtime, col);
      }
      for (const f of data.filters ?? []) {
        this.assertFieldQueryable(runtime, f.field);
      }
      const sortField = data.sortField ?? 'created_at';
      this.assertFieldQueryable(runtime, sortField);

      if (data.isDefault) {
        await client.query(
          `UPDATE sv_data.list_view_definition SET is_default = false
           WHERE tenant_id = $1 AND object_id = $2
             AND (visibility = $3 AND ($3 = 'SHARED' OR owner_user_id = $4))`,
          [tenantId, runtime.object.id, data.visibility, identity.id]
        );
      }

      const row = (
        await client.query<ListViewDto>(
          `INSERT INTO sv_data.list_view_definition (
             tenant_id, object_id, name, visibility, owner_user_id, is_default,
             columns_json, filters_json, filter_logic, sort_field, sort_dir
           ) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb,$9,$10,$11)
           RETURNING id, tenant_id, object_id, name, visibility, owner_user_id, is_default,
                     columns_json, filters_json, filter_logic, sort_field, sort_dir, created_at, updated_at`,
          [
            tenantId,
            runtime.object.id,
            data.name,
            data.visibility,
            identity.id,
            data.isDefault ?? false,
            JSON.stringify(data.columns),
            JSON.stringify(data.filters ?? []),
            data.filterLogic ?? 'AND',
            sortField,
            data.sortDir ?? 'DESC'
          ]
        )
      ).rows[0]!;
      return row;
    });
  }

  @Patch('views/:viewId')
  @ApiOperation({ summary: 'Update a personal or shared dynamic list view' })
  async updateView(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') objectApiName: string,
    @Param('viewId') rawViewId: string,
    @Body() body: unknown
  ): Promise<ListViewDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const viewId = validateInput(uuidSchema, rawViewId);
    const data = validateInput(updateViewSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
      const existing = (
        await client.query<ListViewDto>(
          `SELECT id, tenant_id, object_id, name, visibility, owner_user_id, is_default,
                  columns_json, filters_json, filter_logic, sort_field, sort_dir, created_at, updated_at
           FROM sv_data.list_view_definition WHERE tenant_id = $1 AND object_id = $2 AND id = $3`,
          [tenantId, runtime.object.id, viewId]
        )
      ).rows[0];
      if (!existing) throw new NotFoundException('List view not found');

      const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
      if (existing.visibility === 'SHARED' && !isAdmin) {
        throw new ForbiddenException('Only administrators can modify shared list views');
      }
      if (existing.visibility === 'PERSONAL' && existing.owner_user_id !== identity.id) {
        throw new ForbiddenException('Cannot modify another user personal view');
      }
      if (data.visibility === 'SHARED' && !isAdmin) {
        throw new ForbiddenException('Only administrators can share list views');
      }

      if (data.columns) {
        for (const col of data.columns) this.assertFieldQueryable(runtime, col);
      }
      if (data.filters) {
        for (const f of data.filters) this.assertFieldQueryable(runtime, f.field);
      }
      if (data.sortField) {
        this.assertFieldQueryable(runtime, data.sortField);
      }

      const nextVis = data.visibility ?? existing.visibility;
      if (data.isDefault) {
        await client.query(
          `UPDATE sv_data.list_view_definition SET is_default = false
           WHERE tenant_id = $1 AND object_id = $2 AND id <> $3
             AND (visibility = $4 AND ($4 = 'SHARED' OR owner_user_id = $5))`,
          [tenantId, runtime.object.id, viewId, nextVis, existing.owner_user_id]
        );
      }

      return (
        await client.query<ListViewDto>(
          `UPDATE sv_data.list_view_definition SET
             name = COALESCE($4, name),
             visibility = COALESCE($5, visibility),
             is_default = COALESCE($6, is_default),
             columns_json = COALESCE($7::jsonb, columns_json),
             filters_json = COALESCE($8::jsonb, filters_json),
             filter_logic = COALESCE($9, filter_logic),
             sort_field = COALESCE($10, sort_field),
             sort_dir = COALESCE($11, sort_dir),
             updated_at = now()
           WHERE tenant_id = $1 AND object_id = $2 AND id = $3
           RETURNING id, tenant_id, object_id, name, visibility, owner_user_id, is_default,
                     columns_json, filters_json, filter_logic, sort_field, sort_dir, created_at, updated_at`,
          [
            tenantId,
            runtime.object.id,
            viewId,
            data.name ?? null,
            data.visibility ?? null,
            data.isDefault ?? null,
            data.columns ? JSON.stringify(data.columns) : null,
            data.filters ? JSON.stringify(data.filters) : null,
            data.filterLogic ?? null,
            data.sortField ?? null,
            data.sortDir ?? null
          ]
        )
      ).rows[0]!;
    });
  }

  @Delete('views/:viewId')
  @ApiOperation({ summary: 'Delete a personal or shared dynamic list view' })
  async deleteView(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') objectApiName: string,
    @Param('viewId') rawViewId: string
  ): Promise<{ deleted: true }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const viewId = validateInput(uuidSchema, rawViewId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
      const existing = (
        await client.query<{ visibility: string; owner_user_id: string }>(
          `SELECT visibility, owner_user_id FROM sv_data.list_view_definition
           WHERE tenant_id = $1 AND object_id = $2 AND id = $3`,
          [tenantId, runtime.object.id, viewId]
        )
      ).rows[0];
      if (!existing) throw new NotFoundException('List view not found');
      const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
      if (existing.visibility === 'SHARED' && !isAdmin) {
        throw new ForbiddenException('Only administrators can delete shared list views');
      }
      if (existing.visibility === 'PERSONAL' && existing.owner_user_id !== identity.id) {
        throw new ForbiddenException('Cannot delete another user personal view');
      }
      await client.query(`DELETE FROM sv_data.list_view_definition WHERE tenant_id = $1 AND id = $2`, [
        tenantId,
        viewId
      ]);
      return { deleted: true };
    });
  }

  @Get('records')
  @ApiOperation({ summary: 'Query dynamic records with list-view filters, search, sorting, pagination, and FLS' })
  async listRecords(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') objectApiName: string,
    @Query('viewId') rawViewId?: string,
    @Query('search') search?: string,
    @Query('filterField') filterField?: string,
    @Query('filterOp') filterOp?: string,
    @Query('filterValue') filterValue?: string,
    @Query('sortField') rawSortField?: string,
    @Query('sortDir') rawSortDir?: string,
    @Query('archived') rawArchived?: string,
    @Query('limit') rawLimit?: string,
    @Query('offset') rawOffset?: string
  ): Promise<{ items: DynamicRecordDto[]; total: number; limit: number; offset: number }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const viewId = rawViewId ? validateInput(uuidSchema, rawViewId) : undefined;
    const limit = Math.min(Math.max(Number(rawLimit ?? 25) || 25, 1), 100);
    const offset = Math.max(Number(rawOffset ?? 0) || 0, 0);
    const archived = rawArchived === 'true';

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
      if (!runtime.permissions.canRead) {
        throw new ForbiddenException(`Read permission denied on ${objectApiName}`);
      }

      const params: unknown[] = [tenantId, runtime.object.id, archived];
      const whereClauses: string[] = ['r.tenant_id = $1', 'r.object_id = $2', 'r.archived = $3'];

      // Scope restrictions for non-admins
      if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
        if (ctx.allowedBranches.length > 0) {
          params.push(ctx.allowedBranches);
          whereClauses.push(`(r.branch_id IS NULL OR r.branch_id = ANY($${params.length}::uuid[]))`);
        }
        if (ctx.allowedWarehouses.length > 0) {
          params.push(ctx.allowedWarehouses);
          whereClauses.push(`(r.warehouse_id IS NULL OR r.warehouse_id = ANY($${params.length}::uuid[]))`);
        }
      }

      let effectiveSortField = rawSortField ?? 'created_at';
      let effectiveSortDir = rawSortDir === 'ASC' ? 'ASC' : 'DESC';

      if (viewId) {
        const view = runtime.listViews.find((v) => v.id === viewId);
        if (!view) {
          throw new NotFoundException('List view not found or inaccessible');
        }
        if (!rawSortField) effectiveSortField = view.sort_field || 'created_at';
        if (!rawSortDir) effectiveSortDir = view.sort_dir === 'ASC' ? 'ASC' : 'DESC';

        const viewFilters = Array.isArray(view.filters_json) ? view.filters_json : [];
        if (viewFilters.length > 0) {
          const joiner = view.filter_logic === 'OR' ? ' OR ' : ' AND ';
          const parts = viewFilters.map((vf) => this.buildSqlFilterCondition(vf, params, runtime));
          whereClauses.push(`(${parts.join(joiner)})`);
        }
      }

      if (filterField) {
        const validOp = validateInput(
          z.enum(['EQUALS', 'NOT_EQUALS', 'CONTAINS', 'GT', 'LT', 'GTE', 'LTE']),
          filterOp ?? 'EQUALS'
        );
        const cond = this.buildSqlFilterCondition(
          { field: filterField, operator: validOp, value: filterValue ?? '' },
          params,
          runtime
        );
        whereClauses.push(cond);
      }

      if (search && search.trim().length > 0) {
        params.push(`%${search.trim()}%`);
        const sIdx = params.length;
        // Restrict JSON search ONLY to readable fields so hidden fields cannot be probed via global search!
        const readableTextOrParts = ['r.name ILIKE $' + sIdx, `COALESCE(r.record_number, '') ILIKE $${sIdx}`];
        for (const f of runtime.readableFieldMap.values()) {
          params.push(f.api_name);
          readableTextOrParts.push(`COALESCE(r.data_json ->> $${params.length}, '') ILIKE $${sIdx}`);
        }
        whereClauses.push(`(${readableTextOrParts.join(' OR ')})`);
      }

      this.assertFieldQueryable(runtime, effectiveSortField);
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
        params.push(sortDef.api_name);
        const pIdx = params.length;
        orderByExpr = ['INTEGER', 'DECIMAL', 'CURRENCY', 'PERCENTAGE'].includes(sortDef.field_type)
          ? `NULLIF(r.data_json ->> $${pIdx}, '')::numeric`
          : `r.data_json ->> $${pIdx}`;
      }

      const whereSql = whereClauses.join(' AND ');
      const total = Number(
        (
          await client.query<{ total: string }>(
            `SELECT count(*)::text AS total FROM sv_data.dynamic_record r WHERE ${whereSql}`,
            params
          )
        ).rows[0]?.total ?? 0
      );

      params.push(limit, offset);
      const rows = (
        await client.query<DynamicRecordDto>(
          `SELECT r.id, r.tenant_id, r.object_id, r.record_type_id, r.organization_id, r.branch_id,
                  r.warehouse_id, r.owner_user_id, r.created_by, r.updated_by, r.record_number,
                  r.name, r.data_json, r.archived, r.version, r.created_at, r.updated_at
           FROM sv_data.dynamic_record r
           WHERE ${whereSql}
           ORDER BY ${orderByExpr} ${effectiveSortDir} NULLS LAST, r.id DESC
           LIMIT $${params.length - 1} OFFSET $${params.length}`,
          params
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
    });
  }

  @Get('records/:recordId')
  @ApiOperation({ summary: 'Get single dynamic record and change history with FLS enforcement' })
  async getRecord(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') objectApiName: string,
    @Param('recordId') rawRecordId: string
  ): Promise<{ record: DynamicRecordDto; history: DynamicRecordHistoryDto[] }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const recordId = validateInput(uuidSchema, rawRecordId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
      if (!runtime.permissions.canRead) {
        throw new ForbiddenException(`Read permission denied on ${objectApiName}`);
      }

      const row = (
        await client.query<DynamicRecordDto>(
          `SELECT id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                  owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                  version, created_at, updated_at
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

      // Strip FLS-hidden field entries from history diffs too.
      const safeHistory = historyRows.map((h) => {
        const cleanChanges: Record<string, { before?: unknown; after?: unknown }> = {};
        for (const [k, v] of Object.entries(h.changes_json ?? {})) {
          if (STANDARD_SYSTEM_FIELDS.has(k) || runtime.readableFieldMap.has(k) || k === 'record_type_id') {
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
    });
  }

  @Post('records')
  @ApiOperation({ summary: 'Create a dynamic record with server-side validation rules, FLS, uniqueness, and history' })
  async createRecord(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') objectApiName: string,
    @Body() body: unknown
  ): Promise<DynamicRecordDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createRecordSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
      if (!runtime.permissions.canCreate) {
        throw new ForbiddenException(`Create permission denied on ${objectApiName}`);
      }

      await this.validateScopeRefs(client, tenantId, ctx, {
        organizationId: data.organizationId ?? null,
        branchId: data.branchId ?? null,
        warehouseId: data.warehouseId ?? null
      });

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
        const allowed = runtime.recordTypes.some((rt) => rt.id === rawRt.id);
        if (!allowed) {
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
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$7,$8,$9,$10::jsonb)
           RETURNING id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                     owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                     version, created_at, updated_at`,
          [
            tenantId,
            runtime.object.id,
            chosenRt?.id ?? null,
            data.organizationId ?? null,
            data.branchId ?? null,
            data.warehouseId ?? null,
            identity.id,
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
            throw new ConflictException(`Duplicate value violates unique constraint on field ${uk.fieldApiName}`);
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
        [tenantId, runtime.object.id, inserted.id, identity.id, JSON.stringify(changes)]
      );

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1,$2,'DYNAMIC_RECORD_CREATED',$3,$4,$5::jsonb)`,
        [tenantId, identity.id, `dynamic:${objectApiName}`, inserted.id, JSON.stringify({ record_number: recordNumber })]
      );

      return {
        ...inserted,
        data_json: stripForbiddenFields(inserted.data_json, runtime.readableFieldMap)
      };
    });
  }

  @Patch('records/:recordId')
  @ApiOperation({ summary: 'Update a dynamic record with optimistic concurrency, FLS, validation rules, and history' })
  async updateRecord(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') objectApiName: string,
    @Param('recordId') rawRecordId: string,
    @Body() body: unknown
  ): Promise<DynamicRecordDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const recordId = validateInput(uuidSchema, rawRecordId);
    const data = validateInput(updateRecordSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
      if (!runtime.permissions.canUpdate) {
        throw new ForbiddenException(`Update permission denied on ${objectApiName}`);
      }

      const existing = (
        await client.query<DynamicRecordDto>(
          `SELECT id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                  owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                  version, created_at, updated_at
           FROM sv_data.dynamic_record
           WHERE tenant_id = $1 AND object_id = $2 AND id = $3
           FOR UPDATE`,
          [tenantId, runtime.object.id, recordId]
        )
      ).rows[0];
      if (!existing) throw new NotFoundException('Dynamic record not found');
      this.assertRecordScope(ctx, existing);
      if (existing.archived) {
        throw new BadRequestException('Archived records cannot be modified; restore the record first');
      }
      if (data.version !== existing.version) {
        throw new ConflictException(
          `Optimistic concurrency conflict: expected version ${existing.version}, received ${data.version}`
        );
      }

      await this.validateScopeRefs(client, tenantId, ctx, {
        organizationId: data.organizationId === undefined ? existing.organization_id : data.organizationId,
        branchId: data.branchId === undefined ? existing.branch_id : data.branchId,
        warehouseId: data.warehouseId === undefined ? existing.warehouse_id : data.warehouseId
      });

      let chosenRt: RecordTypeDto | null = null;
      const targetRtId = data.recordTypeId === undefined ? existing.record_type_id : data.recordTypeId;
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
        if (data.recordTypeId !== undefined && !runtime.recordTypes.some((rt) => rt.id === rawRt.id)) {
          throw new ForbiddenException('Record type is not permitted for your profile');
        }
        chosenRt = rawRt;
      }

      const nextName = data.name?.trim() ?? existing.name;
      const { normalizedData, uniqueKeys } = await this.validateRecordPayloadAndNormalize(
        client,
        tenantId,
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
            throw new ConflictException(`Duplicate value violates unique constraint on field ${uk.fieldApiName}`);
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
             updated_by = $8,
             name = $9,
             data_json = $10::jsonb,
             version = version + 1,
             updated_at = now()
           WHERE tenant_id = $1 AND object_id = $2 AND id = $3
           RETURNING id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                     owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                     version, created_at, updated_at`,
          [
            tenantId,
            runtime.object.id,
            existing.id,
            targetRtId,
            data.organizationId === undefined ? existing.organization_id : data.organizationId,
            data.branchId === undefined ? existing.branch_id : data.branchId,
            data.warehouseId === undefined ? existing.warehouse_id : data.warehouseId,
            identity.id,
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
          [tenantId, runtime.object.id, existing.id, identity.id, JSON.stringify(changes)]
        );
      }

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1,$2,'DYNAMIC_RECORD_UPDATED',$3,$4,$5::jsonb)`,
        [tenantId, identity.id, `dynamic:${objectApiName}`, existing.id, JSON.stringify({ version: updated.version })]
      );

      return {
        ...updated,
        data_json: stripForbiddenFields(updated.data_json, runtime.readableFieldMap)
      };
    });
  }

  @Post('records/:recordId/archive')
  @ApiOperation({ summary: 'Archive a dynamic record and release unique index constraints' })
  async archiveRecord(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') objectApiName: string,
    @Param('recordId') rawRecordId: string
  ): Promise<DynamicRecordDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const recordId = validateInput(uuidSchema, rawRecordId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
      if (!runtime.permissions.canDelete && !runtime.permissions.canUpdate) {
        throw new ForbiddenException(`Archive permission denied on ${objectApiName}`);
      }

      const existing = (
        await client.query<DynamicRecordDto>(
          `SELECT id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                  owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                  version, created_at, updated_at
           FROM sv_data.dynamic_record
           WHERE tenant_id = $1 AND object_id = $2 AND id = $3
           FOR UPDATE`,
          [tenantId, runtime.object.id, recordId]
        )
      ).rows[0];
      if (!existing) throw new NotFoundException('Dynamic record not found');
      this.assertRecordScope(ctx, existing);

      await client.query(`DELETE FROM sv_data.dynamic_record_unique_index WHERE tenant_id = $1 AND record_id = $2`, [
        tenantId,
        existing.id
      ]);

      const updated = (
        await client.query<DynamicRecordDto>(
          `UPDATE sv_data.dynamic_record SET archived = true, updated_by = $4, version = version + 1, updated_at = now()
           WHERE tenant_id = $1 AND object_id = $2 AND id = $3
           RETURNING id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                     owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                     version, created_at, updated_at`,
          [tenantId, runtime.object.id, existing.id, identity.id]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_data.dynamic_record_history (tenant_id, object_id, record_id, action, actor_user_id, changes_json)
         VALUES ($1,$2,$3,'ARCHIVED',$4,$5::jsonb)`,
        [tenantId, runtime.object.id, existing.id, identity.id, JSON.stringify({ archived: { before: false, after: true } })]
      );

      return {
        ...updated,
        data_json: stripForbiddenFields(updated.data_json, runtime.readableFieldMap)
      };
    });
  }

  @Post('records/:recordId/restore')
  @ApiOperation({ summary: 'Restore an archived dynamic record and re-enforce unique constraints' })
  async restoreRecord(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') objectApiName: string,
    @Param('recordId') rawRecordId: string
  ): Promise<DynamicRecordDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const recordId = validateInput(uuidSchema, rawRecordId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const runtime = await this.resolveRuntime(client, tenantId, objectApiName, ctx);
      if (!runtime.permissions.canUpdate && !runtime.permissions.canCreate) {
        throw new ForbiddenException(`Restore permission denied on ${objectApiName}`);
      }

      const existing = (
        await client.query<DynamicRecordDto>(
          `SELECT id, tenant_id, object_id, record_type_id, organization_id, branch_id, warehouse_id,
                  owner_user_id, created_by, updated_by, record_number, name, data_json, archived,
                  version, created_at, updated_at
           FROM sv_data.dynamic_record
           WHERE tenant_id = $1 AND object_id = $2 AND id = $3
           FOR UPDATE`,
          [tenantId, runtime.object.id, recordId]
        )
      ).rows[0];
      if (!existing) throw new NotFoundException('Dynamic record not found');
      this.assertRecordScope(ctx, existing);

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
              throw new ConflictException(`Cannot restore: duplicate unique value on ${field.api_name}`);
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
                     version, created_at, updated_at`,
          [tenantId, runtime.object.id, existing.id, identity.id]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_data.dynamic_record_history (tenant_id, object_id, record_id, action, actor_user_id, changes_json)
         VALUES ($1,$2,$3,'RESTORED',$4,$5::jsonb)`,
        [tenantId, runtime.object.id, existing.id, identity.id, JSON.stringify({ archived: { before: true, after: false } })]
      );

      return {
        ...updated,
        data_json: stripForbiddenFields(updated.data_json, runtime.readableFieldMap)
      };
    });
  }
}
