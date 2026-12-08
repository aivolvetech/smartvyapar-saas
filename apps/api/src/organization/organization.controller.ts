import { BadRequestException, Body, Controller, Get, Inject, Param, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { BranchDto, OrganizationDto, WarehouseDto } from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { assertAndConsumeQuota } from '../common/quota.helper.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';

const codeRegex = /^[A-Z0-9_-]{2,32}$/;

const createOrgSchema = z
  .object({
    code: z.string().regex(codeRegex),
    name: z.string().trim().min(1).max(160),
    legalName: z.string().trim().min(1).max(200),
    taxId: z.string().trim().max(40).optional()
  })
  .strict();

const updateOrgSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    legalName: z.string().trim().min(1).max(200).optional(),
    taxId: z.string().trim().max(40).nullable().optional(),
    active: z.boolean().optional()
  })
  .strict();

const createBranchSchema = z
  .object({
    organizationId: z.uuid(),
    code: z.string().regex(codeRegex),
    name: z.string().trim().min(1).max(160)
  })
  .strict();

const createDeptSchema = z
  .object({
    organizationId: z.uuid(),
    branchId: z.uuid().optional(),
    code: z.string().regex(codeRegex),
    name: z.string().trim().min(1).max(160)
  })
  .strict();

const createWarehouseSchema = z
  .object({
    organizationId: z.uuid(),
    branchId: z.uuid(),
    code: z.string().regex(codeRegex),
    name: z.string().trim().min(1).max(160)
  })
  .strict();

const createFySchema = z
  .object({
    organizationId: z.uuid(),
    code: z.string().trim().min(2).max(32),
    startsOn: z.iso.date(),
    endsOn: z.iso.date()
  })
  .strict();

const orgSettingsSchema = z
  .object({
    baseCurrency: z.string().length(3).optional(),
    pricePrecision: z.number().int().min(0).max(6).optional(),
    qtyPrecision: z.number().int().min(0).max(6).optional(),
    defaultOwdAccess: z.enum(['PRIVATE', 'READ_ONLY', 'READ_WRITE']).optional()
  })
  .strict();

const userAssignmentsSchema = z
  .object({
    profileId: z.uuid().nullable().optional(),
    roleId: z.uuid().nullable().optional(),
    branchIds: z.array(z.uuid()).max(100).optional(),
    warehouseIds: z.array(z.uuid()).max(100).optional()
  })
  .strict();

function parsePagination(query: Record<string, unknown>) {
  const limit = Math.min(Math.max(Number(query['limit'] ?? 50) || 50, 1), 200);
  const offset = Math.max(Number(query['offset'] ?? 0) || 0, 0);
  const search = typeof query['q'] === 'string' ? query['q'].trim() : '';
  return { limit, offset, search };
}

function optionalUuidQuery(query: Record<string, unknown>, key: string): string | null {
  const val = query[key];
  if (typeof val !== 'string' || val.trim() === '') return null;
  return validateInput(uuidSchema, val.trim());
}

@ApiTags('Organizations, Branches & Warehouses')
@ApiBearerAuth()
@Controller('v1/tenants/:id')
export class OrganizationController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService
  ) {}

  @Get('organizations')
  @ApiOperation({ summary: 'List organizations scoped to user organizational access' })
  async listOrganizations(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query() query: Record<string, unknown>
  ): Promise<OrganizationDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const targetOrgId = optionalUuidQuery(query, 'organizationId');
    const { limit, offset, search } = parsePagination(query);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: targetOrgId
      });
      const result = await client.query<OrganizationDto>(
        `SELECT id, tenant_id, code, name, legal_name, tax_id, active, created_at
         FROM sv_data.organization
         WHERE tenant_id = $1
           AND ($2 = '' OR name ILIKE '%' || $2 || '%' OR code ILIKE '%' || $2 || '%')
           AND ($5::uuid IS NULL OR id = $5)
           AND ($6::text = 'OWNER' OR $6::text = 'ADMIN' OR id = ANY($7::uuid[]))
         ORDER BY name
         LIMIT $3 OFFSET $4`,
        [tenantId, search, limit, offset, targetOrgId, ctx.role, ctx.allowedOrganizations]
      );
      return result.rows;
    });
  }

  @Post('organizations')
  @ApiOperation({ summary: 'Create organization (requires tenant admin MFA & admin.organization)' })
  async createOrganization(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<OrganizationDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createOrgSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.organization',
        declaredChannel: extractDeclaredChannel(req)
      });
      await assertAndConsumeQuota(client, tenantId, 'organizations', 1);
      const created = (
        await client.query<OrganizationDto>(
          `INSERT INTO sv_data.organization (tenant_id, code, name, legal_name, tax_id)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, tenant_id, code, name, legal_name, tax_id, active, created_at`,
          [tenantId, data.code, data.name, data.legalName, data.taxId ?? null]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_data.organization_settings (tenant_id, organization_id) VALUES ($1, $2)`,
        [tenantId, created.id]
      );
      await client.query(
        `INSERT INTO sv_control.audit(tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'ORGANIZATION_CREATED', 'organization', $3, $4)`,
        [tenantId, identity.id, created.id, JSON.stringify({ code: data.code })]
      );
      return created;
    });
  }

  @Patch('organizations/:orgId')
  @ApiOperation({ summary: 'Update or safely deactivate organization' })
  async updateOrganization(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('orgId') rawOrgId: string,
    @Body() body: unknown
  ): Promise<OrganizationDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const orgId = validateInput(uuidSchema, rawOrgId);
    const data = validateInput(updateOrgSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.organization',
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: orgId
      });
      const existing = (
        await client.query<{ active: boolean }>(
          `SELECT active FROM sv_data.organization WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, orgId]
        )
      ).rows[0];
      if (!existing) {
        throw new BadRequestException('Unknown organization');
      }
      if (data.active === true && !existing.active) {
        await assertAndConsumeQuota(client, tenantId, 'organizations', 1);
      }
      const updated = (
        await client.query<OrganizationDto>(
          `UPDATE sv_data.organization
           SET name = COALESCE($3, name),
               legal_name = COALESCE($4, legal_name),
               tax_id = COALESCE($5, tax_id),
               active = COALESCE($6, active)
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, code, name, legal_name, tax_id, active, created_at`,
          [tenantId, orgId, data.name ?? null, data.legalName ?? null, data.taxId ?? null, data.active ?? null]
        )
      ).rows[0]!;
      if (data.active === false && existing.active) {
        await assertAndConsumeQuota(client, tenantId, 'organizations', -1);
      }
      return updated;
    });
  }

  @Get('branches')
  @ApiOperation({ summary: 'List branches scoped by organization and user branch assignments' })
  async listBranches(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query() query: Record<string, unknown>
  ): Promise<BranchDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const targetOrgId = optionalUuidQuery(query, 'organizationId');
    const targetBranchId = optionalUuidQuery(query, 'branchId');

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: targetOrgId,
        targetBranchId
      });
      return (
        await client.query<BranchDto>(
          `SELECT id, tenant_id, organization_id, code, name, active, created_at
           FROM sv_data.branch
           WHERE tenant_id = $1
             AND ($2::uuid IS NULL OR organization_id = $2)
             AND ($3::uuid IS NULL OR id = $3)
             AND ($4::text = 'OWNER' OR $4::text = 'ADMIN' OR cardinality($5::uuid[]) = 0 OR id = ANY($5::uuid[]))
           ORDER BY name`,
          [tenantId, targetOrgId, targetBranchId, ctx.role, ctx.allowedBranches]
        )
      ).rows;
    });
  }

  @Post('branches')
  @ApiOperation({ summary: 'Create branch under an active organization' })
  async createBranch(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<BranchDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createBranchSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.organization',
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: data.organizationId
      });
      await assertAndConsumeQuota(client, tenantId, 'branches', 1);
      return (
        await client.query<BranchDto>(
          `INSERT INTO sv_data.branch (tenant_id, organization_id, code, name)
           VALUES ($1, $2, $3, $4)
           RETURNING id, tenant_id, organization_id, code, name, active, created_at`,
          [tenantId, data.organizationId, data.code, data.name]
        )
      ).rows[0]!;
    });
  }

  @Get('departments')
  @ApiOperation({ summary: 'List departments for tenant' })
  async listDepartments(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query() query: Record<string, unknown>
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const targetOrgId = optionalUuidQuery(query, 'organizationId');
    const targetBranchId = optionalUuidQuery(query, 'branchId');
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: targetOrgId,
        targetBranchId
      });
      return (
        await client.query(
          `SELECT id, tenant_id, organization_id, branch_id, code, name, active
           FROM sv_data.department
           WHERE tenant_id = $1
             AND ($2::uuid IS NULL OR organization_id = $2)
             AND ($3::uuid IS NULL OR branch_id = $3)
           ORDER BY name`,
          [tenantId, targetOrgId, targetBranchId]
        )
      ).rows;
    });
  }

  @Post('departments')
  @ApiOperation({ summary: 'Create department' })
  async createDepartment(@Req() req: Request, @Param('id') rawId: string, @Body() body: unknown) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createDeptSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.organization',
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: data.organizationId
      });
      if (data.branchId) {
        const br = await client.query(
          `SELECT 1 FROM sv_data.branch WHERE tenant_id = $1 AND organization_id = $2 AND id = $3 AND active = true`,
          [tenantId, data.organizationId, data.branchId]
        );
        if (!br.rowCount) {
          throw new BadRequestException('Branch does not belong to target organization');
        }
      }
      return (
        await client.query(
          `INSERT INTO sv_data.department (tenant_id, organization_id, branch_id, code, name)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, tenant_id, organization_id, branch_id, code, name, active`,
          [tenantId, data.organizationId, data.branchId ?? null, data.code, data.name]
        )
      ).rows[0];
    });
  }

  @Get('warehouses')
  @ApiOperation({ summary: 'List warehouses scoped by branch and user warehouse assignments' })
  async listWarehouses(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query() query: Record<string, unknown>
  ): Promise<WarehouseDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const targetOrgId = optionalUuidQuery(query, 'organizationId');
    const targetBranchId = optionalUuidQuery(query, 'branchId');
    const targetWarehouseId = optionalUuidQuery(query, 'warehouseId');
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: targetOrgId,
        targetBranchId,
        targetWarehouseId
      });
      return (
        await client.query<WarehouseDto>(
          `SELECT id, tenant_id, organization_id, branch_id, code, name, active, created_at
           FROM sv_data.warehouse
           WHERE tenant_id = $1
             AND ($2::uuid IS NULL OR organization_id = $2)
             AND ($3::uuid IS NULL OR branch_id = $3)
             AND ($4::uuid IS NULL OR id = $4)
             AND ($5::text = 'OWNER' OR $5::text = 'ADMIN' OR cardinality($6::uuid[]) = 0 OR id = ANY($6::uuid[]))
           ORDER BY name`,
          [tenantId, targetOrgId, targetBranchId, targetWarehouseId, ctx.role, ctx.allowedWarehouses]
        )
      ).rows;
    });
  }

  @Post('warehouses')
  @ApiOperation({ summary: 'Create warehouse under organization and branch' })
  async createWarehouse(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<WarehouseDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createWarehouseSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.organization',
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: data.organizationId
      });
      const br = await client.query(
        `SELECT 1 FROM sv_data.branch WHERE tenant_id = $1 AND organization_id = $2 AND id = $3 AND active = true`,
        [tenantId, data.organizationId, data.branchId]
      );
      if (!br.rowCount) {
        throw new BadRequestException('Branch does not belong to target organization');
      }
      await assertAndConsumeQuota(client, tenantId, 'warehouses', 1);
      return (
        await client.query<WarehouseDto>(
          `INSERT INTO sv_data.warehouse (tenant_id, organization_id, branch_id, code, name)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, tenant_id, organization_id, branch_id, code, name, active, created_at`,
          [tenantId, data.organizationId, data.branchId, data.code, data.name]
        )
      ).rows[0]!;
    });
  }

  @Get('financial-years')
  @ApiOperation({ summary: 'List financial years' })
  async listFinancialYears(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query() query: Record<string, unknown>
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const targetOrgId = optionalUuidQuery(query, 'organizationId');
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: targetOrgId
      });
      return (
        await client.query(
          `SELECT id, tenant_id, organization_id, code, starts_on, ends_on, status
           FROM sv_data.financial_year
           WHERE tenant_id = $1 AND ($2::uuid IS NULL OR organization_id = $2)
           ORDER BY starts_on DESC`,
          [tenantId, targetOrgId]
        )
      ).rows;
    });
  }

  @Post('financial-years')
  @ApiOperation({ summary: 'Create financial year' })
  async createFinancialYear(@Req() req: Request, @Param('id') rawId: string, @Body() body: unknown) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createFySchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.organization',
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: data.organizationId
      });
      return (
        await client.query(
          `INSERT INTO sv_data.financial_year (tenant_id, organization_id, code, starts_on, ends_on)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, tenant_id, organization_id, code, starts_on, ends_on, status`,
          [tenantId, data.organizationId, data.code, data.startsOn, data.endsOn]
        )
      ).rows[0];
    });
  }

  @Patch('organizations/:orgId/settings')
  @ApiOperation({ summary: 'Update organization settings' })
  async updateOrgSettings(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('orgId') rawOrgId: string,
    @Body() body: unknown
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const orgId = validateInput(uuidSchema, rawOrgId);
    const data = validateInput(orgSettingsSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.organization',
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: orgId
      });
      return (
        await client.query(
          `UPDATE sv_data.organization_settings
           SET base_currency = COALESCE($3, base_currency),
               price_precision = COALESCE($4, price_precision),
               qty_precision = COALESCE($5, qty_precision),
               default_owd_access = COALESCE($6, default_owd_access),
               updated_at = now()
           WHERE tenant_id = $1 AND organization_id = $2
           RETURNING *`,
          [
            tenantId,
            orgId,
            data.baseCurrency ?? null,
            data.pricePrecision ?? null,
            data.qtyPrecision ?? null,
            data.defaultOwdAccess ?? null
          ]
        )
      ).rows[0];
    });
  }

  @Put('users/:userId/assignments')
  @ApiOperation({ summary: 'Assign profile, role, branches, and warehouses to a tenant user' })
  async updateUserAssignments(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('userId') rawUserId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const userId = validateInput(uuidSchema, rawUserId);
    const data = validateInput(userAssignmentsSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const targetMember = await client.query(
        `SELECT 1 FROM sv_control.membership WHERE tenant_id = $1 AND user_id = $2 AND active`,
        [tenantId, userId]
      );
      if (!targetMember.rowCount) {
        throw new BadRequestException('Target user must be an active member of this tenant');
      }

      if (data.profileId) {
        const capCheck = (
          await client.query<{ perm_count: number; max_permissions: number | null }>(
            `SELECT
               (SELECT count(*)::int FROM sv_data.profile_permission WHERE tenant_id = $1 AND profile_id = $2 AND allowed = true) AS perm_count,
               (SELECT lt.max_permissions
                FROM sv_control.license_assignment la
                JOIN sv_control.license_type lt ON lt.id = la.license_type_id
                WHERE la.tenant_id = $1 AND la.user_id = $3 AND la.status = 'ACTIVE'
                LIMIT 1) AS max_permissions`,
            [tenantId, data.profileId, userId]
          )
        ).rows[0];
        if (
          capCheck &&
          capCheck.max_permissions !== null &&
          capCheck.perm_count > capCheck.max_permissions
        ) {
          throw new BadRequestException(
            `Profile permissions (${capCheck.perm_count}) exceed user's license maximum (${capCheck.max_permissions})`
          );
        }
      }

      if (data.profileId !== undefined || data.roleId !== undefined) {
        await client.query(
          `INSERT INTO sv_data.user_access_assignment (tenant_id, user_id, profile_id, role_id)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, user_id)
           DO UPDATE SET profile_id = COALESCE($3, sv_data.user_access_assignment.profile_id),
                         role_id = COALESCE($4, sv_data.user_access_assignment.role_id),
                         updated_at = now()`,
          [tenantId, userId, data.profileId ?? null, data.roleId ?? null]
        );
      }

      if (data.branchIds) {
        await client.query(
          `DELETE FROM sv_data.user_branch_assignment WHERE tenant_id = $1 AND user_id = $2`,
          [tenantId, userId]
        );
        for (const [idx, branchId] of data.branchIds.entries()) {
          await client.query(
            `INSERT INTO sv_data.user_branch_assignment (tenant_id, user_id, branch_id, is_default)
             VALUES ($1, $2, $3, $4)`,
            [tenantId, userId, branchId, idx === 0]
          );
        }
      }

      if (data.warehouseIds) {
        await client.query(
          `DELETE FROM sv_data.user_warehouse_assignment WHERE tenant_id = $1 AND user_id = $2`,
          [tenantId, userId]
        );
        for (const [idx, warehouseId] of data.warehouseIds.entries()) {
          await client.query(
            `INSERT INTO sv_data.user_warehouse_assignment (tenant_id, user_id, warehouse_id, is_default)
             VALUES ($1, $2, $3, $4)`,
            [tenantId, userId, warehouseId, idx === 0]
          );
        }
      }

      return { ok: true };
    });
  }
}
