import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { evaluateRuleExpressionAst, validateAndNormalizeFieldValue } from '@sv/authorization';
import type {
  CustomFieldDto,
  CustomObjectDto,
  DynamicObjectRuntimeBundleDto,
  ListViewDto,
  PageLayoutDto,
  RecordTypeDto,
  StandardMasterObjectApiName,
  ValidationRuleDto
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import { AutomationEngineService } from '../automation/automation-engine.service.js';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { DynamicRecordsService } from '../customization/dynamic-records.service.js';

interface StandardObjectSeedSpec {
  apiName: StandardMasterObjectApiName;
  singularLabel: string;
  pluralLabel: string;
  description: string;
  recordNameLabel: string;
}

const STANDARD_OBJECT_SPECS: StandardObjectSeedSpec[] = [
  {
    apiName: 'sales_order',
    singularLabel: 'Sales Order',
    pluralLabel: 'Sales Orders',
    description: 'Relational sales document; use sales domain operations.',
    recordNameLabel: 'Document Number'
  },
  {
    apiName: 'sales_quotation',
    singularLabel: 'Sales Quotation',
    pluralLabel: 'Sales Quotations',
    description: 'Relational sales document; use sales domain operations.',
    recordNameLabel: 'Document Number'
  },
  {
    apiName: 'sales_delivery',
    singularLabel: 'Delivery',
    pluralLabel: 'Deliverys',
    description: 'Relational sales document; use sales domain operations.',
    recordNameLabel: 'Document Number'
  },
  {
    apiName: 'sales_invoice',
    singularLabel: 'Sales Invoice',
    pluralLabel: 'Sales Invoices',
    description: 'Relational sales document; use sales domain operations.',
    recordNameLabel: 'Document Number'
  },
  {
    apiName: 'sales_return',
    singularLabel: 'Sales Return',
    pluralLabel: 'Sales Returns',
    description: 'Relational sales document; use sales domain operations.',
    recordNameLabel: 'Document Number'
  },
  {
    apiName: 'sales_credit_note',
    singularLabel: 'Credit Note',
    pluralLabel: 'Credit Notes',
    description: 'Relational sales document; use sales domain operations.',
    recordNameLabel: 'Document Number'
  },

  {
    apiName: 'product',
    singularLabel: 'Product',
    pluralLabel: 'Products',
    description:
      'Standard Master Data Product catalog item (relational sv_data.product + M07 extensions).',
    recordNameLabel: 'Product Name'
  },
  {
    apiName: 'customer',
    singularLabel: 'Customer',
    pluralLabel: 'Customers',
    description:
      'Standard Customer account & shipping addresses (relational sv_data.customer + M07 extensions).',
    recordNameLabel: 'Customer Name'
  },
  {
    apiName: 'supplier',
    singularLabel: 'Supplier',
    pluralLabel: 'Suppliers',
    description:
      'Standard Supplier master with masked banking FLS (relational sv_data.supplier + M07 extensions).',
    recordNameLabel: 'Supplier Name'
  },
  {
    apiName: 'product_category',
    singularLabel: 'Product Category',
    pluralLabel: 'Product Categories',
    description: 'Hierarchical product category taxonomy.',
    recordNameLabel: 'Category Name'
  },
  {
    apiName: 'brand',
    singularLabel: 'Brand',
    pluralLabel: 'Brands',
    description: 'Brand & manufacturer master.',
    recordNameLabel: 'Brand Name'
  },
  {
    apiName: 'tax_rate',
    singularLabel: 'Tax Rate',
    pluralLabel: 'Tax Rates',
    description: 'GST & non-GST tax configuration master.',
    recordNameLabel: 'Tax Name'
  },
  {
    apiName: 'price_book',
    singularLabel: 'Price Book',
    pluralLabel: 'Price Books',
    description: 'Multi-tier price book header & pricing policy.',
    recordNameLabel: 'Price Book Name'
  },
  {
    apiName: 'warehouse_location',
    singularLabel: 'Warehouse Location',
    pluralLabel: 'Warehouse Locations',
    description: 'Warehouse zone, rack, bin, and quarantine/damaged/expired storage locations.',
    recordNameLabel: 'Location Name'
  },
  {
    apiName: 'inventory_transaction',
    singularLabel: 'Inventory Transaction',
    pluralLabel: 'Inventory Transactions',
    description: 'Authoritative stock receipt, issue, opening stock, and adjustment documents.',
    recordNameLabel: 'Transaction Number'
  },
  {
    apiName: 'stock_transfer',
    singularLabel: 'Stock Transfer',
    pluralLabel: 'Stock Transfers',
    description: 'Intra-organization warehouse-to-warehouse stock transfer orders.',
    recordNameLabel: 'Transfer Number'
  },
  {
    apiName: 'physical_stock_count',
    singularLabel: 'Physical Stock Count',
    pluralLabel: 'Physical Stock Counts',
    description: 'Cycle counting and physical stock reconciliation sheets.',
    recordNameLabel: 'Count Number'
  },
  {
    apiName: 'purchase_order',
    singularLabel: 'Purchase Order',
    pluralLabel: 'Purchase Orders',
    description: 'Relational purchase document managed by the purchase domain.',
    recordNameLabel: 'Document Number'
  },
  {
    apiName: 'goods_receipt',
    singularLabel: 'Goods Receipt',
    pluralLabel: 'Goods Receipts',
    description: 'Relational purchase document managed by the purchase domain.',
    recordNameLabel: 'Document Number'
  },
  {
    apiName: 'purchase_invoice',
    singularLabel: 'Purchase Invoice',
    pluralLabel: 'Purchase Invoices',
    description: 'Relational purchase document managed by the purchase domain.',
    recordNameLabel: 'Document Number'
  },
  {
    apiName: 'purchase_return',
    singularLabel: 'Purchase Return',
    pluralLabel: 'Purchase Returns',
    description: 'Relational purchase document managed by the purchase domain.',
    recordNameLabel: 'Document Number'
  },
  {
    apiName: 'supplier_debit_note',
    singularLabel: 'Supplier Debit Note',
    pluralLabel: 'Supplier Debit Notes',
    description: 'Relational purchase document managed by the purchase domain.',
    recordNameLabel: 'Document Number'
  }
];

export interface ResolvedStandardObjectMeta {
  object: CustomObjectDto | null;
  profileId: string | null;
  flsMap: Map<string, { can_read: boolean; can_edit: boolean }>;
  customFields: Array<CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }>;
  customFieldMap: Map<string, CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }>;
  readableCustomFieldMap: Map<
    string,
    CustomFieldDto & { effectiveRead: boolean; effectiveEdit: boolean }
  >;
  recordTypes: RecordTypeDto[];
  layouts: PageLayoutDto[];
  listViews: ListViewDto[];
  validationRules: ValidationRuleDto[];
  objectOverride: {
    canRead: boolean;
    canCreate: boolean;
    canUpdate: boolean;
    canDelete: boolean;
  } | null;
}

@Injectable()
export class StandardObjectAdapterService {
  constructor(
    @Inject(DynamicRecordsService) private readonly recordsService: DynamicRecordsService,
    @Inject(AutomationEngineService) private readonly automationEngine: AutomationEngineService
  ) {}

  async ensureStandardObjectsSeeded(
    client: PoolClient,
    tenantId: string,
    actorUserId: string
  ): Promise<CustomObjectDto[]> {
    const out: CustomObjectDto[] = [];
    for (const spec of STANDARD_OBJECT_SPECS) {
      const existing = (
        await client.query<CustomObjectDto>(
          `SELECT id, tenant_id, api_name, singular_label, plural_label, description, help_text,
                  is_standard, record_name_label, record_name_type, auto_number_format,
                  auto_number_next::text, status, active, published_version, created_at, updated_at
           FROM sv_data.custom_object_definition
           WHERE tenant_id = $1 AND api_name = $2`,
          [tenantId, spec.apiName]
        )
      ).rows[0];
      if (existing) {
        out.push(existing);
        continue;
      }

      const created = (
        await client.query<CustomObjectDto>(
          `INSERT INTO sv_data.custom_object_definition (
             tenant_id, api_name, singular_label, plural_label, description,
             is_standard, record_name_label, record_name_type, status, active,
             published_version, created_by, updated_by
           ) VALUES ($1,$2,$3,$4,$5,true,$6,'TEXT','PUBLISHED',true,1,$7,$7)
           ON CONFLICT (tenant_id, api_name) DO UPDATE SET updated_at = now()
           RETURNING id, tenant_id, api_name, singular_label, plural_label, description, help_text,
                     is_standard, record_name_label, record_name_type, auto_number_format,
                     auto_number_next::text, status, active, published_version, created_at, updated_at`,
          [
            tenantId,
            spec.apiName,
            spec.singularLabel,
            spec.pluralLabel,
            spec.description,
            spec.recordNameLabel,
            actorUserId
          ]
        )
      ).rows[0]!;
      out.push(created);
    }
    return out;
  }

  async resolveStandardMetadata(
    client: PoolClient,
    tenantId: string,
    objectApiName: StandardMasterObjectApiName,
    ctx: VerifiedTenantContext
  ): Promise<ResolvedStandardObjectMeta> {
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    const profileId =
      (
        await client.query<{ profile_id: string | null }>(
          `SELECT profile_id FROM sv_data.user_access_assignment WHERE tenant_id = $1 AND user_id = $2`,
          [tenantId, ctx.userId]
        )
      ).rows[0]?.profile_id ?? null;

    const flsMap = new Map<string, { can_read: boolean; can_edit: boolean }>();
    if (profileId) {
      const flsRows = (
        await client.query<{ field_name: string; can_read: boolean; can_edit: boolean }>(
          `SELECT field_name, can_read, can_edit
           FROM sv_data.field_permission
           WHERE tenant_id = $1 AND profile_id = $2 AND object_name = $3`,
          [tenantId, profileId, objectApiName]
        )
      ).rows;
      for (const row of flsRows) {
        flsMap.set(row.field_name, { can_read: row.can_read, can_edit: row.can_edit });
      }
    }

    const obj =
      (
        await client.query<CustomObjectDto>(
          `SELECT id, tenant_id, api_name, singular_label, plural_label, description, help_text,
                  is_standard, record_name_label, record_name_type, auto_number_format,
                  auto_number_next::text, status, active, published_version, created_at, updated_at
           FROM sv_data.custom_object_definition
           WHERE tenant_id = $1 AND api_name = $2 AND status = 'PUBLISHED' AND active = true`,
          [tenantId, objectApiName]
        )
      ).rows[0] ?? null;

    if (!obj) {
      return {
        object: null,
        profileId,
        flsMap,
        customFields: [],
        customFieldMap: new Map(),
        readableCustomFieldMap: new Map(),
        recordTypes: [],
        layouts: [],
        listViews: [],
        validationRules: [],
        objectOverride: null
      };
    }

    let objectOverride: ResolvedStandardObjectMeta['objectOverride'] = null;
    if (!isAdmin && profileId) {
      const op = (
        await client.query<{
          can_read: boolean;
          can_create: boolean;
          can_update: boolean;
          can_delete: boolean;
        }>(
          `SELECT can_read, can_create, can_update, can_delete
           FROM sv_data.custom_object_permission
           WHERE tenant_id = $1 AND object_id = $2 AND profile_id = $3`,
          [tenantId, obj.id, profileId]
        )
      ).rows[0];
      if (op) {
        objectOverride = {
          canRead: op.can_read,
          canCreate: op.can_create && !ctx.isReadOnly,
          canUpdate: op.can_update && !ctx.isReadOnly,
          canDelete: op.can_delete && !ctx.isReadOnly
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

    const customFields = rawFields.map((field) => {
      const fls = isAdmin ? undefined : flsMap.get(field.api_name);
      const effectiveRead = fls ? fls.can_read : true;
      const baseEdit = !field.read_only && field.field_type !== 'AUTO_NUMBER' && !ctx.isReadOnly;
      const effectiveEdit = effectiveRead && baseEdit && (fls ? fls.can_edit : true);
      return { ...field, effectiveRead, effectiveEdit };
    });

    const customFieldMap = new Map(customFields.map((f) => [f.api_name, f]));
    const readableCustomFieldMap = new Map(
      customFields.filter((f) => f.effectiveRead).map((f) => [f.api_name, f])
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

    const layouts = (
      await client.query<PageLayoutDto>(
        `SELECT id, tenant_id, object_id, name, layout_type, status, is_default, sections_json,
                related_sections_json, profile_assignments_json, highlights_fields_json, quick_actions_json,
                published_version, created_at, updated_at
         FROM sv_data.page_layout_definition
         WHERE tenant_id = $1 AND object_id = $2 AND status = 'PUBLISHED'
         ORDER BY is_default DESC, created_at`,
        [tenantId, obj.id]
      )
    ).rows.map((l) => ({
      ...l,
      sections_json: (l.sections_json ?? []).map((sec) => ({
        ...sec,
        fields: (sec.fields ?? []).filter((f) => {
          if (customFieldMap.has(f.fieldApiName)) return readableCustomFieldMap.has(f.fieldApiName);
          return this.isCoreFieldReadable(ctx, flsMap, f.fieldApiName);
        })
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
      profileId,
      flsMap,
      customFields,
      customFieldMap,
      readableCustomFieldMap,
      recordTypes,
      layouts,
      listViews,
      validationRules,
      objectOverride
    };
  }

  async getStandardRuntimeBundle(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    objectApiName: StandardMasterObjectApiName,
    basePermissions: {
      canRead: boolean;
      canCreate: boolean;
      canUpdate: boolean;
      canDelete: boolean;
    }
  ): Promise<DynamicObjectRuntimeBundleDto> {
    await this.ensureStandardObjectsSeeded(client, tenantId, ctx.userId);
    const meta = await this.resolveStandardMetadata(client, tenantId, objectApiName, ctx);
    if (!meta.object) {
      throw new BadRequestException(`Standard object ${objectApiName} is not registered`);
    }
    const effectivePermissions = {
      canRead:
        basePermissions.canRead && (meta.objectOverride ? meta.objectOverride.canRead : true),
      canCreate:
        basePermissions.canCreate && (meta.objectOverride ? meta.objectOverride.canCreate : true),
      canUpdate:
        basePermissions.canUpdate && (meta.objectOverride ? meta.objectOverride.canUpdate : true),
      canDelete:
        basePermissions.canDelete && (meta.objectOverride ? meta.objectOverride.canDelete : true)
    };
    return {
      object: meta.object,
      permissions: effectivePermissions,
      fields: meta.customFields.filter((f) => f.effectiveRead),
      recordTypes: meta.recordTypes,
      layouts: meta.layouts,
      listViews: meta.listViews,
      validationRules: meta.validationRules
    };
  }

  assertStandardObjectAction(
    meta: ResolvedStandardObjectMeta,
    action: 'read' | 'create' | 'update' | 'delete',
    objectLabel: string
  ): void {
    if (!meta.objectOverride) return;
    const allowed =
      action === 'read'
        ? meta.objectOverride.canRead
        : action === 'create'
          ? meta.objectOverride.canCreate
          : action === 'update'
            ? meta.objectOverride.canUpdate
            : meta.objectOverride.canDelete;
    if (!allowed) {
      throw new ForbiddenException(`Object permission denies ${action} access on ${objectLabel}`);
    }
  }

  isCoreFieldReadable(
    ctx: VerifiedTenantContext,
    flsMap: ReadonlyMap<string, { can_read: boolean; can_edit: boolean }>,
    fieldName: string
  ): boolean {
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') return true;
    const perm = flsMap.get(fieldName);
    return perm ? perm.can_read : true;
  }

  assertCoreFieldEditsPermitted(
    ctx: VerifiedTenantContext,
    meta: ResolvedStandardObjectMeta,
    suppliedCoreFieldNames: readonly string[]
  ): void {
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') return;
    for (const fName of suppliedCoreFieldNames) {
      const perm = meta.flsMap.get(fName);
      if (perm && (!perm.can_read || !perm.can_edit)) {
        throw new ForbiddenException(`Field-level security denies modifying field ${fName}`);
      }
    }
  }

  assertCoreFieldReadPermitted(
    ctx: VerifiedTenantContext,
    meta: ResolvedStandardObjectMeta,
    fieldName: string
  ): void {
    if (!this.isCoreFieldReadable(ctx, meta.flsMap, fieldName)) {
      throw new ForbiddenException(
        `Field-level security denies reading or filtering by field ${fieldName}`
      );
    }
  }

  async resolveScopeAndAssert(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    refs: { organizationId?: string | null; branchId?: string | null }
  ): Promise<{ organizationId: string | null; branchId: string | null }> {
    const res = await this.recordsService.validateAndResolveScopeRefs(client, tenantId, ctx, {
      organizationId: refs.organizationId ?? null,
      branchId: refs.branchId ?? null,
      warehouseId: null
    });
    return { organizationId: res.organizationId, branchId: res.branchId };
  }

  assertRecordScope(
    ctx: VerifiedTenantContext,
    record: { organization_id: string | null; branch_id: string | null }
  ): void {
    this.recordsService.assertRecordScope(ctx, {
      organization_id: record.organization_id,
      branch_id: record.branch_id,
      warehouse_id: null
    });
  }

  /** Organization-wide catalog items are readable across assigned branches, not writable by branch-only users. */
  assertProductReadScope(ctx: VerifiedTenantContext, record: { organization_id: string | null; branch_id: string | null }): void {
    if (record.branch_id === null && record.organization_id && ctx.allowedOrganizations.includes(record.organization_id)) {
      this.assertRecordScope({ ...ctx, allowedBranches: [], allowedWarehouses: [] }, record);
      return;
    }
    this.assertRecordScope(ctx, record);
  }

  buildScopeSqlPredicates(ctx: VerifiedTenantContext, params: unknown[], alias = 'r'): string[] {
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') {
      return [];
    }
    const clauses: string[] = [];
    if (ctx.allowedOrganizations.length > 0) {
      params.push(ctx.allowedOrganizations);
      clauses.push(`${alias}.organization_id = ANY($${params.length}::uuid[])`);
    }
    if (ctx.allowedBranches.length > 0) {
      params.push(ctx.allowedBranches);
      clauses.push(`${alias}.branch_id = ANY($${params.length}::uuid[])`);
    }
    return clauses;
  }

  async validateCustomFieldsRecordTypeAndRules(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    meta: ResolvedStandardObjectMeta,
    params: {
      isCreate: boolean;
      recordTypeId?: string | null;
      existingRecordTypeId?: string | null;
      suppliedCustomData?: Record<string, unknown>;
      existingCustomData?: Record<string, unknown>;
      mergedCoreValues: Record<string, unknown>;
    }
  ): Promise<{
    resolvedRecordTypeId: string | null;
    normalizedCustomData: Record<string, unknown>;
  }> {
    let resolvedRecordTypeId: string | null = params.existingRecordTypeId ?? null;
    let chosenRt: RecordTypeDto | null = null;

    if (params.recordTypeId !== undefined) {
      if (params.recordTypeId === null) {
        resolvedRecordTypeId = null;
      } else if (meta.object) {
        const rawRt = (
          await client.query<RecordTypeDto>(
            `SELECT id, tenant_id, object_id, developer_name, label, description, active, is_default,
                    layout_id, picklist_restrictions_json, allowed_profile_ids, created_at, updated_at
             FROM sv_data.record_type_definition WHERE tenant_id = $1 AND object_id = $2 AND id = $3`,
            [tenantId, meta.object.id, params.recordTypeId]
          )
        ).rows[0];
        if (!rawRt || !rawRt.active) {
          throw new BadRequestException('Selected record type is invalid or inactive');
        }
        if (!meta.recordTypes.some((rt) => rt.id === rawRt.id)) {
          throw new ForbiddenException('Record type is not permitted for your profile');
        }
        resolvedRecordTypeId = rawRt.id;
        chosenRt = rawRt;
      }
    } else if (params.isCreate) {
      chosenRt = meta.recordTypes.find((rt) => rt.is_default) ?? null;
      resolvedRecordTypeId = chosenRt?.id ?? null;
    } else if (resolvedRecordTypeId) {
      chosenRt = meta.recordTypes.find((rt) => rt.id === resolvedRecordTypeId) ?? null;
    }

    const supplied = params.suppliedCustomData ?? {};
    const existing = params.existingCustomData ?? {};
    for (const [key] of Object.entries(supplied)) {
      const f = meta.customFieldMap.get(key);
      if (!f) {
        throw new BadRequestException(`Unknown custom field in payload: ${key}`);
      }
      if (!f.effectiveEdit) {
        throw new ForbiddenException(`Field ${key} is read-only or denied by field-level security`);
      }
    }

    const mergedCustom: Record<string, unknown> = { ...existing };
    for (const field of meta.customFields) {
      if (Object.prototype.hasOwnProperty.call(supplied, field.api_name)) {
        mergedCustom[field.api_name] = supplied[field.api_name];
      } else if (
        params.isCreate &&
        mergedCustom[field.api_name] === undefined &&
        field.default_value_json !== null &&
        field.default_value_json !== undefined
      ) {
        mergedCustom[field.api_name] = field.default_value_json;
      }
    }

    const normalizedCustomData: Record<string, unknown> = { ...existing };
    for (const field of meta.customFields) {
      const rawVal = mergedCustom[field.api_name];
      const skipEditValidation =
        !params.isCreate && !Object.prototype.hasOwnProperty.call(supplied, field.api_name);

      if (field.required && field.effectiveRead && !skipEditValidation) {
        const isBlank =
          rawVal === undefined ||
          rawVal === null ||
          (typeof rawVal === 'string' && rawVal.trim().length === 0) ||
          (Array.isArray(rawVal) && rawVal.length === 0);
        if (isBlank && (field.effectiveEdit || params.isCreate)) {
          throw new BadRequestException(
            `Required custom field missing: ${field.label} (${field.api_name})`
          );
        }
      }

      if (rawVal === undefined || rawVal === null || rawVal === '') {
        if (Object.prototype.hasOwnProperty.call(supplied, field.api_name)) {
          normalizedCustomData[field.api_name] = null;
        }
        continue;
      }

      const picklistOverride =
        chosenRt?.picklist_restrictions_json &&
        Array.isArray(chosenRt.picklist_restrictions_json[field.api_name])
          ? chosenRt.picklist_restrictions_json[field.api_name]
          : undefined;

      if (!skipEditValidation || params.isCreate) {
        const valRes = validateAndNormalizeFieldValue(field, rawVal, picklistOverride);
        if (!valRes.valid) {
          throw new BadRequestException(valRes.error ?? `Invalid value for ${field.api_name}`);
        }
        if (field.field_type === 'LOOKUP' && typeof valRes.normalizedValue === 'string') {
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
              [tenantId, field.lookup_object_id, valRes.normalizedValue]
            )
          ).rows[0];
          if (!targetRec) {
            throw new BadRequestException(
              `Referenced lookup record not found for field ${field.api_name}`
            );
          }
          this.recordsService.assertRecordScope(ctx, targetRec);
        }
        normalizedCustomData[field.api_name] = valRes.normalizedValue;
      }
    }

    const ruleContext = { ...params.mergedCoreValues, ...normalizedCustomData };
    for (const rule of meta.validationRules) {
      if (evaluateRuleExpressionAst(rule.expression_json, ruleContext, null)) {
        throw new BadRequestException(rule.error_message);
      }
    }

    return { resolvedRecordTypeId, normalizedCustomData };
  }

  sanitizeCustomData(
    ctx: VerifiedTenantContext,
    meta: ResolvedStandardObjectMeta,
    customData: Record<string, unknown> | null | undefined
  ): Record<string, unknown> {
    if (!customData) return {};
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') return customData;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(customData)) {
      if (meta.readableCustomFieldMap.has(k)) {
        out[k] = v;
      }
    }
    return out;
  }

  async emitTrigger(
    client: PoolClient,
    tenantId: string,
    meta: ResolvedStandardObjectMeta,
    params: {
      eventType: 'RECORD_CREATED' | 'RECORD_UPDATED' | 'RECORD_ARCHIVED';
      recordId: string;
      version: number;
      actorUserId: string;
      ownerUserId: string;
      beforeData: Record<string, unknown> | null;
      afterData: Record<string, unknown>;
      changedFields: string[];
    }
  ): Promise<void> {
    if (!meta.object) return;
    await this.automationEngine.emitStandardRecordCommitted(client, {
      tenantId,
      eventType: params.eventType,
      objectId: meta.object.id,
      objectApiName: meta.object.api_name,
      recordId: params.recordId,
      version: params.version,
      actorUserId: params.actorUserId,
      ownerUserId: params.ownerUserId,
      beforeData: params.beforeData,
      afterData: params.afterData,
      changedFields: params.changedFields
    });
  }
}
