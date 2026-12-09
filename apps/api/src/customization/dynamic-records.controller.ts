import {
  Body,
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
import type {
  DynamicObjectRuntimeBundleDto,
  DynamicRecordDto,
  DynamicRecordHistoryDto,
  ListViewDto
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { DynamicRecordsService } from './dynamic-records.service.js';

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
    ownerUserId: z.uuid().optional(),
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
    ownerUserId: z.uuid().optional(),
    data: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

@ApiTags('M07 Dynamic Records & Views')
@ApiBearerAuth()
@Controller('v1/tenants/:id/objects/:objectApiName')
export class DynamicRecordsController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Inject(DynamicRecordsService) private readonly recordsService: DynamicRecordsService
  ) {}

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
      return this.recordsService.getRuntimeBundle(client, tenantId, ctx, objectApiName);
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
      const runtime = await this.recordsService.resolveRuntime(client, tenantId, objectApiName, ctx);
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
      const runtime = await this.recordsService.resolveRuntime(client, tenantId, objectApiName, ctx);
      if (!runtime.permissions.canRead) {
        throw new ForbiddenException(`Read access denied for object ${objectApiName}`);
      }
      if (data.visibility === 'SHARED' && ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
        throw new ForbiddenException('Only tenant administrators may create shared list views');
      }

      for (const col of data.columns) {
        this.recordsService.assertFieldQueryable(runtime, col);
      }
      for (const f of data.filters ?? []) {
        this.recordsService.assertFieldQueryable(runtime, f.field);
      }
      const sortField = data.sortField ?? 'created_at';
      this.recordsService.assertFieldQueryable(runtime, sortField);

      if (data.isDefault) {
        await client.query(
          `UPDATE sv_data.list_view_definition SET is_default = false
           WHERE tenant_id = $1 AND object_id = $2
             AND (visibility = $3 AND ($3 = 'SHARED' OR owner_user_id = $4))`,
          [tenantId, runtime.object.id, data.visibility, identity.id]
        );
      }

      return (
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
      const runtime = await this.recordsService.resolveRuntime(client, tenantId, objectApiName, ctx);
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
        for (const col of data.columns) this.recordsService.assertFieldQueryable(runtime, col);
      }
      if (data.filters) {
        for (const f of data.filters) this.recordsService.assertFieldQueryable(runtime, f.field);
      }
      if (data.sortField) {
        this.recordsService.assertFieldQueryable(runtime, data.sortField);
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
      const runtime = await this.recordsService.resolveRuntime(client, tenantId, objectApiName, ctx);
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
    const validFilterOp = filterField
      ? validateInput(
          z.enum(['EQUALS', 'NOT_EQUALS', 'CONTAINS', 'GT', 'LT', 'GTE', 'LTE']),
          filterOp ?? 'EQUALS'
        )
      : undefined;

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.recordsService.listRecords(client, tenantId, ctx, objectApiName, {
        viewId,
        search,
        filterField,
        filterOp: validFilterOp,
        filterValue,
        sortField: rawSortField,
        sortDir: rawSortDir === 'ASC' ? 'ASC' : rawSortDir === 'DESC' ? 'DESC' : undefined,
        archived: rawArchived === 'true',
        limit: Number(rawLimit ?? 25) || 25,
        offset: Number(rawOffset ?? 0) || 0
      });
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
      return this.recordsService.getRecord(client, tenantId, ctx, objectApiName, recordId);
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
      return this.recordsService.createRecord(client, tenantId, ctx, objectApiName, data);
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
      return this.recordsService.updateRecord(client, tenantId, ctx, objectApiName, recordId, data);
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
      return this.recordsService.archiveRecord(client, tenantId, ctx, objectApiName, recordId);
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
      return this.recordsService.restoreRecord(client, tenantId, ctx, objectApiName, recordId);
    });
  }
}
