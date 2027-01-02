import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, HttpCode, Inject, NotFoundException, Optional, Param, Patch, Post, Put, Query, Req, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import { canDelegate } from '@sv/authorization';
import { validateIndianGstinAndPan } from '@sv/shared-types';
import type {
  BranchDto,
  CompanyProfileDto,
  DisablePersonalMfaResultDto,
  FinancialYearDto,
  NumberSequenceDto,
  OrganizationDto,
  OrganizationSettingsDto,
  PersonalMfaPreferenceDto,
  PersonalMfaStatusDto,
  SystemSettingsDto,
  TenantMfaPolicy,
  WarehouseDto
} from '@sv/shared-types';
import { verifyPassword } from 'better-auth/crypto';
import type { Request } from 'express';
import { z } from 'zod';
import { AccountSecurityService } from '../auth/account-security.service.js';
import { AuthService } from '../auth/auth.service.js';
import { assertAndConsumeQuota } from '../common/quota.helper.js';
import {
  extractDeclaredChannel,
  resolveEffectiveTenantMfaPolicy,
  verifyTenantContext
} from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';

const codeRegex = /^[A-Z0-9_-]{2,32}$/;

const createOrgSchema = z
  .object({
    code: z.string().regex(codeRegex),
    name: z.string().trim().min(1).max(160),
    legalName: z.string().trim().min(1).max(200),
    taxId: z.string().trim().max(40).optional(),
    gstin: z.string().trim().max(32).nullable().optional()
  })
  .strict();

const updateOrgSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    legalName: z.string().trim().min(1).max(200).optional(),
    taxId: z.string().trim().max(40).nullable().optional(),
    gstin: z.string().trim().max(32).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    addressJson: z.record(z.string(), z.unknown()).optional(),
    active: z.boolean().optional()
  })
  .strict();

const updateBranchSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    addressJson: z.record(z.string(), z.unknown()).optional(),
    active: z.boolean().optional()
  })
  .strict();

const updateWarehouseSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    addressJson: z.record(z.string(), z.unknown()).optional(),
    active: z.boolean().optional()
  })
  .strict();

const companyProfileSchema = z
  .object({
    legalName: z.string().trim().min(1).max(200),
    displayName: z.string().trim().min(1).max(160),
    logoUrl: z.string().trim().max(512).nullable().optional(),
    gstin: z.string().trim().max(32).nullable().optional(),
    taxId: z.string().trim().max(40).nullable().optional(),
    email: z.email().max(320).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    website: z.string().trim().max(256).nullable().optional(),
    billingAddressJson: z.record(z.string(), z.unknown()).optional(),
    shippingAddressJson: z.record(z.string(), z.unknown()).optional(),
    timezone: z.string().trim().min(2).max(64).optional(),
    locale: z.string().trim().min(2).max(32).optional(),
    currencyCode: z.string().length(3).optional()
  })
  .strict();

const systemSettingsSchema = z
  .object({
    dateFormat: z.string().trim().min(4).max(32).optional(),
    timeFormat: z.enum(['12h', '24h']).optional(),
    numberFormat: z.string().trim().min(2).max(32).optional(),
    defaultLocale: z.string().trim().min(2).max(32).optional(),
    auditRetentionDays: z.number().int().min(30).max(3650).optional(),
    sessionTimeoutMinutes: z.number().int().min(15).max(1440).optional(),
    mfaRequiredForAll: z.boolean().optional(),
    mfaPolicy: z.enum(['REQUIRED', 'OPTIONAL', 'DISABLED']).optional()
  })
  .strict();

const disablePersonalMfaSchema = z
  .object({
    currentPassword: z.string().min(1).max(256),
    totpCode: z.string().trim().min(6).max(16).optional(),
    confirm: z.literal(true)
  })
  .strict();

const personalMfaPreferenceSchema = z
  .object({
    personalMfaEnabled: z.boolean()
  })
  .strict();

const createNumberSeqSchema = z
  .object({
    organizationId: z.uuid(),
    branchId: z.uuid(),
    documentType: z.string().trim().regex(/^[A-Z0-9_]{2,48}$/),
    prefix: z.string().trim().min(1).max(24),
    padding: z.number().int().min(2).max(12).optional(),
    nextValue: z.number().int().min(1).max(999999999).optional()
  })
  .strict();

const updateNumberSeqSchema = z
  .object({
    prefix: z.string().trim().min(1).max(24).optional(),
    padding: z.number().int().min(2).max(12).optional()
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

const updateDeptSchema = z
  .object({
    name: z.string().trim().min(1).max(160).optional(),
    active: z.boolean().optional()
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

const updateFySchema = z
  .object({
    organizationId: z.uuid().optional(),
    code: z.string().trim().min(2).max(32).optional(),
    startsOn: z.iso.date().optional(),
    endsOn: z.iso.date().optional()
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
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Optional() @Inject(AccountSecurityService) private readonly accountSecurityService?: AccountSecurityService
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
        `SELECT id, tenant_id, code, name, legal_name, tax_id, gstin, phone, active, created_at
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
    const gp = validateIndianGstinAndPan(data.gstin, null);
    if (!gp.valid) {
      throw new BadRequestException(gp.error ?? 'Invalid Indian GSTIN');
    }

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
          `INSERT INTO sv_data.organization (tenant_id, code, name, legal_name, tax_id, gstin)
           VALUES ($1, $2, $3, $4, $5, $6)
           RETURNING id, tenant_id, code, name, legal_name, tax_id, gstin, phone, active, created_at`,
          [tenantId, data.code, data.name, data.legalName, data.taxId ?? null, gp.normalizedGstin]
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
    const gp = validateIndianGstinAndPan(data.gstin, null);
    if (data.gstin !== undefined && data.gstin !== null && !gp.valid) {
      throw new BadRequestException(gp.error ?? 'Invalid Indian GSTIN');
    }
    const normalizedGstin = data.gstin === undefined ? undefined : (gp.normalizedGstin ?? null);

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
               gstin = CASE WHEN $10::boolean THEN $6 ELSE gstin END,
               phone = COALESCE($7, phone),
               address_json = COALESCE($8::jsonb, address_json),
               active = COALESCE($9, active)
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, code, name, legal_name, tax_id, gstin, phone, address_json, active, created_at`,
          [
            tenantId,
            orgId,
            data.name ?? null,
            data.legalName ?? null,
            data.taxId ?? null,
            normalizedGstin ?? null,
            data.phone ?? null,
            data.addressJson ? JSON.stringify(data.addressJson) : null,
            data.active ?? null,
            data.gstin !== undefined
          ]
        )
      ).rows[0]!;
      if (data.active === false && existing.active) {
        await assertAndConsumeQuota(client, tenantId, 'organizations', -1);
      }
      return updated;
    });
  }

  @Delete('organizations/:orgId')
  @ApiOperation({ summary: 'Delete an organization only when no tenant records reference it' })
  @HttpCode(204)
  async deleteOrganization(@Req() req: Request, @Param('id') rawId: string, @Param('orgId') rawOrgId: string): Promise<void> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const orgId = validateInput(uuidSchema, rawOrgId);
    await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, { category: 'CORE_ADMIN', write: true, admin: true, requiredPermission: 'admin.organization', declaredChannel: extractDeclaredChannel(req), targetOrganizationId: orgId });
      const existing = (await client.query<{ active: boolean }>('SELECT active FROM sv_data.organization WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, orgId])).rows[0];
      if (!existing) throw new NotFoundException('Organization not found');
      await client.query('SAVEPOINT organization_delete');
      try {
        await client.query('DELETE FROM sv_data.organization_settings WHERE tenant_id = $1 AND organization_id = $2', [tenantId, orgId]);
        await client.query('DELETE FROM sv_data.organization WHERE tenant_id = $1 AND id = $2', [tenantId, orgId]);
        await client.query('RELEASE SAVEPOINT organization_delete');
      } catch (error: unknown) {
        await client.query('ROLLBACK TO SAVEPOINT organization_delete');
        if (error && typeof error === 'object' && 'code' in error && error.code === '23503') throw new BadRequestException('Organization cannot be deleted because records reference it; deactivate it instead');
        throw error;
      }
      if (existing.active) await assertAndConsumeQuota(client, tenantId, 'organizations', -1);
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

  @Patch('branches/:branchId')
  @ApiOperation({ summary: 'Update or toggle active status on a branch with atomic quota tracking' })
  async updateBranch(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('branchId') rawBranchId: string,
    @Body() body: unknown
  ): Promise<BranchDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const branchId = validateInput(uuidSchema, rawBranchId);
    const data = validateInput(updateBranchSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.organization',
        declaredChannel: extractDeclaredChannel(req)
      });
      const existing = (
        await client.query<{ active: boolean }>(
          `SELECT active FROM sv_data.branch WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, branchId]
        )
      ).rows[0];
      if (!existing) {
        throw new NotFoundException('Branch not found');
      }
      if (data.active === true && !existing.active) {
        await assertAndConsumeQuota(client, tenantId, 'branches', 1);
      }
      const updated = (
        await client.query<BranchDto>(
          `UPDATE sv_data.branch
           SET name = COALESCE($3, name),
               phone = COALESCE($4, phone),
               address_json = COALESCE($5::jsonb, address_json),
               active = COALESCE($6, active)
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, organization_id, code, name, phone, address_json, active, created_at`,
          [
            tenantId,
            branchId,
            data.name ?? null,
            data.phone ?? null,
            data.addressJson ? JSON.stringify(data.addressJson) : null,
            data.active ?? null
          ]
        )
      ).rows[0]!;
      if (data.active === false && existing.active) {
        await assertAndConsumeQuota(client, tenantId, 'branches', -1);
      }
      return updated;
    });
  }

  @Delete('branches/:branchId')
  @ApiOperation({ summary: 'Delete a branch only when no tenant records reference it' })
  @HttpCode(204)
  async deleteBranch(@Req() req: Request, @Param('id') rawId: string, @Param('branchId') rawBranchId: string): Promise<void> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const branchId = validateInput(uuidSchema, rawBranchId);
    await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, { category: 'CORE_ADMIN', write: true, admin: true, requiredPermission: 'admin.organization', declaredChannel: extractDeclaredChannel(req) });
      const existing = (await client.query<{ active: boolean }>('SELECT active FROM sv_data.branch WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, branchId])).rows[0];
      if (!existing) throw new NotFoundException('Branch not found');
      await client.query('SAVEPOINT branch_delete');
      try {
        await client.query('DELETE FROM sv_data.branch WHERE tenant_id = $1 AND id = $2', [tenantId, branchId]);
        await client.query('RELEASE SAVEPOINT branch_delete');
      } catch (error: unknown) {
        await client.query('ROLLBACK TO SAVEPOINT branch_delete');
        if (error && typeof error === 'object' && 'code' in error && error.code === '23503') throw new BadRequestException('Branch cannot be deleted because records reference it; deactivate it instead');
        throw error;
      }
      if (existing.active) await assertAndConsumeQuota(client, tenantId, 'branches', -1);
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

  @Patch('departments/:departmentId')
  @ApiOperation({ summary: 'Update or deactivate a department' })
  async updateDepartment(@Req() req: Request, @Param('id') rawId: string, @Param('departmentId') rawDepartmentId: string, @Body() body: unknown) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const departmentId = validateInput(uuidSchema, rawDepartmentId);
    const data = validateInput(updateDeptSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, { category: 'CORE_ADMIN', write: true, admin: true, requiredPermission: 'admin.organization', declaredChannel: extractDeclaredChannel(req) });
      const existing = (await client.query<{ active: boolean }>('SELECT active FROM sv_data.department WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, departmentId])).rows[0];
      if (!existing) throw new NotFoundException('Department not found');
      return (await client.query(
        `UPDATE sv_data.department SET name = COALESCE($3, name), active = COALESCE($4, active)
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, organization_id, branch_id, code, name, active`,
        [tenantId, departmentId, data.name ?? null, data.active ?? null]
      )).rows[0];
    });
  }

  @Delete('departments/:departmentId')
  @ApiOperation({ summary: 'Delete an unused department' })
  @HttpCode(204)
  async deleteDepartment(@Req() req: Request, @Param('id') rawId: string, @Param('departmentId') rawDepartmentId: string): Promise<void> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const departmentId = validateInput(uuidSchema, rawDepartmentId);
    await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, { category: 'CORE_ADMIN', write: true, admin: true, requiredPermission: 'admin.organization', declaredChannel: extractDeclaredChannel(req) });
      const existing = (await client.query('SELECT id FROM sv_data.department WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, departmentId])).rows[0];
      if (!existing) throw new NotFoundException('Department not found');
      await client.query('DELETE FROM sv_data.department WHERE tenant_id = $1 AND id = $2', [tenantId, departmentId]);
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

  @Patch('warehouses/:warehouseId')
  @ApiOperation({ summary: 'Update or toggle active status on a warehouse with atomic quota tracking' })
  async updateWarehouse(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('warehouseId') rawWarehouseId: string,
    @Body() body: unknown
  ): Promise<WarehouseDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const warehouseId = validateInput(uuidSchema, rawWarehouseId);
    const data = validateInput(updateWarehouseSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.organization',
        declaredChannel: extractDeclaredChannel(req)
      });
      const existing = (
        await client.query<{ active: boolean }>(
          `SELECT active FROM sv_data.warehouse WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, warehouseId]
        )
      ).rows[0];
      if (!existing) {
        throw new NotFoundException('Warehouse not found');
      }
      if (data.active === true && !existing.active) {
        await assertAndConsumeQuota(client, tenantId, 'warehouses', 1);
      }
      const updated = (
        await client.query<WarehouseDto>(
          `UPDATE sv_data.warehouse
           SET name = COALESCE($3, name),
               address_json = COALESCE($4::jsonb, address_json),
               active = COALESCE($5, active)
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, organization_id, branch_id, code, name, address_json, active, created_at`,
          [
            tenantId,
            warehouseId,
            data.name ?? null,
            data.addressJson ? JSON.stringify(data.addressJson) : null,
            data.active ?? null
          ]
        )
      ).rows[0]!;
      if (data.active === false && existing.active) {
        await assertAndConsumeQuota(client, tenantId, 'warehouses', -1);
      }
      return updated;
    });
  }

  @Delete('warehouses/:warehouseId')
  @ApiOperation({ summary: 'Delete a warehouse only when no tenant records reference it' })
  @HttpCode(204)
  async deleteWarehouse(@Req() req: Request, @Param('id') rawId: string, @Param('warehouseId') rawWarehouseId: string): Promise<void> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const warehouseId = validateInput(uuidSchema, rawWarehouseId);
    await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, { category: 'CORE_ADMIN', write: true, admin: true, requiredPermission: 'admin.organization', declaredChannel: extractDeclaredChannel(req) });
      const existing = (await client.query<{ active: boolean }>('SELECT active FROM sv_data.warehouse WHERE tenant_id = $1 AND id = $2 FOR UPDATE', [tenantId, warehouseId])).rows[0];
      if (!existing) throw new NotFoundException('Warehouse not found');
      await client.query('SAVEPOINT warehouse_delete');
      try {
        await client.query('DELETE FROM sv_data.warehouse WHERE tenant_id = $1 AND id = $2', [tenantId, warehouseId]);
        await client.query('RELEASE SAVEPOINT warehouse_delete');
      } catch (error: unknown) {
        await client.query('ROLLBACK TO SAVEPOINT warehouse_delete');
        if (error && typeof error === 'object' && 'code' in error && error.code === '23503') throw new BadRequestException('Warehouse cannot be deleted because records reference it; deactivate it instead');
        throw error;
      }
      if (existing.active) await assertAndConsumeQuota(client, tenantId, 'warehouses', -1);
    });
  }

  @Get('financial-years')
  @ApiOperation({ summary: 'List financial years' })
  async listFinancialYears(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query() query: Record<string, unknown>
  ): Promise<FinancialYearDto[]> {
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

  @Patch('financial-years/:financialYearId')
  @ApiOperation({ summary: 'Safely edit an unused or unposted financial year' })
  async updateFinancialYear(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('financialYearId') rawFinancialYearId: string,
    @Body() body: unknown
  ): Promise<FinancialYearDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const financialYearId = validateInput(uuidSchema, rawFinancialYearId);
    const data = validateInput(updateFySchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN', write: true, admin: true,
        requiredPermission: 'admin.organization', declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: data.organizationId
      });
      const existing = (await client.query<FinancialYearDto>(
        `SELECT id, tenant_id, organization_id, code, starts_on::text, ends_on::text, status
         FROM sv_data.financial_year WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, financialYearId]
      )).rows[0];
      if (!existing) throw new NotFoundException('Financial year not found');
      if (existing.status !== 'OPEN') throw new BadRequestException('Only an OPEN financial year can be edited');
      const nextOrganizationId = data.organizationId ?? existing.organization_id;
      const nextStartsOn = data.startsOn ?? existing.starts_on;
      const nextEndsOn = data.endsOn ?? existing.ends_on;
      if (nextStartsOn >= nextEndsOn) throw new BadRequestException('Financial year start date must be before end date');
      const dependent = await client.query<{ count: string }>(
        `SELECT (
          (SELECT count(*) FROM sv_data.purchase_document WHERE tenant_id = $1 AND financial_year_id = $2) +
          (SELECT count(*) FROM sv_data.sales_document WHERE tenant_id = $1 AND financial_year_id = $2) +
          (SELECT count(*) FROM sv_data.inventory_transaction WHERE tenant_id = $1 AND financial_year_id = $2) +
          (SELECT count(*) FROM sv_data.accounting_period WHERE tenant_id = $1 AND financial_year_id = $2)
        )::text AS count`, [tenantId, financialYearId]
      );
      if (Number(dependent.rows[0]?.count ?? 0) > 0 &&
          (nextOrganizationId !== existing.organization_id || nextStartsOn !== existing.starts_on || nextEndsOn !== existing.ends_on)) {
        throw new BadRequestException('Financial year dates or organization cannot change after transactions or accounting periods reference it');
      }
      try {
        return (await client.query<FinancialYearDto>(
          `UPDATE sv_data.financial_year
           SET organization_id = $3, code = COALESCE($4, code), starts_on = $5, ends_on = $6
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, organization_id, code, starts_on::text, ends_on::text, status`,
          [tenantId, financialYearId, nextOrganizationId, data.code ?? null, nextStartsOn, nextEndsOn]
        )).rows[0]!;
      } catch (error: unknown) {
        if (error instanceof Error && error.message.includes('FINANCIAL_YEAR_OVERLAP')) {
          throw new BadRequestException('Financial year dates overlap another year in this organization');
        }
        throw error;
      }
    });
  }

  @Post('financial-years/:financialYearId/close')
  @ApiOperation({ summary: 'Close an open financial year without deleting history' })
  async closeFinancialYear(@Req() req: Request, @Param('id') rawId: string, @Param('financialYearId') rawFinancialYearId: string): Promise<FinancialYearDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const financialYearId = validateInput(uuidSchema, rawFinancialYearId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, { category: 'CORE_ADMIN', write: true, admin: true, requiredPermission: 'admin.organization', declaredChannel: extractDeclaredChannel(req) });
      const existing = (await client.query<FinancialYearDto>(
        `SELECT id, tenant_id, organization_id, code, starts_on::text, ends_on::text, status FROM sv_data.financial_year WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, financialYearId]
      )).rows[0];
      if (!existing) throw new NotFoundException('Financial year not found');
      if (existing.status !== 'OPEN') throw new BadRequestException(`Financial year is already ${existing.status}`);
      const drafts = await client.query<{ count: string }>(
        `SELECT ((SELECT count(*) FROM sv_data.purchase_document WHERE tenant_id = $1 AND financial_year_id = $2 AND status = 'DRAFT') +
                 (SELECT count(*) FROM sv_data.sales_document WHERE tenant_id = $1 AND financial_year_id = $2 AND status = 'DRAFT'))::text AS count`, [tenantId, financialYearId]
      );
      if (Number(drafts.rows[0]?.count ?? 0) > 0) throw new BadRequestException('Complete or cancel draft purchase and sales documents before closing this financial year');
      return (await client.query<FinancialYearDto>(
        `UPDATE sv_data.financial_year SET status = 'CLOSED' WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, organization_id, code, starts_on::text, ends_on::text, status`, [tenantId, financialYearId]
      )).rows[0]!;
    });
  }

  @Delete('financial-years/:financialYearId')
  @ApiOperation({ summary: 'Delete an unused financial year after dependency validation' })
  @HttpCode(204)
  async deleteFinancialYear(@Req() req: Request, @Param('id') rawId: string, @Param('financialYearId') rawFinancialYearId: string): Promise<void> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const financialYearId = validateInput(uuidSchema, rawFinancialYearId);
    await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, { category: 'CORE_ADMIN', write: true, admin: true, requiredPermission: 'admin.organization', declaredChannel: extractDeclaredChannel(req) });
      const existing = (await client.query<{ status: string }>(`SELECT status FROM sv_data.financial_year WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, financialYearId])).rows[0];
      if (!existing) throw new NotFoundException('Financial year not found');
      const dependent = await client.query<{ count: string }>(
        `SELECT ((SELECT count(*) FROM sv_data.purchase_document WHERE tenant_id = $1 AND financial_year_id = $2) +
                 (SELECT count(*) FROM sv_data.sales_document WHERE tenant_id = $1 AND financial_year_id = $2) +
                 (SELECT count(*) FROM sv_data.inventory_transaction WHERE tenant_id = $1 AND financial_year_id = $2) +
                 (SELECT count(*) FROM sv_data.accounting_period WHERE tenant_id = $1 AND financial_year_id = $2))::text AS count`, [tenantId, financialYearId]
      );
      if (Number(dependent.rows[0]?.count ?? 0) > 0) throw new BadRequestException('Financial year cannot be deleted because business or accounting records reference it; archive or close it instead');
      await client.query(`DELETE FROM sv_data.financial_year WHERE tenant_id = $1 AND id = $2`, [tenantId, financialYearId]);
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

  @Get('organizations/:orgId/settings')
  @ApiOperation({ summary: 'Get organization settings (currency, precision, OWD)' })
  async getOrgSettings(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('orgId') rawOrgId: string
  ): Promise<OrganizationSettingsDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const orgId = validateInput(uuidSchema, rawOrgId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: orgId
      });
      const row = (
        await client.query<OrganizationSettingsDto>(
          `SELECT tenant_id, organization_id, base_currency, price_precision, qty_precision, default_owd_access, updated_at
           FROM sv_data.organization_settings
           WHERE tenant_id = $1 AND organization_id = $2`,
          [tenantId, orgId]
        )
      ).rows[0];
      if (!row) {
        throw new NotFoundException('Organization settings not found');
      }
      return row;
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
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const targetMember = (
        await client.query<{ role: string; active: boolean }>(
          `SELECT role, active FROM sv_control.membership WHERE tenant_id = $1 AND user_id = $2`,
          [tenantId, userId]
        )
      ).rows[0];
      if (!targetMember || !targetMember.active) {
        throw new BadRequestException('Target user must be an active member of this tenant');
      }
      if (targetMember.role === 'OWNER' && ctx.role !== 'OWNER') {
        throw new ForbiddenException('Only a tenant OWNER can modify access assignments of an OWNER');
      }

      if (data.profileId) {
        const profilePerms = (
          await client.query<{ permission_code: string; action: string | null }>(
            `SELECT pp.permission_code, p.action
             FROM sv_data.profile_permission pp
             LEFT JOIN sv_control.permission p ON p.code = pp.permission_code
             WHERE pp.tenant_id = $1 AND pp.profile_id = $2 AND pp.allowed = true`,
            [tenantId, data.profileId]
          )
        ).rows;
        const requestedCodes = profilePerms.map((p) => p.permission_code);
        if (requestedCodes.length > 0 && ctx.role !== 'OWNER') {
          if (
            !canDelegate({
              actorGrants: ctx.effectivePermissions,
              requestedGrants: requestedCodes,
              delegableGrants: ctx.effectivePermissions,
              hasSeat: true
            })
          ) {
            throw new ForbiddenException('Bounded delegation violation: cannot assign profile exceeding caller permissions');
          }
        }

        const capCheck = (
          await client.query<{ max_permissions: number | null; is_read_only: boolean | null }>(
            `SELECT lt.max_permissions, lt.is_read_only
             FROM sv_control.license_assignment la
             JOIN sv_control.license_type lt ON lt.id = la.license_type_id
             WHERE la.tenant_id = $1 AND la.user_id = $2 AND la.status = 'ACTIVE'
             LIMIT 1`,
            [tenantId, userId]
          )
        ).rows[0];
        if (capCheck) {
          if (capCheck.max_permissions !== null && requestedCodes.length > capCheck.max_permissions) {
            throw new BadRequestException(
              `Profile permissions (${requestedCodes.length}) exceed user's license maximum (${capCheck.max_permissions})`
            );
          }
          if (
            capCheck.is_read_only &&
            profilePerms.some(
              (p) =>
                (p.action && ['WRITE', 'CREATE', 'UPDATE', 'DELETE', 'ADMIN', 'APPROVE'].includes(p.action.toUpperCase())) ||
                p.permission_code.startsWith('admin.') ||
                p.permission_code.endsWith('.write') ||
                p.permission_code.endsWith('.create') ||
                p.permission_code.endsWith('.delete')
            )
          ) {
            throw new BadRequestException('Read-only user license cannot be assigned a write or admin profile');
          }
        }
      }

      if (data.branchIds && data.branchIds.length > 0) {
        const validBranches = await client.query<{ id: string }>(
          `SELECT id FROM sv_data.branch WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          [tenantId, data.branchIds]
        );
        if (validBranches.rowCount !== new Set(data.branchIds).size) {
          throw new BadRequestException('One or more branches do not belong to this tenant');
        }
      }
      if (data.warehouseIds && data.warehouseIds.length > 0) {
        const validWh = await client.query<{ id: string }>(
          `SELECT id FROM sv_data.warehouse WHERE tenant_id = $1 AND id = ANY($2::uuid[])`,
          [tenantId, data.warehouseIds]
        );
        if (validWh.rowCount !== new Set(data.warehouseIds).size) {
          throw new BadRequestException('One or more warehouses do not belong to this tenant');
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

  @Get('company-profile')
  @ApiOperation({ summary: 'Get legal company profile, GSTIN, regional defaults, and addresses' })
  async getCompanyProfile(@Req() req: Request, @Param('id') rawId: string): Promise<CompanyProfileDto> {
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
      const existing = (
        await client.query<CompanyProfileDto>(
          `SELECT tenant_id, legal_name, display_name, logo_url, gstin, tax_id, email, phone, website,
                  billing_address_json, shipping_address_json, timezone, locale, currency_code,
                  app_display_name, primary_color, default_theme, default_density, default_dashboard_id, updated_at
           FROM sv_data.company_profile
           WHERE tenant_id = $1`,
          [tenantId]
        )
      ).rows[0];
      if (existing) {
        return existing;
      }
      return (
        await client.query<CompanyProfileDto>(
          `INSERT INTO sv_data.company_profile (tenant_id) VALUES ($1)
           ON CONFLICT (tenant_id) DO UPDATE SET updated_at = now()
           RETURNING tenant_id, legal_name, display_name, logo_url, gstin, tax_id, email, phone, website,
                     billing_address_json, shipping_address_json, timezone, locale, currency_code,
                     app_display_name, primary_color, default_theme, default_density, default_dashboard_id, updated_at`,
          [tenantId]
        )
      ).rows[0]!;
    });
  }

  @Put('company-profile')
  @ApiOperation({ summary: 'Update legal company profile, logo URL, GSTIN, and addresses (requires admin.company + MFA)' })
  async updateCompanyProfile(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<CompanyProfileDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(companyProfileSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.company',
        declaredChannel: extractDeclaredChannel(req)
      });
      const updated = (
        await client.query<CompanyProfileDto>(
          `INSERT INTO sv_data.company_profile (
             tenant_id, legal_name, display_name, logo_url, gstin, tax_id, email, phone, website,
             billing_address_json, shipping_address_json, timezone, locale, currency_code, updated_at
           )
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, COALESCE($10::jsonb, '{}'::jsonb), COALESCE($11::jsonb, '{}'::jsonb),
                   COALESCE($12, 'Asia/Kolkata'), COALESCE($13, 'en-IN'), COALESCE($14, 'INR'), now())
           ON CONFLICT (tenant_id) DO UPDATE SET
             legal_name = excluded.legal_name,
             display_name = excluded.display_name,
             logo_url = COALESCE($4, sv_data.company_profile.logo_url),
             gstin = $5,
             tax_id = $6,
             email = $7,
             phone = $8,
             website = $9,
             billing_address_json = COALESCE($10::jsonb, sv_data.company_profile.billing_address_json),
             shipping_address_json = COALESCE($11::jsonb, sv_data.company_profile.shipping_address_json),
             timezone = COALESCE($12, sv_data.company_profile.timezone),
             locale = COALESCE($13, sv_data.company_profile.locale),
             currency_code = COALESCE($14, sv_data.company_profile.currency_code),
             updated_at = now()
           RETURNING tenant_id, legal_name, display_name, logo_url, gstin, tax_id, email, phone, website,
                     billing_address_json, shipping_address_json, timezone, locale, currency_code,
                     app_display_name, primary_color, default_theme, default_density, default_dashboard_id, updated_at`,
          [
            tenantId,
            data.legalName,
            data.displayName,
            data.logoUrl ?? null,
            data.gstin ?? null,
            data.taxId ?? null,
            data.email ?? null,
            data.phone ?? null,
            data.website ?? null,
            data.billingAddressJson ? JSON.stringify(data.billingAddressJson) : null,
            data.shippingAddressJson ? JSON.stringify(data.shippingAddressJson) : null,
            data.timezone ?? null,
            data.locale ?? null,
            data.currencyCode ?? null
          ]
        )
      ).rows[0]!;
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'COMPANY_PROFILE_UPDATED', 'company_profile', $3, $4)`,
        [tenantId, identity.id, tenantId, JSON.stringify({ displayName: data.displayName, gstin: data.gstin ?? null })]
      );
      return updated;
    });
  }

  @Get('system-settings')
  @ApiOperation({ summary: 'Get tenant system formatting and security policy preferences' })
  async getSystemSettings(@Req() req: Request, @Param('id') rawId: string): Promise<SystemSettingsDto> {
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
      const existing = (
        await client.query<
          SystemSettingsDto & {
            platform_mfa_policy: TenantMfaPolicy | null;
            platform_mfa_required_for_all: boolean | null;
            platform_mfa_policy_updated_at: string | null;
          }
        >(
          `SELECT ss.tenant_id, ss.date_format, ss.time_format, ss.number_format, ss.default_locale,
                  ss.audit_retention_days, ss.session_timeout_minutes, ss.mfa_required_for_all,
                  ss.mfa_policy, ss.updated_at,
                  ts.mfa_policy AS platform_mfa_policy,
                  ts.mfa_required_for_all AS platform_mfa_required_for_all,
                  ts.mfa_policy_updated_at AS platform_mfa_policy_updated_at
           FROM sv_data.system_settings ss
           LEFT JOIN sv_control.tenant_settings ts ON ts.tenant_id = ss.tenant_id
           WHERE ss.tenant_id = $1`,
          [tenantId]
        )
      ).rows[0];
      if (existing) {
        const effectivePolicy = resolveEffectiveTenantMfaPolicy({
          systemMfaPolicy: existing.mfa_policy,
          systemMfaRequiredForAll: existing.mfa_required_for_all,
          systemUpdatedAt: existing.updated_at,
          platformMfaPolicy: existing.platform_mfa_policy,
          platformMfaRequiredForAll: existing.platform_mfa_required_for_all,
          platformUpdatedAt: existing.platform_mfa_policy_updated_at
        });
        return {
          tenant_id: existing.tenant_id,
          date_format: existing.date_format,
          time_format: existing.time_format,
          number_format: existing.number_format,
          default_locale: existing.default_locale,
          audit_retention_days: existing.audit_retention_days,
          session_timeout_minutes: existing.session_timeout_minutes,
          mfa_required_for_all: effectivePolicy === 'REQUIRED',
          mfa_policy: effectivePolicy,
          updated_at: existing.updated_at
        };
      }
      const platformSetting = (
        await client.query<{
          mfa_policy: TenantMfaPolicy | null;
          mfa_required_for_all: boolean | null;
        }>(
          `SELECT mfa_policy, mfa_required_for_all
           FROM sv_control.tenant_settings
           WHERE tenant_id = $1`,
          [tenantId]
        )
      ).rows[0];
      const initialPolicy: TenantMfaPolicy =
        platformSetting?.mfa_policy ??
        (platformSetting?.mfa_required_for_all ? 'REQUIRED' : 'OPTIONAL');
      return (
        await client.query<SystemSettingsDto>(
          `INSERT INTO sv_data.system_settings (tenant_id, mfa_required_for_all, mfa_policy)
           VALUES ($1, $2, $3)
           ON CONFLICT (tenant_id) DO UPDATE SET updated_at = now()
           RETURNING tenant_id, date_format, time_format, number_format, default_locale,
                     audit_retention_days, session_timeout_minutes, mfa_required_for_all, mfa_policy, updated_at`,
          [tenantId, initialPolicy === 'REQUIRED', initialPolicy]
        )
      ).rows[0]!;
    });
  }

  @Patch('system-settings')
  @ApiOperation({ summary: 'Update date/time/number format and tenant MFA/session policies (requires admin.company)' })
  async updateSystemSettings(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<SystemSettingsDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(systemSettingsSchema, body);
    const nextPolicy: TenantMfaPolicy | null =
      data.mfaPolicy ??
      (data.mfaRequiredForAll !== undefined
        ? data.mfaRequiredForAll
          ? 'REQUIRED'
          : 'OPTIONAL'
        : null);
    const nextRequiredForAll: boolean | null =
      nextPolicy !== null ? nextPolicy === 'REQUIRED' : (data.mfaRequiredForAll ?? null);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.company',
        declaredChannel: extractDeclaredChannel(req)
      });
      await client.query(
        `INSERT INTO sv_data.system_settings (tenant_id) VALUES ($1)
         ON CONFLICT (tenant_id) DO NOTHING`,
        [tenantId]
      );
      const res = (
        await client.query<SystemSettingsDto>(
          `UPDATE sv_data.system_settings
           SET date_format = COALESCE($2, date_format),
               time_format = COALESCE($3, time_format),
               number_format = COALESCE($4, number_format),
               default_locale = COALESCE($5, default_locale),
               audit_retention_days = COALESCE($6, audit_retention_days),
               session_timeout_minutes = COALESCE($7, session_timeout_minutes),
               mfa_required_for_all = COALESCE($8, mfa_required_for_all),
               mfa_policy = COALESCE($9, mfa_policy),
               updated_at = now()
           WHERE tenant_id = $1
           RETURNING tenant_id, date_format, time_format, number_format, default_locale,
                     audit_retention_days, session_timeout_minutes, mfa_required_for_all, mfa_policy, updated_at`,
          [
            tenantId,
            data.dateFormat ?? null,
            data.timeFormat ?? null,
            data.numberFormat ?? null,
            data.defaultLocale ?? null,
            data.auditRetentionDays ?? null,
            data.sessionTimeoutMinutes ?? null,
            nextRequiredForAll,
            nextPolicy
          ]
        )
      ).rows[0]!;
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'SYSTEM_SETTINGS_UPDATED', 'system_settings', $3, $4)`,
        [tenantId, identity.id, tenantId, JSON.stringify(data)]
      );
      if ((data.mfaPolicy || data.mfaRequiredForAll !== undefined) && this.accountSecurityService && identity.email) {
        await this.databaseService.withAuth(async (authClient) => {
          await this.accountSecurityService!.emitSecurityAlert(authClient, {
            tenantId,
            userId: identity.id,
            email: identity.email!,
            alertType: 'MFA_POLICY_CHANGED',
            severity: 'MEDIUM',
            title: `Tenant MFA policy updated to ${res.mfa_policy ?? (res.mfa_required_for_all ? 'REQUIRED' : 'OPTIONAL')}`,
            summary: `Tenant administrator updated tenant MFA policy cleanly.`
          });
        }).catch(() => undefined);
      }
      return res;
    });
  }

  @Get('mfa/status')
  @ApiOperation({ summary: 'Get current user effective MFA status and tenant MFA policy' })
  async getPersonalMfaStatus(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<PersonalMfaStatusDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        allowAal1ForMfaStatus: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      const personalEnrolled = Boolean(ctx.personalMfaEnrolled);
      const personalPreference = ctx.personalMfaPreference ?? true;
      const tenantPolicy = ctx.tenantMfaPolicy ?? 'OPTIONAL';
      return {
        tenant_id: tenantId,
        user_id: identity.id,
        tenant_policy: tenantPolicy,
        mfa_required_for_all: tenantPolicy === 'REQUIRED',
        personal_mfa_enrolled: personalEnrolled,
        session_aal: identity.aal,
        effective_mfa_required: ctx.effectiveMfaRequired ?? false,
        can_enroll: tenantPolicy !== 'DISABLED',
        can_disable_personal_mfa: tenantPolicy !== 'REQUIRED' && (personalEnrolled || personalPreference),
        existing_factors_behavior: 'PRESERVED_NOT_ENFORCED_BY_TENANT'
      };
    });
  }

  @Patch('mfa/preference')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @ApiOperation({ summary: 'Update per-tenant personal MFA preference (OPTIONAL/DISABLED tenants only; preserves shared authenticator factor)' })
  async updatePersonalMfaPreference(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<PersonalMfaPreferenceDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(personalMfaPreferenceSchema, body);

    const updated = await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const verified = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        allowAal1ForMfaStatus: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      const tenantPolicy = verified.tenantMfaPolicy ?? 'OPTIONAL';
      if (tenantPolicy === 'REQUIRED' && !data.personalMfaEnabled) {
        throw new ForbiddenException(
          'Personal MFA cannot be disabled while tenant MFA policy is REQUIRED'
        );
      }
      if (verified.effectiveMfaRequired && !data.personalMfaEnabled && identity.aal !== 'aal2') {
        throw new ForbiddenException(
          'MFA verification (aal2) is required before turning off personal MFA enforcement'
        );
      }
      const prevPref = verified.personalMfaPreference ?? true;
      const row = (
        await client.query<{ mfa_enabled: boolean; updated_at: string }>(
          `INSERT INTO sv_data.user_mfa_preference (tenant_id, user_id, mfa_enabled, updated_at, updated_by)
           VALUES ($1, $2::uuid, $3, now(), $2::uuid)
           ON CONFLICT (tenant_id, user_id)
           DO UPDATE SET mfa_enabled = excluded.mfa_enabled, updated_at = now(), updated_by = $2::uuid
           RETURNING mfa_enabled, updated_at::text`,
          [tenantId, identity.id, data.personalMfaEnabled]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, outcome, before_state, after_state)
         VALUES ($1, $2, 'PERSONAL_MFA_PREFERENCE_UPDATED', 'user_mfa_preference', $5, 'SUCCESS', $3, $4)`,
        [
          tenantId,
          identity.id,
          JSON.stringify({ personal_mfa_preference: prevPref }),
          JSON.stringify({ personal_mfa_preference: row.mfa_enabled }),
          identity.id
        ]
      );

      const personalEnrolled = Boolean(verified.personalMfaEnrolled);
      return {
        tenant_id: tenantId,
        user_id: identity.id,
        tenant_policy: tenantPolicy,
        personal_mfa_preference: row.mfa_enabled,
        personal_mfa_enrolled: personalEnrolled,
        effective_mfa_required:
          tenantPolicy === 'REQUIRED' ||
          (tenantPolicy === 'OPTIONAL' && personalEnrolled && row.mfa_enabled),
        shared_factor_preserved: true as const,
        updated_at: row.updated_at
      };
    });

    if (this.accountSecurityService && identity.email) {
      await this.databaseService.withAuth(async (authClient) => {
        await this.accountSecurityService!.emitSecurityAlert(authClient, {
          tenantId,
          userId: identity.id,
          email: identity.email!,
          alertType: 'MFA_PREFERENCE_CHANGED',
          severity: 'MEDIUM',
          title: `Personal MFA preference ${data.personalMfaEnabled ? 'enabled' : 'disabled'} for workspace`,
          summary: `Your per-workspace MFA preference is now ${data.personalMfaEnabled ? 'enabled' : 'disabled'}. Shared authenticator secrets remain preserved.`
        });
      }).catch(() => undefined);
    }

    return updated;
  }

  @Post('mfa/disable')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @ApiOperation({ summary: 'Securely disable personal TOTP MFA after password reauthentication (blocked if policy is REQUIRED or shared factor is needed elsewhere)' })
  async disablePersonalMfa(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<DisablePersonalMfaResultDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(disablePersonalMfaSchema, body);

    const ctx = await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const verified = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        allowAal1ForMfaStatus: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      if (verified.tenantMfaPolicy === 'REQUIRED') {
        throw new ForbiddenException(
          'Personal MFA cannot be disabled while tenant MFA policy is REQUIRED'
        );
      }
      if (verified.effectiveMfaRequired && identity.aal !== 'aal2') {
        throw new ForbiddenException(
          'MFA verification (aal2) is required before disabling personal MFA'
        );
      }
      const requiredElsewhere = (
        await client.query<{ req: boolean }>(
          `SELECT sv_control.user_requires_shared_mfa_elsewhere($1::uuid, $2::uuid) AS req`,
          [identity.id, tenantId]
        )
      ).rows[0]?.req;
      if (requiredElsewhere) {
        throw new ForbiddenException(
          'Shared authenticator factor is required by another tenant membership or operator role; use PATCH /mfa/preference to opt out for this tenant without deleting your authenticator.'
        );
      }
      return verified;
    });
    void ctx;

    const ipAddress = req.ip ?? null;
    const userAgent =
      typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null;

    const revokedCount = await this.databaseService.withAuth(async (authClient) => {
      const account = (
        await authClient.query<{ password: string | null; email: string }>(
          `SELECT a.password, u.email
           FROM sv_auth.ba_user u
           LEFT JOIN sv_auth.ba_account a
             ON a."userId" = u.id AND a."providerId" = 'credential'
           WHERE u.id = $1`,
          [identity.id]
        )
      ).rows[0];
      if (!account || !account.password) {
        throw new UnauthorizedException('Password reauthentication is required to disable MFA');
      }
      const validPassword = await verifyPassword({
        hash: account.password,
        password: data.currentPassword
      });
      if (!validPassword) {
        throw new UnauthorizedException('Invalid current password');
      }

      const enrolledCheck = (
        await authClient.query<{ enrolled: boolean }>(
          `SELECT sv_auth.is_user_mfa_enrolled($1::uuid) AS enrolled`,
          [identity.id]
        )
      ).rows[0];
      if (!enrolledCheck?.enrolled) {
        throw new BadRequestException('Personal MFA is not currently enabled');
      }

      await authClient.query(`DELETE FROM sv_auth.ba_two_factor WHERE "userId" = $1`, [identity.id]);
      await authClient.query(
        `UPDATE sv_auth.ba_user
         SET "twoFactorEnabled" = false, "updatedAt" = now()
         WHERE id = $1`,
        [identity.id]
      );
      const revoked = await authClient.query<{ id: string }>(
        `DELETE FROM sv_auth.ba_session WHERE "userId" = $1 RETURNING id`,
        [identity.id]
      );
      await authClient.query(
        `INSERT INTO sv_auth.auth_event (user_id, email, event_type, ip_address, user_agent)
         VALUES ($1::uuid, $2, 'MFA_DISABLED', $3, $4),
                ($1::uuid, $2, 'SESSION_REVOKED', $3, $4)`,
        [identity.id, account.email ?? identity.email ?? '', ipAddress, userAgent]
      );
      if (this.accountSecurityService) {
        await this.accountSecurityService.emitSecurityAlert(authClient, {
          tenantId,
          userId: identity.id,
          email: account.email ?? identity.email ?? '',
          alertType: 'MFA_DISABLED',
          severity: 'HIGH',
          title: 'Personal two-factor authentication was disabled',
          summary: `All active sessions (${revoked.rowCount ?? 0}) were revoked cleanly.`,
          metadata: { sessions_revoked: revoked.rowCount ?? 0 }
        });
      }
      return revoked.rowCount ?? 0;
    });

    await this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, outcome, details)
         VALUES ($1, $2, 'PERSONAL_MFA_DISABLED', 'user_mfa', $4, 'SUCCESS', $3)`,
        [tenantId, identity.id, JSON.stringify({ sessions_revoked: revokedCount }), identity.id]
      );
    });

    return {
      ok: true,
      tenant_id: tenantId,
      user_id: identity.id,
      personal_mfa_enrolled: false,
      sessions_revoked: revokedCount,
      requires_reauthentication: true
    };
  }

  @Get('number-sequences')
  @ApiOperation({ summary: 'List business document numbering sequences scoped to organization/branch' })
  async listNumberSequences(@Req() req: Request, @Param('id') rawId: string): Promise<NumberSequenceDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: false,
        admin: true,
        requiredPermission: 'admin.organization',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<NumberSequenceDto>(
          `SELECT id, tenant_id, organization_id, branch_id, document_type, prefix, next_value::text, padding, version
           FROM sv_data.number_sequence
           WHERE tenant_id = $1
           ORDER BY document_type, prefix`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Post('number-sequences')
  @ApiOperation({ summary: 'Create a document numbering sequence for an organization branch' })
  async createNumberSequence(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<NumberSequenceDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createNumberSeqSchema, body);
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
        `SELECT 1 FROM sv_data.branch WHERE tenant_id = $1 AND organization_id = $2 AND id = $3`,
        [tenantId, data.organizationId, data.branchId]
      );
      if (!br.rowCount) {
        throw new BadRequestException('Branch does not belong to target organization');
      }
      return (
        await client.query<NumberSequenceDto>(
          `INSERT INTO sv_data.number_sequence (tenant_id, organization_id, branch_id, document_type, prefix, next_value, padding)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING id, tenant_id, organization_id, branch_id, document_type, prefix, next_value::text, padding, version`,
          [tenantId, data.organizationId, data.branchId, data.documentType, data.prefix, data.nextValue ?? 1, data.padding ?? 6]
        )
      ).rows[0]!;
    });
  }

  @Patch('number-sequences/:seqId')
  @ApiOperation({ summary: 'Update prefix or padding on a document numbering sequence' })
  async updateNumberSequence(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('seqId') rawSeqId: string,
    @Body() body: unknown
  ): Promise<NumberSequenceDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const seqId = validateInput(uuidSchema, rawSeqId);
    const data = validateInput(updateNumberSeqSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.organization',
        declaredChannel: extractDeclaredChannel(req)
      });
      const updated = (
        await client.query<NumberSequenceDto>(
          `UPDATE sv_data.number_sequence
           SET prefix = COALESCE($3, prefix),
               padding = COALESCE($4, padding),
               version = version + 1
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, tenant_id, organization_id, branch_id, document_type, prefix, next_value::text, padding, version`,
          [tenantId, seqId, data.prefix ?? null, data.padding ?? null]
        )
      ).rows[0];
      if (!updated) {
        throw new NotFoundException('Number sequence not found');
      }
      return updated;
    });
  }
}
