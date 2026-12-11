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
  Put,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { validateAndNormalizeFieldValue, validateRuleExpressionAst } from '@sv/authorization';
import type {
  CustomFieldDto,
  CustomObjectDto,
  CustomObjectPermissionDto,
  CustomObjectVersionDto,
  CustomTabDto,
  PageLayoutDto,
  PageLayoutVersionDto,
  RecordTypeDto,
  ValidationRuleDto
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { assertAndConsumeQuota } from '../common/quota.helper.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';

const apiNameRegex = /^[a-z][a-z0-9_]{1,48}$/;
const devNameRegex = /^[A-Z0-9_]{2,64}$/;
const RESERVED_OBJECT_NAMES = new Set([
  'tenant',
  'user',
  'membership',
  'license',
  'subscription',
  'audit',
  'role',
  'profile',
  'permission_set',
  'organization',
  'branch',
  'warehouse',
  'product',
  'customer',
  'supplier',
  'product_category',
  'brand',
  'tax_rate',
  'price_book',
  'warehouse_location',
  'inventory_transaction',
  'stock_transfer',
  'physical_stock_count',
  'sales_order',
  'sales_quotation',
  'sales_delivery',
  'sales_invoice',
  'sales_return',
  'sales_credit_note',
  'purchase_order',
  'goods_receipt',
  'purchase_invoice',
  'purchase_return',
  'supplier_debit_note'
]);

const FIELD_TYPES = [
  'TEXT',
  'LONG_TEXT',
  'INTEGER',
  'DECIMAL',
  'CURRENCY',
  'PERCENTAGE',
  'CHECKBOX',
  'DATE',
  'DATETIME',
  'EMAIL',
  'PHONE',
  'URL',
  'PICKLIST',
  'MULTI_PICKLIST',
  'LOOKUP',
  'AUTO_NUMBER'
] as const;

const ICON_KEYS = [
  'layers',
  'briefcase',
  'clipboard',
  'box',
  'file',
  'wrench',
  'users',
  'shield',
  'tag',
  'truck'
] as const;

const createObjectSchema = z
  .object({
    apiName: z.string().regex(apiNameRegex),
    singularLabel: z.string().trim().min(1).max(120),
    pluralLabel: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    helpText: z.string().trim().max(500).optional(),
    recordNameLabel: z.string().trim().min(1).max(80).optional(),
    recordNameType: z.enum(['TEXT', 'AUTO_NUMBER']).optional(),
    autoNumberFormat: z.string().trim().min(2).max(40).optional()
  })
  .strict();

const updateObjectSchema = z
  .object({
    apiName: z.string().regex(apiNameRegex).optional(),
    singularLabel: z.string().trim().min(1).max(120).optional(),
    pluralLabel: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).optional(),
    helpText: z.string().trim().max(500).optional(),
    recordNameLabel: z.string().trim().min(1).max(80).optional(),
    recordNameType: z.enum(['TEXT', 'AUTO_NUMBER']).optional(),
    autoNumberFormat: z.string().trim().min(2).max(40).optional(),
    active: z.boolean().optional()
  })
  .strict();

const objectPermissionsSchema = z
  .object({
    permissions: z
      .array(
        z.object({
          profileId: z.uuid(),
          canRead: z.boolean(),
          canCreate: z.boolean(),
          canUpdate: z.boolean(),
          canDelete: z.boolean()
        })
      )
      .max(100)
  })
  .strict();

const createFieldSchema = z
  .object({
    apiName: z.string().regex(apiNameRegex),
    label: z.string().trim().min(1).max(120),
    fieldType: z.enum(FIELD_TYPES),
    required: z.boolean().optional(),
    uniqueEnforced: z.boolean().optional(),
    readOnly: z.boolean().optional(),
    maxLength: z.number().int().min(1).max(32000).nullable().optional(),
    precision: z.number().int().min(1).max(18).nullable().optional(),
    scale: z.number().int().min(0).max(6).nullable().optional(),
    defaultValue: z.unknown().optional(),
    picklistValues: z.array(z.string().trim().min(1).max(100)).max(200).optional(),
    lookupObjectId: z.uuid().nullable().optional(),
    autoNumberFormat: z.string().trim().min(2).max(40).nullable().optional(),
    helpText: z.string().trim().max(500).optional(),
    sortOrder: z.number().int().min(0).max(10000).optional()
  })
  .strict();

const updateFieldSchema = z
  .object({
    apiName: z.string().regex(apiNameRegex).optional(),
    label: z.string().trim().min(1).max(120).optional(),
    required: z.boolean().optional(),
    uniqueEnforced: z.boolean().optional(),
    readOnly: z.boolean().optional(),
    maxLength: z.number().int().min(1).max(32000).nullable().optional(),
    precision: z.number().int().min(1).max(18).nullable().optional(),
    scale: z.number().int().min(0).max(6).nullable().optional(),
    defaultValue: z.unknown().optional(),
    picklistValues: z.array(z.string().trim().min(1).max(100)).max(200).optional(),
    helpText: z.string().trim().max(500).optional(),
    sortOrder: z.number().int().min(0).max(10000).optional()
  })
  .strict();

const layoutSectionSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    title: z.string().trim().min(1).max(120),
    columns: z.union([z.literal(1), z.literal(2)]),
    fields: z
      .array(
        z.object({
          fieldApiName: z.string().regex(apiNameRegex),
          requiredUi: z.boolean().optional(),
          readOnlyUi: z.boolean().optional()
        })
      )
      .max(100)
  })
  .strict();

const layoutSchema = z
  .object({
    name: z.string().trim().min(1).max(120),
    layoutType: z.enum(['ALL', 'CREATE', 'EDIT', 'DETAIL']).optional(),
    isDefault: z.boolean().optional(),
    sections: z.array(layoutSectionSchema).max(30),
    relatedSections: z
      .array(
        z.object({
          title: z.string().trim().min(1).max(120),
          lookupObjectId: z.uuid().optional(),
          objectApiName: z.string().regex(apiNameRegex)
        })
      )
      .max(15)
      .optional(),
    profileAssignments: z.record(z.uuid(), z.boolean()).optional(),
    highlightsFields: z
      .array(z.string().regex(/^[a-z][a-z0-9_]{1,48}$/))
      .max(8)
      .optional(),
    quickActions: z
      .array(z.enum(['EDIT', 'CLONE', 'SUBMIT_APPROVAL', 'RUN_WORKFLOW', 'ARCHIVE']))
      .max(6)
      .optional()
  })
  .strict();

const updateLayoutSchema = layoutSchema.partial().strict();

const createRecordTypeSchema = z
  .object({
    developerName: z.string().regex(devNameRegex),
    label: z.string().trim().min(1).max(120),
    description: z.string().trim().max(300).optional(),
    active: z.boolean().optional(),
    isDefault: z.boolean().optional(),
    layoutId: z.uuid().nullable().optional(),
    picklistRestrictions: z.record(z.string(), z.array(z.string().trim().min(1))).optional(),
    allowedProfileIds: z.array(z.uuid()).max(100).optional()
  })
  .strict();

const updateRecordTypeSchema = createRecordTypeSchema
  .omit({ developerName: true })
  .partial()
  .strict();

const createRuleSchema = z
  .object({
    ruleName: z.string().regex(/^[A-Za-z0-9_]{2,64}$/),
    active: z.boolean().optional(),
    description: z.string().trim().max(400).optional(),
    expressionJson: z.unknown(),
    errorFieldApiName: z.string().regex(apiNameRegex).nullable().optional(),
    errorMessage: z.string().trim().min(1).max(300)
  })
  .strict();

const updateRuleSchema = createRuleSchema.omit({ ruleName: true }).partial().strict();

const upsertTabSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    iconKey: z.enum(ICON_KEYS),
    sortOrder: z.number().int().min(0).max(10000).optional(),
    allowedProfileIds: z.array(z.uuid()).max(100).optional(),
    active: z.boolean().optional()
  })
  .strict();

const STANDARD_OBJECTS: ReadonlyArray<{
  apiName: string;
  singularLabel: string;
  pluralLabel: string;
  description: string;
  recordNameLabel: string;
}> = [
  {
    apiName: 'std_customer',
    singularLabel: 'Customer',
    pluralLabel: 'Customers',
    description: 'Standard customer master metadata registry (M07 Object Manager).',
    recordNameLabel: 'Customer Name'
  },
  {
    apiName: 'std_product',
    singularLabel: 'Product',
    pluralLabel: 'Products',
    description: 'Standard product catalog metadata registry (M07 Object Manager).',
    recordNameLabel: 'Product Name'
  },
  {
    apiName: 'std_sales_order',
    singularLabel: 'Sales Order',
    pluralLabel: 'Sales Orders',
    description:
      'Standard sales order metadata registry (scheduled for future transaction engine).',
    recordNameLabel: 'Order Number'
  }
];

@ApiTags('M07 Dynamic Customization & Metadata')
@ApiBearerAuth()
@Controller('v1/tenants/:id/customization')
export class CustomizationController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService
  ) {}

  @Get('objects')
  @ApiOperation({ summary: 'List standard and custom objects for tenant' })
  async listObjects(@Req() req: Request, @Param('id') rawId: string): Promise<CustomObjectDto[]> {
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
        await client.query<CustomObjectDto>(
          `SELECT id, tenant_id, api_name, singular_label, plural_label, description, help_text,
                  is_standard, record_name_label, record_name_type, auto_number_format,
                  auto_number_next::text, status, active, published_version, created_at, updated_at
           FROM sv_data.custom_object_definition
           WHERE tenant_id = $1
           ORDER BY is_standard DESC, singular_label`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Post('objects/sync-standard')
  @ApiOperation({
    summary:
      'Register allowlisted standard RDMS metadata objects (does not consume custom object quota)'
  })
  async syncStandardObjects(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<CustomObjectDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });
      for (const std of STANDARD_OBJECTS) {
        await client.query(
          `INSERT INTO sv_data.custom_object_definition (
             tenant_id, api_name, singular_label, plural_label, description,
             is_standard, record_name_label, status, active, published_version, created_by, updated_by
           ) VALUES ($1, $2, $3, $4, $5, true, $6, 'PUBLISHED', true, 1, $7, $7)
           ON CONFLICT (tenant_id, api_name) DO NOTHING`,
          [
            tenantId,
            std.apiName,
            std.singularLabel,
            std.pluralLabel,
            std.description,
            std.recordNameLabel,
            identity.id
          ]
        );
      }
      return (
        await client.query<CustomObjectDto>(
          `SELECT id, tenant_id, api_name, singular_label, plural_label, description, help_text,
                  is_standard, record_name_label, record_name_type, auto_number_format,
                  auto_number_next::text, status, active, published_version, created_at, updated_at
           FROM sv_data.custom_object_definition
           WHERE tenant_id = $1
           ORDER BY is_standard DESC, singular_label`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Post('objects')
  @ApiOperation({
    summary: 'Create a custom business object (enforces atomic custom_objects quota & admin MFA)'
  })
  async createObject(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<CustomObjectDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createObjectSchema, body);
    if (RESERVED_OBJECT_NAMES.has(data.apiName)) {
      throw new BadRequestException(`API name '${data.apiName}' is reserved by the platform`);
    }

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const dup = await client.query(
        `SELECT 1 FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND api_name = $2`,
        [tenantId, data.apiName]
      );
      if (dup.rowCount) {
        throw new ConflictException(
          `Object API name '${data.apiName}' already exists in this tenant`
        );
      }

      await assertAndConsumeQuota(client, tenantId, 'custom_objects', 1);

      const created = (
        await client.query<CustomObjectDto>(
          `INSERT INTO sv_data.custom_object_definition (
             tenant_id, api_name, singular_label, plural_label, description, help_text,
             is_standard, record_name_label, record_name_type, auto_number_format,
             status, active, created_by, updated_by
           ) VALUES ($1, $2, $3, $4, $5, $6, false, $7, $8, $9, 'DRAFT', true, $10, $10)
           RETURNING id, tenant_id, api_name, singular_label, plural_label, description, help_text,
                     is_standard, record_name_label, record_name_type, auto_number_format,
                     auto_number_next::text, status, active, published_version, created_at, updated_at`,
          [
            tenantId,
            data.apiName,
            data.singularLabel,
            data.pluralLabel,
            data.description ?? '',
            data.helpText ?? '',
            data.recordNameLabel ?? 'Name',
            data.recordNameType ?? 'TEXT',
            data.autoNumberFormat ?? 'REC-{0000}',
            identity.id
          ]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'CUSTOM_OBJECT_CREATED', 'custom_object', $3, $4)`,
        [tenantId, identity.id, created.id, JSON.stringify({ apiName: created.api_name })]
      );

      return created;
    });
  }

  @Patch('objects/:objectId')
  @ApiOperation({
    summary: 'Update custom object metadata (blocks apiName mutation after publication)'
  })
  async updateObject(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string,
    @Body() body: unknown
  ): Promise<CustomObjectDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);
    const data = validateInput(updateObjectSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const current = (
        await client.query<{
          api_name: string;
          status: string;
          is_standard: boolean;
          published_version: number;
        }>(
          `SELECT api_name, status, is_standard, published_version
           FROM sv_data.custom_object_definition
           WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, objectId]
        )
      ).rows[0];
      if (!current) {
        throw new NotFoundException('Object definition not found');
      }
      if (current.is_standard && data.apiName && data.apiName !== current.api_name) {
        throw new BadRequestException('Cannot rename standard object API names');
      }
      if (data.apiName && data.apiName !== current.api_name) {
        if (current.status !== 'DRAFT' || current.published_version > 0) {
          throw new BadRequestException('Object API name is immutable after publication');
        }
        if (RESERVED_OBJECT_NAMES.has(data.apiName)) {
          throw new BadRequestException(`API name '${data.apiName}' is reserved`);
        }
      }

      return (
        await client.query<CustomObjectDto>(
          `UPDATE sv_data.custom_object_definition
           SET api_name = COALESCE($3, api_name),
               singular_label = COALESCE($4, singular_label),
               plural_label = COALESCE($5, plural_label),
               description = COALESCE($6, description),
               help_text = COALESCE($7, help_text),
               record_name_label = COALESCE($8, record_name_label),
               record_name_type = COALESCE($9, record_name_type),
               auto_number_format = COALESCE($10, auto_number_format),
               active = COALESCE($11, active),
               updated_by = $12,
               updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, api_name, singular_label, plural_label, description, help_text,
                     is_standard, record_name_label, record_name_type, auto_number_format,
                     auto_number_next::text, status, active, published_version, created_at, updated_at`,
          [
            tenantId,
            objectId,
            data.apiName ?? null,
            data.singularLabel ?? null,
            data.pluralLabel ?? null,
            data.description ?? null,
            data.helpText ?? null,
            data.recordNameLabel ?? null,
            data.recordNameType ?? null,
            data.autoNumberFormat ?? null,
            data.active ?? null,
            identity.id
          ]
        )
      ).rows[0]!;
    });
  }

  @Post('objects/:objectId/publish')
  @ApiOperation({
    summary: 'Publish custom object and its draft fields with immutable version snapshot'
  })
  async publishObject(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string
  ): Promise<CustomObjectDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const obj = (
        await client.query<CustomObjectDto>(
          `SELECT id, tenant_id, api_name, singular_label, plural_label, description, help_text,
                  is_standard, record_name_label, record_name_type, auto_number_format,
                  auto_number_next::text, status, active, published_version, created_at, updated_at
           FROM sv_data.custom_object_definition
           WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, objectId]
        )
      ).rows[0];
      if (!obj) {
        throw new NotFoundException('Object definition not found');
      }
      if (obj.status === 'ARCHIVED') {
        throw new BadRequestException('Archived object cannot be published without restoration');
      }

      await client.query(
        `UPDATE sv_data.custom_field_definition
         SET status = 'PUBLISHED', updated_at = now()
         WHERE tenant_id = $1 AND object_id = $2 AND status = 'DRAFT'`,
        [tenantId, objectId]
      );

      const fields = (
        await client.query(
          `SELECT api_name, label, field_type, required, unique_enforced, read_only, sort_order
           FROM sv_data.custom_field_definition
           WHERE tenant_id = $1 AND object_id = $2 AND status <> 'ARCHIVED'
           ORDER BY sort_order, api_name`,
          [tenantId, objectId]
        )
      ).rows;

      const nextVersion = Number(obj.published_version) + 1;
      const published = (
        await client.query<CustomObjectDto>(
          `UPDATE sv_data.custom_object_definition
           SET status = 'PUBLISHED',
               active = true,
               published_version = $3,
               updated_by = $4,
               updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, api_name, singular_label, plural_label, description, help_text,
                     is_standard, record_name_label, record_name_type, auto_number_format,
                     auto_number_next::text, status, active, published_version, created_at, updated_at`,
          [tenantId, objectId, nextVersion, identity.id]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_data.custom_object_version (tenant_id, object_id, version_number, snapshot_json, published_by)
         VALUES ($1, $2, $3, $4::jsonb, $5)`,
        [
          tenantId,
          objectId,
          nextVersion,
          JSON.stringify({ object: published, fields }),
          identity.id
        ]
      );
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'CUSTOM_OBJECT_PUBLISHED', 'custom_object', $3, $4)`,
        [
          tenantId,
          identity.id,
          objectId,
          JSON.stringify({ apiName: published.api_name, version: nextVersion })
        ]
      );

      return published;
    });
  }

  @Post('objects/:objectId/archive')
  @ApiOperation({ summary: 'Archive custom object and release custom_objects quota atomically' })
  async archiveObject(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string
  ): Promise<CustomObjectDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const current = (
        await client.query<{ status: string; is_standard: boolean; api_name: string }>(
          `SELECT status, is_standard, api_name
           FROM sv_data.custom_object_definition
           WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, objectId]
        )
      ).rows[0];
      if (!current) {
        throw new NotFoundException('Object definition not found');
      }
      if (current.is_standard) {
        throw new BadRequestException('Standard objects cannot be archived');
      }
      if (current.status === 'ARCHIVED') {
        throw new ConflictException('Object is already archived');
      }

      const activeFieldCount = (
        await client.query<{ id: string }>(
          `UPDATE sv_data.custom_field_definition
           SET status = 'ARCHIVED', updated_at = now()
           WHERE tenant_id = $1 AND object_id = $2 AND status <> 'ARCHIVED'
           RETURNING id`,
          [tenantId, objectId]
        )
      ).rows.length;

      const updated = (
        await client.query<CustomObjectDto>(
          `UPDATE sv_data.custom_object_definition
           SET status = 'ARCHIVED', active = false, updated_by = $3, updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, api_name, singular_label, plural_label, description, help_text,
                     is_standard, record_name_label, record_name_type, auto_number_format,
                     auto_number_next::text, status, active, published_version, created_at, updated_at`,
          [tenantId, objectId, identity.id]
        )
      ).rows[0]!;

      await client.query(
        `UPDATE sv_data.custom_tab_definition SET active = false WHERE tenant_id = $1 AND object_id = $2`,
        [tenantId, objectId]
      );

      for (let i = 0; i < activeFieldCount; i++) {
        await assertAndConsumeQuota(client, tenantId, 'custom_fields', -1);
      }
      await assertAndConsumeQuota(client, tenantId, 'custom_objects', -1);

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'CUSTOM_OBJECT_ARCHIVED', 'custom_object', $3, $4)`,
        [tenantId, identity.id, objectId, JSON.stringify({ apiName: current.api_name })]
      );

      return updated;
    });
  }

  @Get('objects/:objectId/versions')
  @ApiOperation({ summary: 'List immutable version history for a custom object' })
  async listObjectVersions(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string
  ): Promise<CustomObjectVersionDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<CustomObjectVersionDto>(
          `SELECT id, object_id, version_number, snapshot_json, published_by, published_at
           FROM sv_data.custom_object_version
           WHERE tenant_id = $1 AND object_id = $2
           ORDER BY version_number DESC`,
          [tenantId, objectId]
        )
      ).rows;
    });
  }

  @Get('objects/:objectId/permissions')
  @ApiOperation({ summary: 'List profile CRUD permissions configured for a custom object' })
  async listObjectPermissions(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string
  ): Promise<CustomObjectPermissionDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<CustomObjectPermissionDto>(
          `SELECT object_id, profile_id, can_read, can_create, can_update, can_delete
           FROM sv_data.custom_object_permission
           WHERE tenant_id = $1 AND object_id = $2`,
          [tenantId, objectId]
        )
      ).rows;
    });
  }

  @Put('objects/:objectId/permissions')
  @ApiOperation({ summary: 'Configure profile-level CRUD permissions for a custom object' })
  async setObjectPermissions(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);
    const data = validateInput(objectPermissionsSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const objExists = await client.query(
        `SELECT 1 FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND id = $2`,
        [tenantId, objectId]
      );
      if (!objExists.rowCount) {
        throw new NotFoundException('Object definition not found');
      }

      for (const item of data.permissions) {
        if ((item.canCreate || item.canUpdate || item.canDelete) && !item.canRead) {
          throw new BadRequestException(
            'Write or delete permission requires read permission on custom object'
          );
        }
        await client.query(
          `INSERT INTO sv_data.custom_object_permission (
             tenant_id, object_id, profile_id, can_read, can_create, can_update, can_delete
           ) VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT (tenant_id, object_id, profile_id)
           DO UPDATE SET can_read = excluded.can_read,
                         can_create = excluded.can_create,
                         can_update = excluded.can_update,
                         can_delete = excluded.can_delete`,
          [
            tenantId,
            objectId,
            item.profileId,
            item.canRead,
            item.canCreate,
            item.canUpdate,
            item.canDelete
          ]
        );
      }

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'CUSTOM_OBJECT_PERMISSIONS_UPDATED', 'custom_object', $3, $4)`,
        [
          tenantId,
          identity.id,
          objectId,
          JSON.stringify({ updatedProfiles: data.permissions.length })
        ]
      );
      return { ok: true };
    });
  }

  // ---------------- Custom Fields ----------------

  @Get('objects/:objectId/fields')
  @ApiOperation({ summary: 'List custom fields configured on an object' })
  async listFields(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string
  ): Promise<CustomFieldDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<CustomFieldDto>(
          `SELECT id, tenant_id, object_id, api_name, label, field_type, required,
                  unique_enforced, read_only, max_length, precision, scale, default_value_json,
                  picklist_values, lookup_object_id, auto_number_format, help_text, sort_order,
                  status, created_at, updated_at
           FROM sv_data.custom_field_definition
           WHERE tenant_id = $1 AND object_id = $2
           ORDER BY sort_order, label`,
          [tenantId, objectId]
        )
      ).rows;
    });
  }

  @Post('objects/:objectId/fields')
  @ApiOperation({
    summary: 'Create a custom field (enforces atomic custom_fields quota & type rules)'
  })
  async createField(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string,
    @Body() body: unknown
  ): Promise<CustomFieldDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);
    const data = validateInput(createFieldSchema, body);

    if (
      (data.fieldType === 'PICKLIST' || data.fieldType === 'MULTI_PICKLIST') &&
      (!data.picklistValues || data.picklistValues.length === 0)
    ) {
      throw new BadRequestException('Picklist fields require at least one option value');
    }
    if (
      data.precision !== null &&
      data.precision !== undefined &&
      data.scale !== null &&
      data.scale !== undefined &&
      data.scale > data.precision
    ) {
      throw new BadRequestException('Scale cannot exceed precision');
    }
    if (data.fieldType === 'LOOKUP' && !data.lookupObjectId) {
      throw new BadRequestException('Lookup field requires lookupObjectId');
    }

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const obj = (
        await client.query<{ status: string }>(
          `SELECT status FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, objectId]
        )
      ).rows[0];
      if (!obj || obj.status === 'ARCHIVED') {
        throw new NotFoundException('Active object definition not found');
      }

      if (data.lookupObjectId) {
        const targetObj = await client.query(
          `SELECT 1 FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND id = $2 AND status <> 'ARCHIVED'`,
          [tenantId, data.lookupObjectId]
        );
        if (!targetObj.rowCount) {
          throw new BadRequestException('Target lookup object does not exist in this tenant');
        }
      }

      const dup = await client.query(
        `SELECT 1 FROM sv_data.custom_field_definition WHERE tenant_id = $1 AND object_id = $2 AND api_name = $3`,
        [tenantId, objectId, data.apiName]
      );
      if (dup.rowCount) {
        throw new ConflictException(
          `Field API name '${data.apiName}' already exists on this object`
        );
      }

      if (data.defaultValue !== undefined && data.defaultValue !== null) {
        const checkDefault = validateAndNormalizeFieldValue(
          {
            api_name: data.apiName,
            label: data.label,
            field_type: data.fieldType,
            max_length: data.maxLength ?? null,
            precision: data.precision ?? null,
            scale: data.scale ?? null,
            picklist_values: data.picklistValues ?? []
          },
          data.defaultValue
        );
        if (!checkDefault.valid) {
          throw new BadRequestException(`Invalid defaultValue: ${checkDefault.error}`);
        }
      }

      await assertAndConsumeQuota(client, tenantId, 'custom_fields', 1);

      return (
        await client.query<CustomFieldDto>(
          `INSERT INTO sv_data.custom_field_definition (
             tenant_id, object_id, api_name, label, field_type, required, unique_enforced, read_only,
             max_length, precision, scale, default_value_json, picklist_values, lookup_object_id,
             auto_number_format, help_text, sort_order, status
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12::jsonb,$13,$14,$15,$16,$17,'PUBLISHED')
           RETURNING id, tenant_id, object_id, api_name, label, field_type, required,
                     unique_enforced, read_only, max_length, precision, scale, default_value_json,
                     picklist_values, lookup_object_id, auto_number_format, help_text, sort_order,
                     status, created_at, updated_at`,
          [
            tenantId,
            objectId,
            data.apiName,
            data.label,
            data.fieldType,
            data.required ?? false,
            data.uniqueEnforced ?? false,
            data.readOnly ?? false,
            data.maxLength ?? null,
            data.precision ?? null,
            data.scale ?? null,
            data.defaultValue === undefined ? null : JSON.stringify(data.defaultValue),
            data.picklistValues ?? [],
            data.lookupObjectId ?? null,
            data.autoNumberFormat ?? null,
            data.helpText ?? '',
            data.sortOrder ?? 0
          ]
        )
      ).rows[0]!;
    });
  }

  @Patch('fields/:fieldId')
  @ApiOperation({
    summary: 'Update custom field metadata (blocks apiName mutation after publication)'
  })
  async updateField(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('fieldId') rawFieldId: string,
    @Body() body: unknown
  ): Promise<CustomFieldDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const fieldId = validateInput(uuidSchema, rawFieldId);
    const data = validateInput(updateFieldSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const current = (
        await client.query<{ api_name: string; status: string }>(
          `SELECT api_name, status FROM sv_data.custom_field_definition WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, fieldId]
        )
      ).rows[0];
      if (!current) {
        throw new NotFoundException('Field definition not found');
      }
      if (data.apiName && data.apiName !== current.api_name && current.status !== 'DRAFT') {
        throw new BadRequestException('Field API name is immutable after publication');
      }

      return (
        await client.query<CustomFieldDto>(
          `UPDATE sv_data.custom_field_definition
           SET api_name = COALESCE($3, api_name),
               label = COALESCE($4, label),
               required = COALESCE($5, required),
               unique_enforced = COALESCE($6, unique_enforced),
               read_only = COALESCE($7, read_only),
               max_length = COALESCE($8, max_length),
               precision = COALESCE($9, precision),
               scale = COALESCE($10, scale),
               default_value_json = COALESCE($11::jsonb, default_value_json),
               picklist_values = COALESCE($12, picklist_values),
               help_text = COALESCE($13, help_text),
               sort_order = COALESCE($14, sort_order),
               updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, object_id, api_name, label, field_type, required,
                     unique_enforced, read_only, max_length, precision, scale, default_value_json,
                     picklist_values, lookup_object_id, auto_number_format, help_text, sort_order,
                     status, created_at, updated_at`,
          [
            tenantId,
            fieldId,
            data.apiName ?? null,
            data.label ?? null,
            data.required ?? null,
            data.uniqueEnforced ?? null,
            data.readOnly ?? null,
            data.maxLength === undefined ? null : data.maxLength,
            data.precision === undefined ? null : data.precision,
            data.scale === undefined ? null : data.scale,
            data.defaultValue === undefined ? null : JSON.stringify(data.defaultValue),
            data.picklistValues ?? null,
            data.helpText ?? null,
            data.sortOrder ?? null
          ]
        )
      ).rows[0]!;
    });
  }

  @Post('fields/:fieldId/archive')
  @ApiOperation({ summary: 'Archive custom field and release custom_fields quota atomically' })
  async archiveField(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('fieldId') rawFieldId: string
  ): Promise<CustomFieldDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const fieldId = validateInput(uuidSchema, rawFieldId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const current = (
        await client.query<{ status: string }>(
          `SELECT status FROM sv_data.custom_field_definition WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, fieldId]
        )
      ).rows[0];
      if (!current) {
        throw new NotFoundException('Field definition not found');
      }
      if (current.status === 'ARCHIVED') {
        throw new ConflictException('Field is already archived');
      }

      const updated = (
        await client.query<CustomFieldDto>(
          `UPDATE sv_data.custom_field_definition
           SET status = 'ARCHIVED', updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, object_id, api_name, label, field_type, required,
                     unique_enforced, read_only, max_length, precision, scale, default_value_json,
                     picklist_values, lookup_object_id, auto_number_format, help_text, sort_order,
                     status, created_at, updated_at`,
          [tenantId, fieldId]
        )
      ).rows[0]!;

      await assertAndConsumeQuota(client, tenantId, 'custom_fields', -1);
      return updated;
    });
  }

  // ---------------- Page Layouts ----------------

  @Get('objects/:objectId/layouts')
  @ApiOperation({ summary: 'List page layouts for an object' })
  async listLayouts(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string
  ): Promise<PageLayoutDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<PageLayoutDto>(
          `SELECT id, tenant_id, object_id, name, layout_type, status, is_default,
                  sections_json, related_sections_json, profile_assignments_json,
                  highlights_fields_json, quick_actions_json,
                  published_version, created_at, updated_at
           FROM sv_data.page_layout_definition
           WHERE tenant_id = $1 AND object_id = $2
           ORDER BY is_default DESC, name`,
          [tenantId, objectId]
        )
      ).rows;
    });
  }

  @Post('objects/:objectId/layouts')
  @ApiOperation({ summary: 'Create a page layout draft for an object' })
  async createLayout(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string,
    @Body() body: unknown
  ): Promise<PageLayoutDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);
    const data = validateInput(layoutSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const knownFields = new Set(
        (
          await client.query<{ api_name: string }>(
            `SELECT api_name FROM sv_data.custom_field_definition WHERE tenant_id = $1 AND object_id = $2 AND status <> 'ARCHIVED'`,
            [tenantId, objectId]
          )
        ).rows.map((r) => r.api_name)
      );
      for (const sec of data.sections) {
        for (const f of sec.fields) {
          if (!knownFields.has(f.fieldApiName)) {
            throw new BadRequestException(`Unknown field in layout section: ${f.fieldApiName}`);
          }
        }
      }

      for (const hf of data.highlightsFields ?? []) {
        if (hf !== 'name' && hf !== 'record_number' && !knownFields.has(hf)) {
          throw new BadRequestException(`Unknown highlights field: ${hf}`);
        }
      }

      if (data.isDefault) {
        await client.query(
          `UPDATE sv_data.page_layout_definition SET is_default = false WHERE tenant_id = $1 AND object_id = $2`,
          [tenantId, objectId]
        );
      }

      return (
        await client.query<PageLayoutDto>(
          `INSERT INTO sv_data.page_layout_definition (
             tenant_id, object_id, name, layout_type, status, is_default,
             sections_json, related_sections_json, profile_assignments_json,
             highlights_fields_json, quick_actions_json
           ) VALUES ($1,$2,$3,$4,'DRAFT',$5,$6::jsonb,$7::jsonb,$8::jsonb,$9::jsonb,$10::jsonb)
           RETURNING id, tenant_id, object_id, name, layout_type, status, is_default,
                     sections_json, related_sections_json, profile_assignments_json,
                     highlights_fields_json, quick_actions_json,
                     published_version, created_at, updated_at`,
          [
            tenantId,
            objectId,
            data.name,
            data.layoutType ?? 'ALL',
            data.isDefault ?? false,
            JSON.stringify(data.sections),
            JSON.stringify(data.relatedSections ?? []),
            JSON.stringify(data.profileAssignments ?? {}),
            JSON.stringify(data.highlightsFields ?? []),
            JSON.stringify(data.quickActions ?? ['EDIT', 'SUBMIT_APPROVAL', 'ARCHIVE'])
          ]
        )
      ).rows[0]!;
    });
  }

  @Patch('layouts/:layoutId')
  @ApiOperation({ summary: 'Update a page layout definition' })
  async updateLayout(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('layoutId') rawLayoutId: string,
    @Body() body: unknown
  ): Promise<PageLayoutDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const layoutId = validateInput(uuidSchema, rawLayoutId);
    const data = validateInput(updateLayoutSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const current = (
        await client.query<{ object_id: string }>(
          `SELECT object_id FROM sv_data.page_layout_definition WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, layoutId]
        )
      ).rows[0];
      if (!current) {
        throw new NotFoundException('Page layout not found');
      }

      if (data.sections) {
        const knownFields = new Set(
          (
            await client.query<{ api_name: string }>(
              `SELECT api_name FROM sv_data.custom_field_definition WHERE tenant_id = $1 AND object_id = $2 AND status <> 'ARCHIVED'`,
              [tenantId, current.object_id]
            )
          ).rows.map((r) => r.api_name)
        );
        for (const sec of data.sections) {
          for (const f of sec.fields) {
            if (!knownFields.has(f.fieldApiName)) {
              throw new BadRequestException(`Unknown field in layout section: ${f.fieldApiName}`);
            }
          }
        }
      }

      if (data.highlightsFields) {
        const knownFields = new Set(
          (
            await client.query<{ api_name: string }>(
              `SELECT api_name FROM sv_data.custom_field_definition WHERE tenant_id = $1 AND object_id = $2 AND status <> 'ARCHIVED'`,
              [tenantId, current.object_id]
            )
          ).rows.map((r) => r.api_name)
        );
        for (const hf of data.highlightsFields) {
          if (hf !== 'name' && hf !== 'record_number' && !knownFields.has(hf)) {
            throw new BadRequestException(`Unknown highlights field: ${hf}`);
          }
        }
      }

      if (data.isDefault) {
        await client.query(
          `UPDATE sv_data.page_layout_definition SET is_default = false WHERE tenant_id = $1 AND object_id = $2`,
          [tenantId, current.object_id]
        );
      }

      return (
        await client.query<PageLayoutDto>(
          `UPDATE sv_data.page_layout_definition
           SET name = COALESCE($3, name),
               layout_type = COALESCE($4, layout_type),
               is_default = COALESCE($5, is_default),
               sections_json = COALESCE($6::jsonb, sections_json),
               related_sections_json = COALESCE($7::jsonb, related_sections_json),
               profile_assignments_json = COALESCE($8::jsonb, profile_assignments_json),
               highlights_fields_json = COALESCE($9::jsonb, highlights_fields_json),
               quick_actions_json = COALESCE($10::jsonb, quick_actions_json),
               updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, object_id, name, layout_type, status, is_default,
                     sections_json, related_sections_json, profile_assignments_json,
                     highlights_fields_json, quick_actions_json,
                     published_version, created_at, updated_at`,
          [
            tenantId,
            layoutId,
            data.name ?? null,
            data.layoutType ?? null,
            data.isDefault ?? null,
            data.sections ? JSON.stringify(data.sections) : null,
            data.relatedSections ? JSON.stringify(data.relatedSections) : null,
            data.profileAssignments ? JSON.stringify(data.profileAssignments) : null,
            data.highlightsFields ? JSON.stringify(data.highlightsFields) : null,
            data.quickActions ? JSON.stringify(data.quickActions) : null
          ]
        )
      ).rows[0]!;
    });
  }

  @Post('layouts/:layoutId/publish')
  @ApiOperation({ summary: 'Publish page layout and store immutable layout version snapshot' })
  async publishLayout(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('layoutId') rawLayoutId: string
  ): Promise<PageLayoutDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const layoutId = validateInput(uuidSchema, rawLayoutId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const current = (
        await client.query<PageLayoutDto>(
          `SELECT id, tenant_id, object_id, name, layout_type, status, is_default,
                  sections_json, related_sections_json, profile_assignments_json,
                  highlights_fields_json, quick_actions_json,
                  published_version, created_at, updated_at
           FROM sv_data.page_layout_definition
           WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, layoutId]
        )
      ).rows[0];
      if (!current) {
        throw new NotFoundException('Page layout not found');
      }

      const nextVer = Number(current.published_version) + 1;
      const published = (
        await client.query<PageLayoutDto>(
          `UPDATE sv_data.page_layout_definition
           SET status = 'PUBLISHED', published_version = $3, updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, object_id, name, layout_type, status, is_default,
                     sections_json, related_sections_json, profile_assignments_json,
                     highlights_fields_json, quick_actions_json,
                     published_version, created_at, updated_at`,
          [tenantId, layoutId, nextVer]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_data.page_layout_version (tenant_id, layout_id, version_number, snapshot_json, published_by)
         VALUES ($1, $2, $3, $4::jsonb, $5)`,
        [tenantId, layoutId, nextVer, JSON.stringify(published), identity.id]
      );
      return published;
    });
  }

  @Get('layouts/:layoutId/versions')
  @ApiOperation({ summary: 'List published page layout version history' })
  async listLayoutVersions(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('layoutId') rawLayoutId: string
  ): Promise<PageLayoutVersionDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const layoutId = validateInput(uuidSchema, rawLayoutId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<PageLayoutVersionDto>(
          `SELECT id, layout_id, version_number, snapshot_json, published_by, published_at
           FROM sv_data.page_layout_version
           WHERE tenant_id = $1 AND layout_id = $2
           ORDER BY version_number DESC`,
          [tenantId, layoutId]
        )
      ).rows;
    });
  }

  // ---------------- Record Types ----------------

  @Get('objects/:objectId/record-types')
  @ApiOperation({ summary: 'List record types configured on an object' })
  async listRecordTypes(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string
  ): Promise<RecordTypeDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<RecordTypeDto>(
          `SELECT id, tenant_id, object_id, developer_name, label, description, active,
                  is_default, layout_id, picklist_restrictions_json, allowed_profile_ids,
                  created_at, updated_at
           FROM sv_data.record_type_definition
           WHERE tenant_id = $1 AND object_id = $2
           ORDER BY is_default DESC, label`,
          [tenantId, objectId]
        )
      ).rows;
    });
  }

  @Post('objects/:objectId/record-types')
  @ApiOperation({ summary: 'Create a record type with layout and picklist restrictions' })
  async createRecordType(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string,
    @Body() body: unknown
  ): Promise<RecordTypeDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);
    const data = validateInput(createRecordTypeSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      if (data.layoutId) {
        const lay = await client.query(
          `SELECT 1 FROM sv_data.page_layout_definition WHERE tenant_id = $1 AND object_id = $2 AND id = $3`,
          [tenantId, objectId, data.layoutId]
        );
        if (!lay.rowCount) {
          throw new BadRequestException('Assigned page layout does not belong to target object');
        }
      }

      if (data.isDefault) {
        await client.query(
          `UPDATE sv_data.record_type_definition SET is_default = false WHERE tenant_id = $1 AND object_id = $2`,
          [tenantId, objectId]
        );
      }

      return (
        await client.query<RecordTypeDto>(
          `INSERT INTO sv_data.record_type_definition (
             tenant_id, object_id, developer_name, label, description, active, is_default,
             layout_id, picklist_restrictions_json, allowed_profile_ids
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::uuid[])
           RETURNING id, tenant_id, object_id, developer_name, label, description, active,
                     is_default, layout_id, picklist_restrictions_json, allowed_profile_ids,
                     created_at, updated_at`,
          [
            tenantId,
            objectId,
            data.developerName,
            data.label,
            data.description ?? '',
            data.active ?? true,
            data.isDefault ?? false,
            data.layoutId ?? null,
            JSON.stringify(data.picklistRestrictions ?? {}),
            data.allowedProfileIds ?? []
          ]
        )
      ).rows[0]!;
    });
  }

  @Patch('record-types/:rtId')
  @ApiOperation({ summary: 'Update record type settings, availability, or layout' })
  async updateRecordType(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('rtId') rawRtId: string,
    @Body() body: unknown
  ): Promise<RecordTypeDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const rtId = validateInput(uuidSchema, rawRtId);
    const data = validateInput(updateRecordTypeSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const current = (
        await client.query<{ object_id: string }>(
          `SELECT object_id FROM sv_data.record_type_definition WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, rtId]
        )
      ).rows[0];
      if (!current) {
        throw new NotFoundException('Record type not found');
      }
      if (data.isDefault) {
        await client.query(
          `UPDATE sv_data.record_type_definition SET is_default = false WHERE tenant_id = $1 AND object_id = $2`,
          [tenantId, current.object_id]
        );
      }

      return (
        await client.query<RecordTypeDto>(
          `UPDATE sv_data.record_type_definition
           SET label = COALESCE($3, label),
               description = COALESCE($4, description),
               active = COALESCE($5, active),
               is_default = COALESCE($6, is_default),
               layout_id = COALESCE($7, layout_id),
               picklist_restrictions_json = COALESCE($8::jsonb, picklist_restrictions_json),
               allowed_profile_ids = COALESCE($9::uuid[], allowed_profile_ids),
               updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, object_id, developer_name, label, description, active,
                     is_default, layout_id, picklist_restrictions_json, allowed_profile_ids,
                     created_at, updated_at`,
          [
            tenantId,
            rtId,
            data.label ?? null,
            data.description ?? null,
            data.active ?? null,
            data.isDefault ?? null,
            data.layoutId === undefined ? null : data.layoutId,
            data.picklistRestrictions ? JSON.stringify(data.picklistRestrictions) : null,
            data.allowedProfileIds ?? null
          ]
        )
      ).rows[0]!;
    });
  }

  // ---------------- Validation Rules ----------------

  @Get('objects/:objectId/validation-rules')
  @ApiOperation({ summary: 'List declarative validation rules for an object' })
  async listValidationRules(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string
  ): Promise<ValidationRuleDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: false,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<ValidationRuleDto>(
          `SELECT id, tenant_id, object_id, rule_name, active, description, expression_json,
                  error_field_api_name, error_message, created_at, updated_at
           FROM sv_data.validation_rule_definition
           WHERE tenant_id = $1 AND object_id = $2
           ORDER BY rule_name`,
          [tenantId, objectId]
        )
      ).rows;
    });
  }

  @Post('objects/:objectId/validation-rules')
  @ApiOperation({
    summary: 'Create declarative AST validation rule (rejects eval, JS scripts & SQL injection)'
  })
  async createValidationRule(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string,
    @Body() body: unknown
  ): Promise<ValidationRuleDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);
    const data = validateInput(createRuleSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const knownFields = new Set(
        (
          await client.query<{ api_name: string }>(
            `SELECT api_name FROM sv_data.custom_field_definition WHERE tenant_id = $1 AND object_id = $2 AND status <> 'ARCHIVED'`,
            [tenantId, objectId]
          )
        ).rows.map((r) => r.api_name)
      );
      knownFields.add('name');

      const astCheck = validateRuleExpressionAst(data.expressionJson, knownFields);
      if (!astCheck.valid) {
        throw new BadRequestException(`Invalid validation rule expression: ${astCheck.error}`);
      }
      if (data.errorFieldApiName && !knownFields.has(data.errorFieldApiName)) {
        throw new BadRequestException(`Unknown errorFieldApiName: ${data.errorFieldApiName}`);
      }

      return (
        await client.query<ValidationRuleDto>(
          `INSERT INTO sv_data.validation_rule_definition (
             tenant_id, object_id, rule_name, active, description, expression_json,
             error_field_api_name, error_message
           ) VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7,$8)
           RETURNING id, tenant_id, object_id, rule_name, active, description, expression_json,
                     error_field_api_name, error_message, created_at, updated_at`,
          [
            tenantId,
            objectId,
            data.ruleName,
            data.active ?? true,
            data.description ?? '',
            JSON.stringify(data.expressionJson),
            data.errorFieldApiName ?? null,
            data.errorMessage
          ]
        )
      ).rows[0]!;
    });
  }

  @Patch('validation-rules/:ruleId')
  @ApiOperation({ summary: 'Update or toggle declarative validation rule' })
  async updateValidationRule(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('ruleId') rawRuleId: string,
    @Body() body: unknown
  ): Promise<ValidationRuleDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const ruleId = validateInput(uuidSchema, rawRuleId);
    const data = validateInput(updateRuleSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const current = (
        await client.query<{ object_id: string }>(
          `SELECT object_id FROM sv_data.validation_rule_definition WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, ruleId]
        )
      ).rows[0];
      if (!current) {
        throw new NotFoundException('Validation rule not found');
      }

      if (data.expressionJson !== undefined) {
        const knownFields = new Set(
          (
            await client.query<{ api_name: string }>(
              `SELECT api_name FROM sv_data.custom_field_definition WHERE tenant_id = $1 AND object_id = $2 AND status <> 'ARCHIVED'`,
              [tenantId, current.object_id]
            )
          ).rows.map((r) => r.api_name)
        );
        knownFields.add('name');
        const astCheck = validateRuleExpressionAst(data.expressionJson, knownFields);
        if (!astCheck.valid) {
          throw new BadRequestException(`Invalid validation rule expression: ${astCheck.error}`);
        }
      }

      return (
        await client.query<ValidationRuleDto>(
          `UPDATE sv_data.validation_rule_definition
           SET active = COALESCE($3, active),
               description = COALESCE($4, description),
               expression_json = COALESCE($5::jsonb, expression_json),
               error_field_api_name = COALESCE($6, error_field_api_name),
               error_message = COALESCE($7, error_message),
               updated_at = now()
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, object_id, rule_name, active, description, expression_json,
                     error_field_api_name, error_message, created_at, updated_at`,
          [
            tenantId,
            ruleId,
            data.active ?? null,
            data.description ?? null,
            data.expressionJson === undefined ? null : JSON.stringify(data.expressionJson),
            data.errorFieldApiName === undefined ? null : data.errorFieldApiName,
            data.errorMessage ?? null
          ]
        )
      ).rows[0]!;
    });
  }

  // ---------------- Custom Navigation Tabs ----------------

  @Get('tabs')
  @ApiOperation({
    summary: 'List visible published custom object navigation tabs for current user profile'
  })
  async listTabs(@Req() req: Request, @Param('id') rawId: string): Promise<CustomTabDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        admin: false,
        write: false,
        requiredPermission: 'core.context.read',
        declaredChannel: extractDeclaredChannel(req)
      });

      const userAccess = (
        await client.query<{ profile_id: string | null }>(
          `SELECT profile_id FROM sv_data.user_access_assignment WHERE tenant_id = $1 AND user_id = $2`,
          [tenantId, identity.id]
        )
      ).rows[0];
      const userProfileId = userAccess?.profile_id ?? null;

      const rows = (
        await client.query<CustomTabDto>(
          `SELECT t.id, t.tenant_id, t.object_id, co.api_name AS object_api_name,
                  co.plural_label AS object_plural_label, t.label, t.icon_key,
                  t.sort_order, t.allowed_profile_ids, t.active
           FROM sv_data.custom_tab_definition t
           JOIN sv_data.custom_object_definition co
             ON co.tenant_id = t.tenant_id AND co.id = t.object_id
           WHERE t.tenant_id = $1
             AND t.active = true
             AND co.status = 'PUBLISHED'
             AND co.active = true
           ORDER BY t.sort_order, t.label`,
          [tenantId]
        )
      ).rows;

      if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') {
        return rows;
      }
      return rows.filter(
        (tab) =>
          tab.allowed_profile_ids.length === 0 ||
          (userProfileId !== null && tab.allowed_profile_ids.includes(userProfileId))
      );
    });
  }

  @Put('tabs/:objectId')
  @ApiOperation({
    summary: 'Configure custom object navigation tab label, icon, ordering, and profile visibility'
  })
  async upsertTab(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectId') rawObjectId: string,
    @Body() body: unknown
  ): Promise<CustomTabDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectId = validateInput(uuidSchema, rawObjectId);
    const data = validateInput(upsertTabSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        admin: true,
        write: true,
        requiredPermission: 'admin.customization',
        declaredChannel: extractDeclaredChannel(req)
      });

      const obj = (
        await client.query<{ status: string; api_name: string; plural_label: string }>(
          `SELECT status, api_name, plural_label
           FROM sv_data.custom_object_definition WHERE tenant_id = $1 AND id = $2`,
          [tenantId, objectId]
        )
      ).rows[0];
      if (!obj || obj.status !== 'PUBLISHED') {
        throw new ForbiddenException(
          'Only published objects may be added to workspace navigation tabs'
        );
      }

      const saved = (
        await client.query<CustomTabDto>(
          `INSERT INTO sv_data.custom_tab_definition (
             tenant_id, object_id, label, icon_key, sort_order, allowed_profile_ids, active
           ) VALUES ($1,$2,$3,$4,$5,$6::uuid[],$7)
           ON CONFLICT (tenant_id, object_id) DO UPDATE SET
             label = excluded.label,
             icon_key = excluded.icon_key,
             sort_order = excluded.sort_order,
             allowed_profile_ids = excluded.allowed_profile_ids,
             active = excluded.active,
             updated_at = now()
           RETURNING id, tenant_id, object_id, label, icon_key, sort_order, allowed_profile_ids, active`,
          [
            tenantId,
            objectId,
            data.label,
            data.iconKey,
            data.sortOrder ?? 100,
            data.allowedProfileIds ?? [],
            data.active ?? true
          ]
        )
      ).rows[0]!;

      return { ...saved, object_api_name: obj.api_name, object_plural_label: obj.plural_label };
    });
  }
}
