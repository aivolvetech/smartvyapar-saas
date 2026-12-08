import { BadRequestException, Body, Controller, Get, Inject, Param, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { detectRoleHierarchyCycle } from '@sv/authorization';
import type { PermissionSetDto, ProfileDto, RoleDto } from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';

const codeRegex = /^[A-Z0-9_-]{2,64}$/;

const createProfileSchema = z
  .object({
    code: z.string().regex(codeRegex),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(300).optional()
  })
  .strict();

const createRoleSchema = z
  .object({
    code: z.string().regex(codeRegex),
    name: z.string().trim().min(1).max(120)
  })
  .strict();

const roleHierarchySchema = z
  .object({
    parentRoleId: z.uuid(),
    childRoleId: z.uuid()
  })
  .strict();

const profilePermissionsSchema = z
  .object({
    permissions: z.array(z.object({ code: z.string().min(1), allowed: z.boolean() })).max(200)
  })
  .strict();

const fieldPermissionsSchema = z
  .object({
    fields: z
      .array(
        z.object({
          objectName: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
          fieldName: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
          canRead: z.boolean(),
          canEdit: z.boolean()
        })
      )
      .max(200)
  })
  .strict();

const createPermSetSchema = z
  .object({
    code: z.string().regex(codeRegex),
    name: z.string().trim().min(1).max(120)
  })
  .strict();

const assignPermSetSchema = z
  .object({
    userId: z.uuid()
  })
  .strict();

@ApiTags('Salesforce-Style Authorization')
@ApiBearerAuth()
@Controller('v1/tenants/:id')
export class AccessController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService
  ) {}

  @Get('permissions/catalog')
  @ApiOperation({ summary: 'List system permission catalog' })
  async listPermissionCatalog(@Req() req: Request, @Param('id') rawId: string) {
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
      return (await client.query('SELECT code, object_name, action, description FROM sv_control.permission ORDER BY code')).rows;
    });
  }

  @Get('profiles')
  @ApiOperation({ summary: 'List tenant profiles' })
  async listProfiles(@Req() req: Request, @Param('id') rawId: string): Promise<ProfileDto[]> {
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
        await client.query<ProfileDto>(
          `SELECT id, code, name, description FROM sv_data.profile WHERE tenant_id = $1 ORDER BY name`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Post('profiles')
  @ApiOperation({ summary: 'Create tenant profile (requires tenant admin MFA)' })
  async createProfile(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<ProfileDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createProfileSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<ProfileDto>(
          `INSERT INTO sv_data.profile (tenant_id, code, name, description)
           VALUES ($1, $2, $3, $4)
           RETURNING id, code, name, description`,
          [tenantId, data.code, data.name, data.description ?? '']
        )
      ).rows[0]!;
    });
  }

  @Put('profiles/:profileId/permissions')
  @ApiOperation({ summary: 'Set object/action permissions on a profile (bounded by license type max_permissions)' })
  async setProfilePermissions(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('profileId') rawProfileId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const profileId = validateInput(uuidSchema, rawProfileId);
    const data = validateInput(profilePermissionsSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const allowedRequested = data.permissions.filter((p) => p.allowed).map((p) => p.code);
      const maxCapRow = (
        await client.query<{ min_max_perms: number | null }>(
          `SELECT COALESCE(
             MIN(lt.max_permissions),
             (SELECT lt2.max_permissions
              FROM sv_control.license l
              JOIN sv_control.license_type lt2 ON lt2.id = l.license_type_id
              WHERE l.tenant_id = $1)
           ) AS min_max_perms
           FROM sv_data.user_access_assignment ua
           JOIN sv_control.license_assignment la
             ON la.tenant_id = ua.tenant_id AND la.user_id = ua.user_id AND la.status = 'ACTIVE'
           JOIN sv_control.license_type lt ON lt.id = la.license_type_id
           WHERE ua.tenant_id = $1 AND ua.profile_id = $2`,
          [tenantId, profileId]
        )
      ).rows[0];
      if (
        maxCapRow?.min_max_perms !== null &&
        maxCapRow?.min_max_perms !== undefined &&
        new Set(allowedRequested).size > maxCapRow.min_max_perms
      ) {
        throw new BadRequestException(
          `Permission count exceeds assigned license maximum (${maxCapRow.min_max_perms})`
        );
      }

      for (const perm of data.permissions) {
        await client.query(
          `INSERT INTO sv_data.profile_permission (tenant_id, profile_id, permission_code, allowed)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, profile_id, permission_code)
           DO UPDATE SET allowed = excluded.allowed`,
          [tenantId, profileId, perm.code, perm.allowed]
        );
      }
      return { ok: true };
    });
  }

  @Put('profiles/:profileId/fields')
  @ApiOperation({ summary: 'Set field-level read/edit permissions on a profile' })
  async setFieldPermissions(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('profileId') rawProfileId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const profileId = validateInput(uuidSchema, rawProfileId);
    const data = validateInput(fieldPermissionsSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });
      for (const field of data.fields) {
        await client.query(
          `INSERT INTO sv_data.field_permission (tenant_id, profile_id, object_name, field_name, can_read, can_edit)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT (tenant_id, profile_id, object_name, field_name)
           DO UPDATE SET can_read = excluded.can_read, can_edit = excluded.can_edit`,
          [tenantId, profileId, field.objectName, field.fieldName, field.canRead, field.canEdit]
        );
      }
      return { ok: true };
    });
  }

  @Get('roles')
  @ApiOperation({ summary: 'List tenant roles' })
  async listRoles(@Req() req: Request, @Param('id') rawId: string): Promise<RoleDto[]> {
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
        await client.query<RoleDto>(
          `SELECT id, code, name, is_system FROM sv_data.role WHERE tenant_id = $1 ORDER BY name`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Post('roles')
  @ApiOperation({ summary: 'Create tenant role' })
  async createRole(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<RoleDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createRoleSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<RoleDto>(
          `INSERT INTO sv_data.role (tenant_id, code, name)
           VALUES ($1, $2, $3)
           RETURNING id, code, name, is_system`,
          [tenantId, data.code, data.name]
        )
      ).rows[0]!;
    });
  }

  @Put('roles/hierarchy')
  @ApiOperation({ summary: 'Link parent/child role with circular hierarchy protection' })
  async linkRoleHierarchy(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(roleHierarchySchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });
      const existing = (
        await client.query<{ parentRoleId: string; childRoleId: string }>(
          `SELECT parent_role_id AS "parentRoleId", child_role_id AS "childRoleId"
           FROM sv_data.role_hierarchy WHERE tenant_id = $1`,
          [tenantId]
        )
      ).rows;

      if (detectRoleHierarchyCycle(existing, data)) {
        throw new BadRequestException('Circular role hierarchy detected');
      }

      await client.query(
        `INSERT INTO sv_data.role_hierarchy (tenant_id, parent_role_id, child_role_id)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [tenantId, data.parentRoleId, data.childRoleId]
      );
      return { ok: true };
    });
  }

  @Get('permission-sets')
  @ApiOperation({ summary: 'List permission sets' })
  async listPermissionSets(
    @Req() req: Request,
    @Param('id') rawId: string
  ): Promise<PermissionSetDto[]> {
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
        await client.query<PermissionSetDto>(
          `SELECT id, code, name FROM sv_data.permission_set WHERE tenant_id = $1 ORDER BY name`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Post('permission-sets')
  @ApiOperation({ summary: 'Create permission set' })
  async createPermissionSet(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<PermissionSetDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createPermSetSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });
      return (
        await client.query<PermissionSetDto>(
          `INSERT INTO sv_data.permission_set (tenant_id, code, name)
           VALUES ($1, $2, $3)
           RETURNING id, code, name`,
          [tenantId, data.code, data.name]
        )
      ).rows[0]!;
    });
  }

  @Put('permission-sets/:setId/assign')
  @ApiOperation({ summary: 'Assign permission set to a tenant user (cannot self-escalate)' })
  async assignPermissionSet(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('setId') rawSetId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const setId = validateInput(uuidSchema, rawSetId);
    const data = validateInput(assignPermSetSchema, body);

    if (data.userId === identity.id) {
      throw new BadRequestException('Administrators cannot self-assign additional permission sets');
    }

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });
      const member = await client.query(
        `SELECT 1 FROM sv_control.membership WHERE tenant_id = $1 AND user_id = $2 AND active`,
        [tenantId, data.userId]
      );
      if (!member.rowCount) {
        throw new BadRequestException('Target user must be an active member of this tenant');
      }
      await client.query(
        `INSERT INTO sv_data.permission_set_assignment (tenant_id, permission_set_id, user_id)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [tenantId, setId, data.userId]
      );
      return { ok: true };
    });
  }

  @Put('permission-sets/:setId/permissions')
  @ApiOperation({ summary: 'Set object/action permissions on a permission set (requires admin MFA)' })
  async setPermissionSetPermissions(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('setId') rawSetId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const setId = validateInput(uuidSchema, rawSetId);
    const data = validateInput(profilePermissionsSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });
      for (const perm of data.permissions) {
        await client.query(
          `INSERT INTO sv_data.permission_set_permission (tenant_id, permission_set_id, permission_code, allowed)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, permission_set_id, permission_code)
           DO UPDATE SET allowed = excluded.allowed`,
          [tenantId, setId, perm.code, perm.allowed]
        );
      }
      return { ok: true };
    });
  }
}
