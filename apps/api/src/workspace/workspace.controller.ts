import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Patch,
  Post,
  Put,
  Query,
  Req
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type {
  BusinessApplicationDto,
  DashboardDefinitionDto,
  DashboardExecutionResultDto,
  TenantBrandingDto,
  UniversalSearchGroupResultDto,
  WorkspacePreferenceDto
} from '@sv/shared-types';
import type { Request } from 'express';
import { z } from 'zod';
import { AuthService } from '../auth/auth.service.js';
import { extractDeclaredChannel, verifyTenantContext } from '../common/tenant-guard.helper.js';
import { uuidSchema, validateInput } from '../common/validation.js';
import { DatabaseService } from '../database/database.service.js';
import { WorkspaceService } from './workspace.service.js';

const apiNameRegex = /^[a-z][a-z0-9_]{1,63}$/;
const iconEnum = z.enum([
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
]);

const navItemSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    kind: z.enum(['STANDARD', 'CUSTOM_OBJECT', 'DASHBOARD', 'APPROVALS', 'SETUP']),
    route: z.string().trim().min(1).max(160),
    label: z.string().trim().min(1).max(120),
    objectApiName: z.string().regex(apiNameRegex).optional(),
    dashboardId: z.uuid().optional()
  })
  .strict();

const createAppSchema = z
  .object({
    apiName: z.string().regex(apiNameRegex),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(500).optional(),
    iconKey: iconEnum.optional(),
    defaultRoute: z.string().trim().min(1).max(160).optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
    navItems: z.array(navItemSchema).min(1).max(40),
    allowedProfileIds: z.array(z.uuid()).max(50).optional()
  })
  .strict();

const updateAppSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    description: z.string().trim().max(500).optional(),
    iconKey: iconEnum.optional(),
    defaultRoute: z.string().trim().min(1).max(160).optional(),
    sortOrder: z.number().int().min(0).max(10000).optional(),
    navItems: z.array(navItemSchema).min(1).max(40).optional(),
    allowedProfileIds: z.array(z.uuid()).max(50).optional(),
    active: z.boolean().optional()
  })
  .strict();

const publishAppSchema = z
  .object({
    activate: z.boolean().optional()
  })
  .strict();

const cloneAppSchema = z
  .object({
    apiName: z.string().regex(apiNameRegex),
    name: z.string().trim().min(1).max(120)
  })
  .strict();

const filterSchema = z
  .object({
    field: z.string().regex(/^[a-zA-Z0-9_]{1,64}$/),
    operator: z.enum(['EQUALS', 'NOT_EQUALS', 'CONTAINS', 'GT', 'LT', 'GTE', 'LTE']),
    value: z.union([z.string().max(240), z.number().finite(), z.boolean()])
  })
  .strict();

const widgetSchema = z
  .object({
    id: z.string().trim().min(1).max(64),
    type: z.enum([
      'KPI',
      'TABLE',
      'BAR',
      'LINE',
      'PIE',
      'RECENT_RECORDS',
      'PENDING_APPROVALS',
      'ASSIGNED_TASKS',
      'WORKFLOW_SUMMARY'
    ]),
    title: z.string().trim().min(1).max(120),
    colSpan: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    objectApiName: z.string().regex(apiNameRegex).optional(),
    metric: z.enum(['COUNT', 'SUM', 'AVG']).optional(),
    valueField: z.string().regex(apiNameRegex).optional(),
    groupByField: z.string().regex(apiNameRegex).optional(),
    filters: z.array(filterSchema).max(10).optional(),
    limit: z.number().int().min(1).max(50).optional()
  })
  .strict();

const createDashboardSchema = z
  .object({
    apiName: z.string().regex(apiNameRegex),
    name: z.string().trim().min(1).max(120),
    description: z.string().trim().max(400).optional(),
    visibility: z.enum(['PERSONAL', 'SHARED']).optional(),
    allowedProfileIds: z.array(z.uuid()).max(50).optional(),
    widgets: z.array(widgetSchema).max(24),
    defaultFilters: z.record(z.string(), z.unknown()).optional()
  })
  .strict();

const updateDashboardSchema = createDashboardSchema
  .omit({ apiName: true, visibility: true })
  .partial()
  .strict();

const executeDashboardSchema = z
  .object({
    previewDraft: z.boolean().optional(),
    organizationId: z.uuid().nullable().optional(),
    branchId: z.uuid().nullable().optional()
  })
  .strict();

const brandingSchema = z
  .object({
    appDisplayName: z.string().trim().min(1).max(120).nullable().optional(),
    logoUrl: z.string().max(360_000).nullable().optional(),
    primaryColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    defaultTheme: z.enum(['light', 'dark']).optional(),
    defaultDensity: z.enum(['comfortable', 'compact']).optional(),
    defaultDashboardId: z.uuid().nullable().optional()
  })
  .strict();

const workspaceTabSchema = z
  .object({
    id: z.string().trim().min(1).max(120),
    kind: z.enum(['MODULE', 'CUSTOM_OBJECT', 'RECORD', 'DASHBOARD', 'APPROVALS', 'SETUP']),
    route: z.string().trim().min(1).max(180),
    title: z.string().trim().min(1).max(140),
    objectApiName: z.string().regex(apiNameRegex).optional(),
    recordId: z.uuid().optional(),
    pinned: z.boolean().optional()
  })
  .strict();

const preferencesSchema = z
  .object({
    defaultAppId: z.uuid().nullable().optional(),
    defaultDashboardId: z.uuid().nullable().optional(),
    favouriteAppIds: z.array(z.uuid()).max(40).optional(),
    favouriteRoutes: z.array(z.string().trim().min(1).max(160)).max(40).optional(),
    recentRoutes: z.array(z.string().trim().min(1).max(160)).max(30).optional(),
    recentRecords: z
      .array(
        z
          .object({
            objectApiName: z.string().regex(apiNameRegex),
            recordId: z.uuid(),
            title: z.string().trim().min(1).max(160),
            visitedAt: z.string().trim().min(1).max(64)
          })
          .strict()
      )
      .max(25)
      .optional(),
    recentSearches: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
    savedNavJson: z
      .object({
        collapsedGroups: z.array(z.string().max(80)).max(30).optional(),
        sidebarCollapsed: z.boolean().optional()
      })
      .strict()
      .optional(),
    openTabsJson: z.array(workspaceTabSchema).max(20).optional(),
    tableColumnsJson: z.record(z.string().max(80), z.array(z.string().max(80)).max(40)).optional(),
    theme: z.enum(['light', 'dark']).optional(),
    density: z.enum(['comfortable', 'compact']).optional(),
    uiMode: z.enum(['CLASSIC', 'MODERN']).optional()
  })
  .strict();

@ApiTags('M09 Application & Workspace Customization')
@ApiBearerAuth()
@Controller('v1/tenants/:id/workspace')
export class WorkspaceController {
  constructor(
    @Inject(AuthService) private readonly authService: AuthService,
    @Inject(DatabaseService) private readonly databaseService: DatabaseService,
    @Inject(WorkspaceService) private readonly workspaceService: WorkspaceService
  ) {}

  @Get('apps')
  @ApiOperation({ summary: 'List business applications visible to the current user or drafts for admins' })
  async listApps(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('includeDrafts') rawIncludeDrafts?: string
  ): Promise<BusinessApplicationDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const includeDrafts = rawIncludeDrafts === 'true';

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(
        client,
        identity,
        tenantId,
        includeDrafts
          ? {
              category: 'CORE_ADMIN',
              requiredPermission: 'admin.apps',
              write: false,
              admin: true,
              declaredChannel: extractDeclaredChannel(req)
            }
          : {
              category: 'CORE_TENANT',
              requiredPermission: 'core.context.read',
              write: false,
              admin: false,
              declaredChannel: extractDeclaredChannel(req)
            }
      );
      return this.workspaceService.listApps(client, tenantId, ctx, includeDrafts);
    });
  }

  @Post('apps/seed-starter')
  @ApiOperation({ summary: 'Provision starter RDMS business applications (requires admin.apps + MFA)' })
  async seedStarterApps(@Req() req: Request, @Param('id') rawId: string): Promise<BusinessApplicationDto[]> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        requiredPermission: 'admin.apps',
        write: true,
        admin: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.workspaceService.seedStarterApps(client, tenantId, ctx);
    });
  }

  @Post('apps')
  @ApiOperation({ summary: 'Create a custom business application (requires admin.apps + MFA)' })
  async createApp(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<BusinessApplicationDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createAppSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        requiredPermission: 'admin.apps',
        write: true,
        admin: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.workspaceService.createApp(client, tenantId, ctx, data);
    });
  }

  @Patch('apps/:appId')
  @ApiOperation({ summary: 'Update draft or status of a business application (requires admin.apps + MFA)' })
  async updateApp(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('appId') rawAppId: string,
    @Body() body: unknown
  ): Promise<BusinessApplicationDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const appId = validateInput(uuidSchema, rawAppId);
    const data = validateInput(updateAppSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        requiredPermission: 'admin.apps',
        write: true,
        admin: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.workspaceService.updateApp(client, tenantId, ctx, appId, data);
    });
  }

  @Post('apps/:appId/publish')
  @ApiOperation({ summary: 'Publish a business application snapshot (requires admin.apps + MFA)' })
  async publishApp(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('appId') rawAppId: string,
    @Body() body: unknown
  ): Promise<BusinessApplicationDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const appId = validateInput(uuidSchema, rawAppId);
    const data = validateInput(publishAppSchema, body ?? {});

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        requiredPermission: 'admin.apps',
        write: true,
        admin: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.workspaceService.publishApp(client, tenantId, ctx, appId, data.activate ?? true);
    });
  }

  @Post('apps/:appId/clone')
  @ApiOperation({ summary: 'Clone an existing business application into a new draft (requires admin.apps + MFA)' })
  async cloneApp(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('appId') rawAppId: string,
    @Body() body: unknown
  ): Promise<BusinessApplicationDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const appId = validateInput(uuidSchema, rawAppId);
    const data = validateInput(cloneAppSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        requiredPermission: 'admin.apps',
        write: true,
        admin: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.workspaceService.cloneApp(client, tenantId, ctx, appId, data.apiName, data.name);
    });
  }

  @Get('dashboards')
  @ApiOperation({ summary: 'List personal and authorized shared dashboards for the current user' })
  async listDashboards(@Req() req: Request, @Param('id') rawId: string): Promise<DashboardDefinitionDto[]> {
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
      return this.workspaceService.listDashboards(client, tenantId, ctx);
    });
  }

  @Post('dashboards')
  @ApiOperation({ summary: 'Create a personal or shared dashboard (shared dashboards require admin.apps + MFA)' })
  async createDashboard(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<DashboardDefinitionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(createDashboardSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(
        client,
        identity,
        tenantId,
        data.visibility === 'SHARED'
          ? {
              category: 'CORE_ADMIN',
              requiredPermission: 'admin.apps',
              write: true,
              admin: true,
              declaredChannel: extractDeclaredChannel(req)
            }
          : {
              category: 'CORE_TENANT',
              requiredPermission: 'core.preference.write',
              write: true,
              admin: false,
              declaredChannel: extractDeclaredChannel(req)
            }
      );
      return this.workspaceService.createDashboard(client, tenantId, ctx, data);
    });
  }

  @Patch('dashboards/:dashboardId')
  @ApiOperation({ summary: 'Update a dashboard configuration (shared dashboards enforce admin.apps + MFA)' })
  async updateDashboard(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('dashboardId') rawDashId: string,
    @Body() body: unknown
  ): Promise<DashboardDefinitionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const dashboardId = validateInput(uuidSchema, rawDashId);
    const data = validateInput(updateDashboardSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      let ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.preference.write',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const target = (
        await client.query<{ visibility: 'PERSONAL' | 'SHARED' }>(
          `SELECT visibility FROM sv_data.dashboard_definition WHERE tenant_id = $1 AND id = $2`,
          [tenantId, dashboardId]
        )
      ).rows[0];
      if (target?.visibility === 'SHARED') {
        ctx = await verifyTenantContext(client, identity, tenantId, {
          category: 'CORE_ADMIN',
          requiredPermission: 'admin.apps',
          write: true,
          admin: true,
          declaredChannel: extractDeclaredChannel(req)
        });
      }
      return this.workspaceService.updateDashboard(client, tenantId, ctx, dashboardId, data);
    });
  }

  @Post('dashboards/:dashboardId/publish')
  @ApiOperation({ summary: 'Publish a dashboard definition (shared dashboards enforce admin.apps + MFA)' })
  async publishDashboard(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('dashboardId') rawDashId: string
  ): Promise<DashboardDefinitionDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const dashboardId = validateInput(uuidSchema, rawDashId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      let ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.preference.write',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      const target = (
        await client.query<{ visibility: 'PERSONAL' | 'SHARED' }>(
          `SELECT visibility FROM sv_data.dashboard_definition WHERE tenant_id = $1 AND id = $2`,
          [tenantId, dashboardId]
        )
      ).rows[0];
      if (target?.visibility === 'SHARED') {
        ctx = await verifyTenantContext(client, identity, tenantId, {
          category: 'CORE_ADMIN',
          requiredPermission: 'admin.apps',
          write: true,
          admin: true,
          declaredChannel: extractDeclaredChannel(req)
        });
      }
      return this.workspaceService.publishDashboard(client, tenantId, ctx, dashboardId);
    });
  }

  @Post('dashboards/:dashboardId/execute')
  @HttpCode(200)
  @ApiOperation({ summary: 'Execute live permission- and scope-enforced widgets for a dashboard' })
  async executeDashboard(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('dashboardId') rawDashId: string,
    @Body() body: unknown
  ): Promise<DashboardExecutionResultDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const dashboardId = validateInput(uuidSchema, rawDashId);
    const data = validateInput(executeDashboardSchema, body ?? {});

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req),
        targetOrganizationId: data.organizationId ?? null,
        targetBranchId: data.branchId ?? null
      });
      return this.workspaceService.executeDashboard(client, tenantId, ctx, dashboardId, data);
    });
  }

  @Get('search')
  @ApiOperation({ summary: 'Permission-, FLS-, and scope-aware universal workspace search' })
  async universalSearch(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Query('q') q?: string,
    @Query('limit') rawLimit?: string
  ): Promise<UniversalSearchGroupResultDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const limit = rawLimit ? Math.min(Math.max(Number(rawLimit) || 6, 1), 15) : 6;

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.workspaceService.universalSearch(client, tenantId, ctx, typeof q === 'string' ? q : '', limit);
    });
  }

  @Get('branding')
  @ApiOperation({ summary: 'Fetch validated tenant branding and workspace defaults' })
  async getBranding(@Req() req: Request, @Param('id') rawId: string): Promise<TenantBrandingDto> {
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
      return this.workspaceService.getBranding(client, tenantId);
    });
  }

  @Put('branding')
  @ApiOperation({ summary: 'Update tenant branding, validated logo, and theme defaults (requires admin.apps + MFA)' })
  async updateBranding(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<TenantBrandingDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(brandingSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_ADMIN',
        requiredPermission: 'admin.apps',
        write: true,
        admin: true,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.workspaceService.updateBranding(client, tenantId, ctx, data);
    });
  }

  @Get('preferences')
  @ApiOperation({ summary: 'Load user- and tenant-scoped workspace personalization preferences' })
  async getPreferences(@Req() req: Request, @Param('id') rawId: string): Promise<WorkspacePreferenceDto> {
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
      return this.workspaceService.getPreferences(client, tenantId, ctx);
    });
  }

  @Patch('preferences')
  @ApiOperation({ summary: 'Update user- and tenant-scoped workspace preferences and open tab descriptors' })
  async updatePreferences(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Body() body: unknown
  ): Promise<WorkspacePreferenceDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const data = validateInput(preferencesSchema, body);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.preference.write',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.workspaceService.updatePreferences(client, tenantId, ctx, data);
    });
  }

  @Post('preferences/reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reset personal workspace preferences to tenant branding defaults' })
  async resetPreferences(@Req() req: Request, @Param('id') rawId: string): Promise<WorkspacePreferenceDto> {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.preference.write',
        write: true,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.workspaceService.resetPreferences(client, tenantId, ctx);
    });
  }

  @Get('records/:objectApiName/:recordId/insights')
  @ApiOperation({ summary: 'Fetch permission-filtered related lists, approvals, tasks, and workflow history for a record' })
  async getRecordInsights(
    @Req() req: Request,
    @Param('id') rawId: string,
    @Param('objectApiName') rawObjectApiName: string,
    @Param('recordId') rawRecordId: string
  ) {
    const identity = await this.authService.verifyRequest(req);
    const tenantId = validateInput(uuidSchema, rawId);
    const objectApiName = validateInput(z.string().regex(apiNameRegex), rawObjectApiName);
    const recordId = validateInput(uuidSchema, rawRecordId);

    return this.databaseService.withTenant(identity.id, tenantId, async (client) => {
      const ctx = await verifyTenantContext(client, identity, tenantId, {
        category: 'CORE_TENANT',
        requiredPermission: 'core.context.read',
        write: false,
        admin: false,
        declaredChannel: extractDeclaredChannel(req)
      });
      return this.workspaceService.getRecordInsights(client, tenantId, ctx, objectApiName, recordId);
    });
  }
}
