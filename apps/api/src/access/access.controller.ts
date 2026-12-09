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
  Put,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { canDelegate, detectRoleHierarchyCycle } from '@sv/authorization';
import type {
  PermissionSetDetailDto,
  PermissionSetDto,
  ProfileDetailDto,
  ProfileDto,
  RoleDto,
  RoleTreeNodeDto
} from '@sv/shared-types';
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
    description: z.string().trim().max(300).optional(),
    allowedModules: z.array(z.string().trim().min(1).max(64)).max(32).optional()
  })
  .strict();

const updateProfileSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(300).optional(),
    allowedModules: z.array(z.string().trim().min(1).max(64)).max(32).optional()
  })
  .strict();

const cloneSchema = z
  .object({
    code: z.string().regex(codeRegex),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(300).optional()
  })
  .strict();

const createRoleSchema = z
  .object({
    code: z.string().regex(codeRegex),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(300).optional()
  })
  .strict();

const updateRoleSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(300).optional()
  })
  .strict();

const moveRoleSchema = z
  .object({
    parentRoleId: z.uuid().nullable()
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
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(300).optional()
  })
  .strict();

const updatePermSetSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(300).optional()
  })
  .strict();

function isWriteOrAdminPermission(code: string, action?: string): boolean {
  if (action && ['WRITE', 'CREATE', 'UPDATE', 'DELETE', 'ADMIN', 'APPROVE'].includes(action.toUpperCase())) {
    return true;
  }
  return (
    code.startsWith('admin.') ||
    code.endsWith('.write') ||
    code.endsWith('.create') ||
    code.endsWith('.delete') ||
    code.endsWith('.manage')
  );
}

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
          `INSERT INTO sv_data.profile (tenant_id, code, name, description, allowed_modules)
           VALUES ($1, $2, $3, $4, $5)
           RETURNING id, code, name, description`,
          [tenantId, data.code, data.name, data.description ?? '', data.allowedModules ?? []]
        )
      ).rows[0]!;
    });
  }

  @Get('profiles/:profileId')
  @ApiOperation({ summary: 'Get detailed profile configuration, object permissions, field permissions, and assigned users' })
  async getProfile(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('profileId') rawProfileId: string
  ): Promise<ProfileDetailDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const profileId = validateInput(uuidSchema, rawProfileId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: false,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const prof = (
        await client.query<{
          id: string;
          code: string;
          name: string;
          description: string;
          is_system: boolean;
          allowed_modules: string[];
          created_at: string;
        }>(
          `SELECT id, code, name, description, is_system, allowed_modules, created_at
           FROM sv_data.profile
           WHERE tenant_id = $1 AND id = $2`,
          [tenantId, profileId]
        )
      ).rows[0];
      if (!prof) {
        throw new NotFoundException('Profile not found');
      }

      const perms = await client.query<{ permission_code: string; allowed: boolean }>(
        `SELECT permission_code, allowed
         FROM sv_data.profile_permission
         WHERE tenant_id = $1 AND profile_id = $2
         ORDER BY permission_code`,
        [tenantId, profileId]
      );
      const fields = await client.query<{ object_name: string; field_name: string; can_read: boolean; can_edit: boolean }>(
        `SELECT object_name, field_name, can_read, can_edit
         FROM sv_data.field_permission
         WHERE tenant_id = $1 AND profile_id = $2
         ORDER BY object_name, field_name`,
        [tenantId, profileId]
      );
      const users = await client.query<{ user_id: string; email: string; display_name: string }>(
        `SELECT ua.user_id, COALESCE(u.email, '') AS email, COALESCE(u.display_name, '') AS display_name
         FROM sv_data.user_access_assignment ua
         LEFT JOIN sv_auth.user u ON u.id = ua.user_id
         WHERE ua.tenant_id = $1 AND ua.profile_id = $2
         ORDER BY email`,
        [tenantId, profileId]
      );

      return {
        ...prof,
        permissions: perms.rows,
        fieldPermissions: fields.rows,
        assignedUsers: users.rows
      };
    });
  }

  @Patch('profiles/:profileId')
  @ApiOperation({ summary: 'Update tenant profile metadata and allowed modules' })
  async updateProfile(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('profileId') rawProfileId: string,
    @Body() body: unknown
  ): Promise<ProfileDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const profileId = validateInput(uuidSchema, rawProfileId);
    const data = validateInput(updateProfileSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const updated = (
        await client.query<ProfileDto>(
          `UPDATE sv_data.profile
           SET name = COALESCE($3, name),
               description = COALESCE($4, description),
               allowed_modules = COALESCE($5, allowed_modules)
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, code, name, description`,
          [tenantId, profileId, data.name ?? null, data.description ?? null, data.allowedModules ?? null]
        )
      ).rows[0];
      if (!updated) {
        throw new NotFoundException('Profile not found');
      }
      return updated;
    });
  }

  @Post('profiles/:profileId/clone')
  @ApiOperation({ summary: 'Clone an existing profile including object and field permissions' })
  async cloneProfile(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('profileId') rawProfileId: string,
    @Body() body: unknown
  ): Promise<ProfileDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const sourceProfileId = validateInput(uuidSchema, rawProfileId);
    const data = validateInput(cloneSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const src = (
        await client.query<{ allowed_modules: string[]; description: string }>(
          `SELECT allowed_modules, description FROM sv_data.profile WHERE tenant_id = $1 AND id = $2`,
          [tenantId, sourceProfileId]
        )
      ).rows[0];
      if (!src) {
        throw new NotFoundException('Source profile not found');
      }

      const created = (
        await client.query<ProfileDto>(
          `INSERT INTO sv_data.profile (tenant_id, code, name, description, is_system, allowed_modules)
           VALUES ($1, $2, $3, $4, false, $5)
           RETURNING id, code, name, description`,
          [tenantId, data.code, data.name, data.description ?? src.description, src.allowed_modules]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_data.profile_permission (tenant_id, profile_id, permission_code, allowed)
         SELECT tenant_id, $3, permission_code, allowed
         FROM sv_data.profile_permission
         WHERE tenant_id = $1 AND profile_id = $2`,
        [tenantId, sourceProfileId, created.id]
      );
      await client.query(
        `INSERT INTO sv_data.field_permission (tenant_id, profile_id, object_name, field_name, can_read, can_edit)
         SELECT tenant_id, $3, object_name, field_name, can_read, can_edit
         FROM sv_data.field_permission
         WHERE tenant_id = $1 AND profile_id = $2`,
        [tenantId, sourceProfileId, created.id]
      );
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'PROFILE_CLONED', 'profile', $3, $4)`,
        [tenantId, identity.id, created.id, JSON.stringify({ sourceProfileId, code: created.code })]
      );

      return created;
    });
  }

  @Delete('profiles/:profileId')
  @ApiOperation({ summary: 'Delete an unassigned non-system profile' })
  async deleteProfile(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('profileId') rawProfileId: string
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const profileId = validateInput(uuidSchema, rawProfileId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const prof = (
        await client.query<{ is_system: boolean }>(
          `SELECT is_system FROM sv_data.profile WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, profileId]
        )
      ).rows[0];
      if (!prof) {
        throw new NotFoundException('Profile not found');
      }
      if (prof.is_system) {
        throw new ConflictException('System profiles cannot be deleted');
      }

      const assigned = await client.query(
        `SELECT 1 FROM sv_data.user_access_assignment WHERE tenant_id = $1 AND profile_id = $2 LIMIT 1`,
        [tenantId, profileId]
      );
      if (assigned.rowCount) {
        throw new ConflictException('Cannot delete a profile while users remain assigned to it');
      }

      await client.query(`DELETE FROM sv_data.profile_permission WHERE tenant_id = $1 AND profile_id = $2`, [
        tenantId,
        profileId
      ]);
      await client.query(`DELETE FROM sv_data.field_permission WHERE tenant_id = $1 AND profile_id = $2`, [
        tenantId,
        profileId
      ]);
      await client.query(`DELETE FROM sv_data.profile WHERE tenant_id = $1 AND id = $2`, [tenantId, profileId]);
      return { ok: true };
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
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const allowedRequested = data.permissions.filter((p) => p.allowed).map((p) => p.code);
      if (allowedRequested.length > 0 && ctx.role !== 'OWNER') {
        const delegable = canDelegate({
          actorGrants: ctx.effectivePermissions,
          requestedGrants: allowedRequested,
          delegableGrants: ctx.effectivePermissions,
          hasSeat: true
        });
        if (!delegable) {
          throw new ForbiddenException('Bounded delegation violation: cannot grant permissions caller does not hold');
        }
      }

      const maxCapRow = (
        await client.query<{ min_max_perms: number | null; any_read_only: boolean | null }>(
          `SELECT COALESCE(
             MIN(lt.max_permissions),
             (SELECT lt2.max_permissions
              FROM sv_control.license l
              JOIN sv_control.license_type lt2 ON lt2.id = l.license_type_id
              WHERE l.tenant_id = $1)
           ) AS min_max_perms,
           BOOL_OR(COALESCE(lt.is_read_only, false)) AS any_read_only
           FROM sv_data.user_access_assignment ua
           JOIN sv_control.license_assignment la
             ON la.tenant_id = ua.tenant_id AND la.user_id = ua.user_id AND la.status = 'ACTIVE'
           JOIN sv_control.license_type lt ON lt.id = la.license_type_id
           WHERE ua.tenant_id = $1 AND ua.profile_id = $2`,
          [tenantId, profileId]
        )
      ).rows[0];
      if (
        maxCapRow?.any_read_only &&
        allowedRequested.some((code) => isWriteOrAdminPermission(code))
      ) {
        throw new BadRequestException(
          'Profile has read-only licensed assignee(s) and cannot grant write or administrative permissions'
        );
      }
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
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'PROFILE_PERMISSIONS_UPDATED', 'profile', $3, $4)`,
        [tenantId, identity.id, profileId, JSON.stringify({ updatedCount: data.permissions.length })]
      );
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
          `INSERT INTO sv_data.role (tenant_id, code, name, description)
           VALUES ($1, $2, $3, $4)
           RETURNING id, code, name, is_system`,
          [tenantId, data.code, data.name, data.description ?? '']
        )
      ).rows[0]!;
    });
  }

  @Get('roles/tree')
  @ApiOperation({ summary: 'Return role hierarchy tree nodes with parent links and assigned user counts' })
  async getRoleTree(@Req() req: Request, @Param('id') rawId: string): Promise<RoleTreeNodeDto[]> {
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
        await client.query<RoleTreeNodeDto>(
          `SELECT r.id,
                  r.code,
                  r.name,
                  r.description,
                  r.is_system,
                  rh.parent_role_id,
                  COALESCE((SELECT count(*)::int FROM sv_data.user_access_assignment ua WHERE ua.tenant_id = r.tenant_id AND ua.role_id = r.id), 0) AS assigned_user_count,
                  r.created_at
           FROM sv_data.role r
           LEFT JOIN sv_data.role_hierarchy rh
             ON rh.tenant_id = r.tenant_id AND rh.child_role_id = r.id
           WHERE r.tenant_id = $1
           ORDER BY r.name`,
          [tenantId]
        )
      ).rows;
    });
  }

  @Patch('roles/:roleId')
  @ApiOperation({ summary: 'Edit role name and description' })
  async updateRole(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('roleId') rawRoleId: string,
    @Body() body: unknown
  ): Promise<RoleDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const roleId = validateInput(uuidSchema, rawRoleId);
    const data = validateInput(updateRoleSchema, body);
    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });
      const row = (
        await client.query<RoleDto>(
          `UPDATE sv_data.role
           SET name = COALESCE($3, name),
               description = COALESCE($4, description)
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, code, name, is_system`,
          [tenantId, roleId, data.name ?? null, data.description ?? null]
        )
      ).rows[0];
      if (!row) {
        throw new NotFoundException('Role not found');
      }
      return row;
    });
  }

  @Post('roles/:roleId/move')
  @ApiOperation({ summary: 'Move role to a new parent role (or root) with cycle protection' })
  async moveRole(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('roleId') rawRoleId: string,
    @Body() body: unknown
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const roleId = validateInput(uuidSchema, rawRoleId);
    const data = validateInput(moveRoleSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const roleExists = await client.query(
        `SELECT 1 FROM sv_data.role WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, roleId]
      );
      if (!roleExists.rowCount) {
        throw new NotFoundException('Role not found');
      }

      if (data.parentRoleId !== null) {
        if (data.parentRoleId === roleId) {
          throw new BadRequestException('Circular role hierarchy detected');
        }
        const parentExists = await client.query(
          `SELECT 1 FROM sv_data.role WHERE tenant_id = $1 AND id = $2`,
          [tenantId, data.parentRoleId]
        );
        if (!parentExists.rowCount) {
          throw new NotFoundException('Parent role not found');
        }

        const existingWithoutCurrent = (
          await client.query<{ parentRoleId: string; childRoleId: string }>(
            `SELECT parent_role_id AS "parentRoleId", child_role_id AS "childRoleId"
             FROM sv_data.role_hierarchy
             WHERE tenant_id = $1 AND child_role_id <> $2`,
            [tenantId, roleId]
          )
        ).rows;

        if (
          detectRoleHierarchyCycle(existingWithoutCurrent, {
            parentRoleId: data.parentRoleId,
            childRoleId: roleId
          })
        ) {
          throw new BadRequestException('Circular role hierarchy detected');
        }
      }

      await client.query(`DELETE FROM sv_data.role_hierarchy WHERE tenant_id = $1 AND child_role_id = $2`, [
        tenantId,
        roleId
      ]);
      if (data.parentRoleId !== null) {
        await client.query(
          `INSERT INTO sv_data.role_hierarchy (tenant_id, parent_role_id, child_role_id)
           VALUES ($1, $2, $3)`,
          [tenantId, data.parentRoleId, roleId]
        );
      }

      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'ROLE_HIERARCHY_MOVED', 'role', $3, $4)`,
        [tenantId, identity.id, roleId, JSON.stringify({ parentRoleId: data.parentRoleId })]
      );
      return { ok: true };
    });
  }

  @Delete('roles/:roleId')
  @ApiOperation({ summary: 'Delete an unassigned leaf non-system role' })
  async deleteRole(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('roleId') rawRoleId: string
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const roleId = validateInput(uuidSchema, rawRoleId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const role = (
        await client.query<{ is_system: boolean }>(
          `SELECT is_system FROM sv_data.role WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
          [tenantId, roleId]
        )
      ).rows[0];
      if (!role) {
        throw new NotFoundException('Role not found');
      }
      if (role.is_system) {
        throw new ConflictException('System roles cannot be deleted');
      }

      const childCount = await client.query(
        `SELECT 1 FROM sv_data.role_hierarchy WHERE tenant_id = $1 AND parent_role_id = $2 LIMIT 1`,
        [tenantId, roleId]
      );
      if (childCount.rowCount) {
        throw new ConflictException('Cannot delete a role that has subordinate child roles');
      }

      const assigned = await client.query(
        `SELECT 1 FROM sv_data.user_access_assignment WHERE tenant_id = $1 AND role_id = $2 LIMIT 1`,
        [tenantId, roleId]
      );
      if (assigned.rowCount) {
        throw new ConflictException('Cannot delete a role while users remain assigned to it');
      }

      await client.query(`DELETE FROM sv_data.role_hierarchy WHERE tenant_id = $1 AND child_role_id = $2`, [
        tenantId,
        roleId
      ]);
      await client.query(`DELETE FROM sv_data.role WHERE tenant_id = $1 AND id = $2`, [tenantId, roleId]);
      return { ok: true };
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
          `INSERT INTO sv_data.permission_set (tenant_id, code, name, description)
           VALUES ($1, $2, $3, $4)
           RETURNING id, code, name`,
          [tenantId, data.code, data.name, data.description ?? '']
        )
      ).rows[0]!;
    });
  }

  @Get('permission-sets/:setId')
  @ApiOperation({ summary: 'Get permission set details, permissions, and assigned users' })
  async getPermissionSet(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('setId') rawSetId: string
  ): Promise<PermissionSetDetailDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const setId = validateInput(uuidSchema, rawSetId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: false,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const ps = (
        await client.query<{ id: string; code: string; name: string; description: string; created_at: string }>(
          `SELECT id, code, name, description, created_at
           FROM sv_data.permission_set
           WHERE tenant_id = $1 AND id = $2`,
          [tenantId, setId]
        )
      ).rows[0];
      if (!ps) {
        throw new NotFoundException('Permission set not found');
      }

      const perms = await client.query<{ permission_code: string; allowed: boolean }>(
        `SELECT permission_code, allowed
         FROM sv_data.permission_set_permission
         WHERE tenant_id = $1 AND permission_set_id = $2
         ORDER BY permission_code`,
        [tenantId, setId]
      );
      const users = await client.query<{ user_id: string; email: string; display_name: string }>(
        `SELECT psa.user_id, COALESCE(u.email, '') AS email, COALESCE(u.display_name, '') AS display_name
         FROM sv_data.permission_set_assignment psa
         LEFT JOIN sv_auth.user u ON u.id = psa.user_id
         WHERE psa.tenant_id = $1 AND psa.permission_set_id = $2
         ORDER BY email`,
        [tenantId, setId]
      );

      return { ...ps, permissions: perms.rows, assignedUsers: users.rows };
    });
  }

  @Patch('permission-sets/:setId')
  @ApiOperation({ summary: 'Edit permission set name and description' })
  async updatePermissionSet(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('setId') rawSetId: string,
    @Body() body: unknown
  ): Promise<PermissionSetDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const setId = validateInput(uuidSchema, rawSetId);
    const data = validateInput(updatePermSetSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const updated = (
        await client.query<PermissionSetDto>(
          `UPDATE sv_data.permission_set
           SET name = COALESCE($3, name),
               description = COALESCE($4, description)
           WHERE tenant_id = $1 AND id = $2
           RETURNING id, code, name`,
          [tenantId, setId, data.name ?? null, data.description ?? null]
        )
      ).rows[0];
      if (!updated) {
        throw new NotFoundException('Permission set not found');
      }
      return updated;
    });
  }

  @Post('permission-sets/:setId/clone')
  @ApiOperation({ summary: 'Clone a permission set and all permission grants' })
  async clonePermissionSet(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('setId') rawSetId: string,
    @Body() body: unknown
  ): Promise<PermissionSetDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const sourceSetId = validateInput(uuidSchema, rawSetId);
    const data = validateInput(cloneSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const src = (
        await client.query<{ description: string }>(
          `SELECT description FROM sv_data.permission_set WHERE tenant_id = $1 AND id = $2`,
          [tenantId, sourceSetId]
        )
      ).rows[0];
      if (!src) {
        throw new NotFoundException('Source permission set not found');
      }

      const created = (
        await client.query<PermissionSetDto>(
          `INSERT INTO sv_data.permission_set (tenant_id, code, name, description)
           VALUES ($1, $2, $3, $4)
           RETURNING id, code, name`,
          [tenantId, data.code, data.name, data.description ?? src.description]
        )
      ).rows[0]!;

      await client.query(
        `INSERT INTO sv_data.permission_set_permission (tenant_id, permission_set_id, permission_code, allowed)
         SELECT tenant_id, $3, permission_code, allowed
         FROM sv_data.permission_set_permission
         WHERE tenant_id = $1 AND permission_set_id = $2`,
        [tenantId, sourceSetId, created.id]
      );
      return created;
    });
  }

  @Put('permission-sets/:setId/assign')
  @ApiOperation({ summary: 'Assign permission set to a tenant user (license-compatible, bounded delegation)' })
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
      const ctx = await verifyTenantContext(client, identity, tenantId, {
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

      const setPerms = (
        await client.query<{ permission_code: string; action: string | null }>(
          `SELECT psp.permission_code, p.action
           FROM sv_data.permission_set_permission psp
           LEFT JOIN sv_control.permission p ON p.code = psp.permission_code
           WHERE psp.tenant_id = $1 AND psp.permission_set_id = $2 AND psp.allowed = true`,
          [tenantId, setId]
        )
      ).rows;

      if (setPerms.length > 0 && ctx.role !== 'OWNER') {
        const requested = setPerms.map((r) => r.permission_code);
        if (
          !canDelegate({
            actorGrants: ctx.effectivePermissions,
            requestedGrants: requested,
            delegableGrants: ctx.effectivePermissions,
            hasSeat: true
          })
        ) {
          throw new ForbiddenException('Bounded delegation violation: permission set exceeds caller authority');
        }
      }

      const targetLic = (
        await client.query<{ is_read_only: boolean; max_permissions: number }>(
          `SELECT lt.is_read_only, lt.max_permissions
           FROM sv_control.license_assignment la
           JOIN sv_control.license_type lt ON lt.id = la.license_type_id
           WHERE la.tenant_id = $1 AND la.user_id = $2 AND la.status = 'ACTIVE'
             AND (la.expires_at IS NULL OR la.expires_at > now())
           LIMIT 1`,
          [tenantId, data.userId]
        )
      ).rows[0];
      if (targetLic) {
        if (targetLic.is_read_only && setPerms.some((p) => isWriteOrAdminPermission(p.permission_code, p.action ?? undefined))) {
          throw new BadRequestException('Read-only user license cannot receive write or administrative permission sets');
        }
        if (setPerms.length > targetLic.max_permissions) {
          throw new BadRequestException(
            `Permission set count (${setPerms.length}) exceeds user license maximum (${targetLic.max_permissions})`
          );
        }
      }

      await client.query(
        `INSERT INTO sv_data.permission_set_assignment (tenant_id, permission_set_id, user_id)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [tenantId, setId, data.userId]
      );
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'PERMISSION_SET_ASSIGNED', 'permission_set', $3, $4)`,
        [tenantId, identity.id, setId, JSON.stringify({ targetUserId: data.userId })]
      );
      return { ok: true };
    });
  }

  @Delete('permission-sets/:setId/assign/:userId')
  @ApiOperation({ summary: 'Remove a permission set assignment from a tenant user' })
  async unassignPermissionSet(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('setId') rawSetId: string,
    @Param('userId') rawUserId: string
  ): Promise<{ ok: boolean }> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const setId = validateInput(uuidSchema, rawSetId);
    const targetUserId = validateInput(uuidSchema, rawUserId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      await client.query(
        `DELETE FROM sv_data.permission_set_assignment
         WHERE tenant_id = $1 AND permission_set_id = $2 AND user_id = $3`,
        [tenantId, setId, targetUserId]
      );
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'PERMISSION_SET_UNASSIGNED', 'permission_set', $3, $4)`,
        [tenantId, identity.id, setId, JSON.stringify({ targetUserId })]
      );
      return { ok: true };
    });
  }

  @Put('permission-sets/:setId/permissions')
  @ApiOperation({ summary: 'Set object/action permissions on a permission set (bounded delegation + license compatibility)' })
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
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        write: true,
        admin: true,
        requiredPermission: 'admin.access',
        declaredChannel: extractDeclaredChannel(req)
      });

      const allowedRequested = data.permissions.filter((p) => p.allowed).map((p) => p.code);
      if (allowedRequested.length > 0 && ctx.role !== 'OWNER') {
        if (
          !canDelegate({
            actorGrants: ctx.effectivePermissions,
            requestedGrants: allowedRequested,
            delegableGrants: ctx.effectivePermissions,
            hasSeat: true
          })
        ) {
          throw new ForbiddenException('Bounded delegation violation: cannot grant permissions caller does not hold');
        }
      }

      if (allowedRequested.length > 0) {
        const assignedCompat = (
          await client.query<{ is_read_only: boolean; max_permissions: number }>(
            `SELECT lt.is_read_only, lt.max_permissions
             FROM sv_data.permission_set_assignment psa
             JOIN sv_control.license_assignment la
               ON la.tenant_id = psa.tenant_id AND la.user_id = psa.user_id AND la.status = 'ACTIVE'
             JOIN sv_control.license_type lt ON lt.id = la.license_type_id
             WHERE psa.tenant_id = $1 AND psa.permission_set_id = $2`,
            [tenantId, setId]
          )
        ).rows;
        for (const row of assignedCompat) {
          if (row.is_read_only && allowedRequested.some((code) => isWriteOrAdminPermission(code))) {
            throw new BadRequestException('Permission set has a read-only licensed assignee and cannot grant write permissions');
          }
          if (new Set(allowedRequested).size > row.max_permissions) {
            throw new BadRequestException(`Permission count exceeds assigned license maximum (${row.max_permissions})`);
          }
        }
      }

      for (const perm of data.permissions) {
        await client.query(
          `INSERT INTO sv_data.permission_set_permission (tenant_id, permission_set_id, permission_code, allowed)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (tenant_id, permission_set_id, permission_code)
           DO UPDATE SET allowed = excluded.allowed`,
          [tenantId, setId, perm.code, perm.allowed]
        );
      }
      await client.query(
        `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
         VALUES ($1, $2, 'PERMISSION_SET_PERMISSIONS_UPDATED', 'permission_set', $3, $4)`,
        [tenantId, identity.id, setId, JSON.stringify({ updatedCount: data.permissions.length })]
      );
      return { ok: true };
    });
  }
}
