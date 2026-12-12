import { salesCatalog, type SalesKind } from '../sales/sales.schemas.js';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException
} from '@nestjs/common';
import {
  DEFAULT_BRANDING,
  type AppNavItemDto,
  type BusinessApplicationDto,
  type DashboardDefinitionDto,
  type DashboardExecutionResultDto,
  type DashboardWidgetDto,
  type DashboardWidgetResultDto,
  type TabIconKey,
  type TenantBrandingDto,
  type UniversalSearchGroupResultDto,
  type WorkspaceDensity,
  type WorkspacePreferenceDto,
  type WorkspaceTabDescriptorDto,
  type WorkspaceTheme
} from '@sv/shared-types';
import type { PoolClient } from 'pg';
import type { VerifiedTenantContext } from '../common/tenant-guard.helper.js';
import { StandardObjectAdapterService } from '../master-data/standard-object-adapter.service.js';
import { purchaseCatalog, purchaseKindForObject } from '../purchase/purchase-catalog.js';
import { purchaseKinds, type PurchaseKind } from '../purchase/purchase.schemas.js';
import { DynamicRecordsService } from '../customization/dynamic-records.service.js';

const STARTER_APPS: Array<{
  apiName: string;
  name: string;
  description: string;
  iconKey: TabIconKey;
  defaultRoute: string;
  sortOrder: number;
  navItems: AppNavItemDto[];
}> = [
  {
    apiName: 'retail_management',
    name: 'Retail Management',
    description: 'Counter sales, customer directory, product catalog & tax overview.',
    iconKey: 'tag',
    defaultRoute: 'dashboard',
    sortOrder: 10,
    navItems: [
      { id: 'n_dash', kind: 'STANDARD', route: 'dashboard', label: 'Dashboard' },
      { id: 'n_cust', kind: 'STANDARD', route: 'customers', label: 'Customers' },
      { id: 'n_prod', kind: 'STANDARD', route: 'products', label: 'Products' },
      { id: 'n_so', kind: 'STANDARD', route: 'sales-orders', label: 'Sales Orders' },
      { id: 'n_si', kind: 'STANDARD', route: 'sales-invoices', label: 'Sales Invoices' },
      {
        id: 'n_delivery',
        kind: 'STANDARD',
        route: 'sales-delivery',
        label: 'Delivery and Dispatch'
      },
      { id: 'n_pos', kind: 'STANDARD', route: 'sales-pos', label: 'POS Billing' },
      { id: 'n_returns', kind: 'STANDARD', route: 'sales-returns', label: 'Sales Returns' },
      { id: 'n_app', kind: 'APPROVALS', route: 'approvals', label: 'My Approvals & Tasks' }
    ]
  },
  {
    apiName: 'distribution_management',
    name: 'Distribution Management',
    description: 'Wholesale distribution routes, multi-warehouse stock & order dispatch.',
    iconKey: 'truck',
    defaultRoute: 'dashboard',
    sortOrder: 20,
    navItems: [
      { id: 'n_dash', kind: 'STANDARD', route: 'dashboard', label: 'Dashboard' },
      { id: 'n_cust', kind: 'STANDARD', route: 'customers', label: 'Customers' },
      { id: 'n_sup', kind: 'STANDARD', route: 'suppliers', label: 'Suppliers' },
      { id: 'n_st', kind: 'STANDARD', route: 'stock-transfers', label: 'Stock Transfers' },
      { id: 'n_wm', kind: 'STANDARD', route: 'warehouse-management', label: 'Warehouses' },
      { id: 'n_dt', kind: 'STANDARD', route: 'distribution-territories', label: 'Territories' },
      { id: 'n_dr', kind: 'STANDARD', route: 'distribution-routes', label: 'Routes & Beats' },
      { id: 'n_do', kind: 'STANDARD', route: 'distribution-orders', label: 'Secondary Orders' },
      { id: 'n_dc', kind: 'STANDARD', route: 'distribution-collections', label: 'Collections' },
      { id: 'n_app', kind: 'APPROVALS', route: 'approvals', label: 'My Approvals & Tasks' }
    ]
  },
  {
    apiName: 'sales_management',
    name: 'Sales Management',
    description: 'Price lists, customer orders, returns & credit adjustments.',
    iconKey: 'briefcase',
    defaultRoute: 'dashboard',
    sortOrder: 30,
    navItems: [
      { id: 'n_dash', kind: 'STANDARD', route: 'dashboard', label: 'Dashboard' },
      { id: 'n_pl', kind: 'STANDARD', route: 'price-lists', label: 'Price Lists' },
      { id: 'n_so', kind: 'STANDARD', route: 'sales-orders', label: 'Sales Orders' },
      { id: 'n_si', kind: 'STANDARD', route: 'sales-invoices', label: 'Sales Invoices' },
      {
        id: 'n_delivery',
        kind: 'STANDARD',
        route: 'sales-delivery',
        label: 'Delivery and Dispatch'
      },
      { id: 'n_pos', kind: 'STANDARD', route: 'sales-pos', label: 'POS Billing' },
      { id: 'n_returns', kind: 'STANDARD', route: 'sales-returns', label: 'Sales Returns' },
      { id: 'n_cn', kind: 'STANDARD', route: 'credit-notes', label: 'Credit Notes' },
      { id: 'n_app', kind: 'APPROVALS', route: 'approvals', label: 'My Approvals & Tasks' }
    ]
  },
  {
    apiName: 'inventory_management',
    name: 'Inventory Management',
    description: 'Warehouse inventory controls, adjustments, transfers & ledger.',
    iconKey: 'box',
    defaultRoute: 'dashboard',
    sortOrder: 40,
    navItems: [
      { id: 'n_dash', kind: 'STANDARD', route: 'dashboard', label: 'Dashboard' },
      { id: 'n_sov', kind: 'STANDARD', route: 'stock-overview', label: 'Stock Overview' },
      { id: 'n_sl', kind: 'STANDARD', route: 'stock-ledger', label: 'Stock Ledger' },
      { id: 'n_sa', kind: 'STANDARD', route: 'stock-adjustments', label: 'Stock Adjustments' },
      { id: 'n_st', kind: 'STANDARD', route: 'stock-transfers', label: 'Stock Transfers' }
    ]
  },
  {
    apiName: 'purchase_management',
    name: 'Purchase Management',
    description: 'Purchase orders, goods receipts, matching and supplier returns.',
    iconKey: 'briefcase',
    defaultRoute: 'purchase-dashboard',
    sortOrder: 45,
    navItems: [
      { id: 'n_pd', kind: 'STANDARD', route: 'purchase-dashboard', label: 'Purchase Dashboard' },
      { id: 'n_po', kind: 'STANDARD', route: 'purchase-orders', label: 'Purchase Orders' },
      { id: 'n_grn', kind: 'STANDARD', route: 'purchase-receipts', label: 'Goods Receipts' },
      { id: 'n_pi', kind: 'STANDARD', route: 'purchase-invoices', label: 'Purchase Invoices' },
      { id: 'n_pr', kind: 'STANDARD', route: 'purchase-returns', label: 'Purchase Returns' },
      { id: 'n_pdn', kind: 'STANDARD', route: 'debit-notes', label: 'Supplier Debit Notes' }
    ]
  },
  {
    apiName: 'accounting_management',
    name: 'Accounting',
    description: 'Ledgers, banking, receipts, payments & outstanding balances.',
    iconKey: 'file',
    defaultRoute: 'dashboard',
    sortOrder: 50,
    navItems: [
      { id: 'n_dash', kind: 'STANDARD', route: 'dashboard', label: 'Dashboard' },
      { id: 'n_cl', kind: 'STANDARD', route: 'customer-ledger', label: 'Customer Ledger' },
      { id: 'n_sl', kind: 'STANDARD', route: 'supplier-ledger', label: 'Supplier Ledger' },
      { id: 'n_bk', kind: 'STANDARD', route: 'banking', label: 'Banking' },
      { id: 'n_ob', kind: 'STANDARD', route: 'outstanding', label: 'Outstanding Balances' }
    ]
  },
  {
    apiName: 'service_management',
    name: 'Service Management',
    description: 'Service tickets, SLAs, escalations, tasks & approval queues.',
    iconKey: 'wrench',
    defaultRoute: 'approvals',
    sortOrder: 60,
    navItems: [
      { id: 'n_dash', kind: 'STANDARD', route: 'dashboard', label: 'Dashboard' },
      { id: 'n_app', kind: 'APPROVALS', route: 'approvals', label: 'My Approvals & Tasks' }
    ]
  }
];

const SETUP_SEARCH_ITEMS = [
  { sectionId: 'home', title: 'Setup Home', summary: 'Quick Find and administration shortcuts' },
  { sectionId: 'users', title: 'User Management', summary: 'Users, invitations, licenses & roles' },
  { sectionId: 'roles', title: 'Roles & Hierarchy', summary: 'Expandable reporting role tree' },
  { sectionId: 'profiles', title: 'Profiles', summary: 'Object, module & field-level permissions' },
  {
    sectionId: 'permission-sets',
    title: 'Permission Sets',
    summary: 'Bounded permission delegation'
  },
  {
    sectionId: 'effective-access',
    title: 'Effective Access Inspector',
    summary: 'Live authorization debugger'
  },
  {
    sectionId: 'company',
    title: 'Company & Organization Settings',
    summary: 'GSTIN, orgs, branches & warehouses'
  },
  {
    sectionId: 'security',
    title: 'Security Center & Audit',
    summary: 'Sessions, MFA & immutable audit logs'
  },
  {
    sectionId: 'subscription',
    title: 'Subscription & Licensing',
    summary: 'Plans, quotas & upgrade requests'
  },
  {
    sectionId: 'object-manager',
    title: 'Object Manager',
    summary: 'Standard & custom objects and fields'
  },
  {
    sectionId: 'page-layouts',
    title: 'Page Layout Builder',
    summary: 'Layouts, highlights & quick actions'
  },
  {
    sectionId: 'record-types-rules',
    title: 'Record Types & Rules',
    summary: 'Record types & AST validation rules'
  },
  {
    sectionId: 'workflows',
    title: 'Workflows & Flow Builder',
    summary: 'Visual no-code flows & worker execution'
  },
  {
    sectionId: 'approvals',
    title: 'Approval Processes',
    summary: 'Sequential approval chains & locking'
  },
  {
    sectionId: 'app-manager',
    title: 'Application Manager',
    summary: 'Configurable business applications'
  },
  {
    sectionId: 'branding',
    title: 'Branding & Theme Settings',
    summary: 'Tenant logo, brand colors & defaults'
  }
];

const STANDARD_SEARCH_ROUTES = [
  { route: 'dashboard', label: 'Executive Dashboard', category: 'Workspace' },
  { route: 'approvals', label: 'My Approvals & Tasks', category: 'Workspace' },
  { route: 'products', label: 'Products', category: 'Master Data' },
  { route: 'categories', label: 'Product Categories', category: 'Master Data' },
  { route: 'brands', label: 'Brands', category: 'Master Data' },
  { route: 'units', label: 'Units of Measure', category: 'Master Data' },
  { route: 'customers', label: 'Customers', category: 'Master Data' },
  { route: 'suppliers', label: 'Suppliers', category: 'Master Data' },
  { route: 'price-lists', label: 'Price Lists', category: 'Master Data' },
  { route: 'tax', label: 'Tax Configuration', category: 'Master Data' },
  { route: 'sales-orders', label: 'Sales Orders', category: 'Sales Management' },
  { route: 'sales-invoices', label: 'Sales Invoices', category: 'Sales Management' },
  { route: 'sales-dashboard', label: 'Sales Dashboard', category: 'Sales Management' },
  { route: 'sales-delivery', label: 'Delivery and Dispatch', category: 'Sales Management' },
  { route: 'sales-pos', label: 'POS Billing', category: 'Sales Management' },
  { route: 'sales-held', label: 'Held Carts', category: 'Sales Management' },
  { route: 'sales-sessions', label: 'POS Sessions', category: 'Sales Management' },
  { route: 'purchase-dashboard', label: 'Purchase Dashboard', category: 'Purchase Management' },
  { route: 'purchase-receipts', label: 'Goods Receipts', category: 'Purchase Management' },
  { route: 'purchase-invoices', label: 'Purchase Invoices', category: 'Purchase Management' },
  { route: 'purchase-returns', label: 'Purchase Returns', category: 'Purchase Management' },
  { route: 'debit-notes', label: 'Supplier Debit Notes', category: 'Purchase Management' },
  { route: 'purchase-orders', label: 'Purchase Orders', category: 'Purchase Management' },
  { route: 'stock-overview', label: 'Stock Overview', category: 'Inventory' },
  { route: 'stock-ledger', label: 'Stock Ledger', category: 'Inventory' },
  { route: 'stock-adjustments', label: 'Stock Adjustments', category: 'Inventory' },
  { route: 'stock-transfers', label: 'Stock Transfers', category: 'Inventory' },
  { route: 'warehouse-management', label: 'Warehouse Management', category: 'Inventory' },
  { route: 'customer-ledger', label: 'Customer Ledger', category: 'Accounting' },
  { route: 'reports', label: 'Business Reports', category: 'Reports' }
];

export function validateTenantLogoValue(logoUrl: string | null | undefined): string | null {
  if (logoUrl === undefined || logoUrl === null || logoUrl.trim() === '') {
    return null;
  }
  const trimmed = logoUrl.trim();
  if (/data:image\/svg|javascript:|<script/i.test(trimmed)) {
    throw new BadRequestException('SVG scripts and unsafe URIs are prohibited for tenant logos');
  }
  if (/^data:image\/(png|jpeg|jpg|webp);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
    if (trimmed.length > 350_000) {
      throw new BadRequestException('Logo image exceeds maximum allowed size (256 KB)');
    }
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:') {
      throw new BadRequestException('External company logo URL must use HTTPS');
    }
    if (trimmed.length > 512) {
      throw new BadRequestException('Logo URL exceeds maximum length');
    }
    return trimmed;
  } catch (err) {
    if (err instanceof BadRequestException) throw err;
    throw new BadRequestException('Logo must be an HTTPS URL or validated PNG/JPEG/WebP data URI');
  }
}

@Injectable()
export class WorkspaceService {
  constructor(
    @Inject(DynamicRecordsService) private readonly recordsService: DynamicRecordsService,
    @Inject(StandardObjectAdapterService)
    private readonly standardObjects: StandardObjectAdapterService
  ) {}

  private async getUserProfileId(
    client: PoolClient,
    tenantId: string,
    userId: string
  ): Promise<string | null> {
    const row = (
      await client.query<{ profile_id: string | null }>(
        `SELECT profile_id FROM sv_data.user_access_assignment WHERE tenant_id = $1 AND user_id = $2`,
        [tenantId, userId]
      )
    ).rows[0];
    return row?.profile_id ?? null;
  }

  private isProfileAuthorized(
    ctx: VerifiedTenantContext,
    userProfileId: string | null,
    allowedProfileIds: string[] | null | undefined
  ): boolean {
    if (ctx.role === 'OWNER' || ctx.role === 'ADMIN') return true;
    const list = allowedProfileIds ?? [];
    if (list.length === 0) return true;
    return userProfileId !== null && list.includes(userProfileId);
  }

  // ---------------- Application Manager ----------------

  async listApps(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    includeDrafts = false
  ): Promise<BusinessApplicationDto[]> {
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    const userProfileId = await this.getUserProfileId(client, tenantId, ctx.userId);
    const rows = (
      await client.query<BusinessApplicationDto>(
        `SELECT id, tenant_id, api_name, name, description, icon_key, default_route,
                sort_order, active, status, published_version, nav_items_json,
                allowed_profile_ids, published_config_json, created_at, updated_at
         FROM sv_data.business_application
         WHERE tenant_id = $1
           AND ($2::boolean OR (active = true AND status = 'PUBLISHED'))
         ORDER BY sort_order ASC, name ASC`,
        [tenantId, isAdmin && includeDrafts]
      )
    ).rows;

    return rows.filter((app) => {
      if (isAdmin && includeDrafts) return true;
      const effectiveProfiles =
        app.published_config_json?.allowedProfileIds ?? app.allowed_profile_ids;
      return this.isProfileAuthorized(ctx, userProfileId, effectiveProfiles);
    });
  }

  async seedStarterApps(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext
  ): Promise<BusinessApplicationDto[]> {
    const customTabs = (
      await client.query<{ object_api_name: string; label: string }>(
        `SELECT co.api_name AS object_api_name, ct.label
         FROM sv_data.custom_tab_definition ct
         JOIN sv_data.custom_object_definition co ON co.tenant_id = ct.tenant_id AND co.id = ct.object_id
         WHERE ct.tenant_id = $1 AND ct.active = true AND co.status = 'PUBLISHED'
         ORDER BY ct.sort_order ASC`,
        [tenantId]
      )
    ).rows;

    for (const tpl of STARTER_APPS) {
      const navItems = [...tpl.navItems];
      if (tpl.apiName === 'service_management') {
        for (const tab of customTabs) {
          if (!navItems.some((n) => n.objectApiName === tab.object_api_name)) {
            navItems.push({
              id: `custom_${tab.object_api_name}`,
              kind: 'CUSTOM_OBJECT',
              route: `custom:${tab.object_api_name}`,
              label: tab.label,
              objectApiName: tab.object_api_name
            });
          }
        }
      }
      const publishedSnapshot = {
        name: tpl.name,
        description: tpl.description,
        iconKey: tpl.iconKey,
        defaultRoute: tpl.defaultRoute,
        navItems,
        allowedProfileIds: []
      };
      await client.query(
        `INSERT INTO sv_data.business_application (
           tenant_id, api_name, name, description, icon_key, default_route, sort_order,
           active, status, published_version, nav_items_json, allowed_profile_ids,
           published_config_json, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,true,'PUBLISHED',1,$8::jsonb,$9::uuid[],$10::jsonb,$11,$11)
         ON CONFLICT (tenant_id, api_name) DO NOTHING`,
        [
          tenantId,
          tpl.apiName,
          tpl.name,
          tpl.description,
          tpl.iconKey,
          tpl.defaultRoute,
          tpl.sortOrder,
          JSON.stringify(navItems),
          [],
          JSON.stringify(publishedSnapshot),
          ctx.userId
        ]
      );
    }

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'STARTER_APPS_SEEDED','business_application',$3,'{}'::jsonb)`,
      [tenantId, ctx.userId, tenantId]
    );
    return this.listApps(client, tenantId, ctx, true);
  }

  async createApp(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    data: {
      apiName: string;
      name: string;
      description?: string;
      iconKey?: TabIconKey;
      defaultRoute?: string;
      sortOrder?: number;
      navItems: AppNavItemDto[];
      allowedProfileIds?: string[];
    }
  ): Promise<BusinessApplicationDto> {
    const dup = (
      await client.query(
        `SELECT 1 FROM sv_data.business_application WHERE tenant_id = $1 AND api_name = $2`,
        [tenantId, data.apiName]
      )
    ).rowCount;
    if (dup) throw new ConflictException(`Application API name "${data.apiName}" already exists`);

    const inserted = (
      await client.query<BusinessApplicationDto>(
        `INSERT INTO sv_data.business_application (
           tenant_id, api_name, name, description, icon_key, default_route, sort_order,
           active, status, nav_items_json, allowed_profile_ids, created_by, updated_by
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,false,'DRAFT',$8::jsonb,$9::uuid[],$10,$10)
         RETURNING id, tenant_id, api_name, name, description, icon_key, default_route,
                   sort_order, active, status, published_version, nav_items_json,
                   allowed_profile_ids, published_config_json, created_at, updated_at`,
        [
          tenantId,
          data.apiName,
          data.name,
          data.description ?? '',
          data.iconKey ?? 'briefcase',
          data.defaultRoute ?? 'dashboard',
          data.sortOrder ?? 100,
          JSON.stringify(data.navItems),
          data.allowedProfileIds ?? [],
          ctx.userId
        ]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'BUSINESS_APP_CREATED','business_application',$3,$4::jsonb)`,
      [tenantId, ctx.userId, inserted.id, JSON.stringify({ apiName: data.apiName })]
    );
    return inserted;
  }

  async updateApp(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    appId: string,
    data: {
      name?: string;
      description?: string;
      iconKey?: TabIconKey;
      defaultRoute?: string;
      sortOrder?: number;
      navItems?: AppNavItemDto[];
      allowedProfileIds?: string[];
      active?: boolean;
    }
  ): Promise<BusinessApplicationDto> {
    const cur = (
      await client.query<{ status: string; published_version: number }>(
        `SELECT status, published_version FROM sv_data.business_application WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, appId]
      )
    ).rows[0];
    if (!cur) throw new NotFoundException('Business application not found');
    if (data.active && (cur.status !== 'PUBLISHED' || cur.published_version < 1)) {
      throw new BadRequestException('Publish application before activating');
    }

    const updated = (
      await client.query<BusinessApplicationDto>(
        `UPDATE sv_data.business_application
         SET name = COALESCE($3, name),
             description = COALESCE($4, description),
             icon_key = COALESCE($5, icon_key),
             default_route = COALESCE($6, default_route),
             sort_order = COALESCE($7, sort_order),
             nav_items_json = COALESCE($8::jsonb, nav_items_json),
             allowed_profile_ids = COALESCE($9::uuid[], allowed_profile_ids),
             active = COALESCE($10, active),
             updated_by = $11,
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, api_name, name, description, icon_key, default_route,
                   sort_order, active, status, published_version, nav_items_json,
                   allowed_profile_ids, published_config_json, created_at, updated_at`,
        [
          tenantId,
          appId,
          data.name ?? null,
          data.description ?? null,
          data.iconKey ?? null,
          data.defaultRoute ?? null,
          data.sortOrder ?? null,
          data.navItems ? JSON.stringify(data.navItems) : null,
          data.allowedProfileIds ?? null,
          data.active ?? null,
          ctx.userId
        ]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'BUSINESS_APP_UPDATED','business_application',$3,'{}'::jsonb)`,
      [tenantId, ctx.userId, appId]
    );
    return updated;
  }

  async publishApp(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    appId: string,
    activate = true
  ): Promise<BusinessApplicationDto> {
    const cur = (
      await client.query<BusinessApplicationDto>(
        `SELECT id, name, description, icon_key, default_route, nav_items_json,
                allowed_profile_ids, published_version
         FROM sv_data.business_application WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, appId]
      )
    ).rows[0];
    if (!cur) throw new NotFoundException('Business application not found');

    const snapshot = {
      name: cur.name,
      description: cur.description,
      iconKey: cur.icon_key,
      defaultRoute: cur.default_route,
      navItems: cur.nav_items_json ?? [],
      allowedProfileIds: cur.allowed_profile_ids ?? []
    };
    const nextVer = Number(cur.published_version) + 1;
    const published = (
      await client.query<BusinessApplicationDto>(
        `UPDATE sv_data.business_application
         SET status = 'PUBLISHED',
             published_version = $3,
             published_config_json = $4::jsonb,
             active = $5,
             updated_by = $6,
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, api_name, name, description, icon_key, default_route,
                   sort_order, active, status, published_version, nav_items_json,
                   allowed_profile_ids, published_config_json, created_at, updated_at`,
        [tenantId, appId, nextVer, JSON.stringify(snapshot), activate, ctx.userId]
      )
    ).rows[0]!;

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'BUSINESS_APP_PUBLISHED','business_application',$3,$4::jsonb)`,
      [tenantId, ctx.userId, appId, JSON.stringify({ version: nextVer, active: activate })]
    );
    return published;
  }

  async cloneApp(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    sourceAppId: string,
    apiName: string,
    name: string
  ): Promise<BusinessApplicationDto> {
    const src = (
      await client.query<BusinessApplicationDto>(
        `SELECT icon_key, default_route, sort_order, nav_items_json, allowed_profile_ids, description
         FROM sv_data.business_application WHERE tenant_id = $1 AND id = $2`,
        [tenantId, sourceAppId]
      )
    ).rows[0];
    if (!src) throw new NotFoundException('Source application not found');

    return this.createApp(client, tenantId, ctx, {
      apiName,
      name,
      description: src.description,
      iconKey: src.icon_key,
      defaultRoute: src.default_route,
      sortOrder: src.sort_order + 5,
      navItems: src.nav_items_json ?? [],
      allowedProfileIds: src.allowed_profile_ids ?? []
    });
  }

  // ---------------- Configurable Dashboards ----------------

  async listDashboards(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext
  ): Promise<DashboardDefinitionDto[]> {
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    const userProfileId = await this.getUserProfileId(client, tenantId, ctx.userId);
    const rows = (
      await client.query<DashboardDefinitionDto>(
        `SELECT id, tenant_id, api_name, name, description, visibility, owner_user_id,
                allowed_profile_ids, status, published_version, widgets_json,
                published_widgets_json, default_filters_json, created_at, updated_at
         FROM sv_data.dashboard_definition
         WHERE tenant_id = $1
           AND status <> 'ARCHIVED'
           AND (
             owner_user_id = $2
             OR (visibility = 'SHARED' AND ($3::boolean OR status = 'PUBLISHED'))
           )
         ORDER BY visibility DESC, name ASC`,
        [tenantId, ctx.userId, isAdmin]
      )
    ).rows;

    return rows.filter((d) => {
      if (d.owner_user_id === ctx.userId || isAdmin) return true;
      return this.isProfileAuthorized(ctx, userProfileId, d.allowed_profile_ids);
    });
  }

  async createDashboard(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    data: {
      apiName: string;
      name: string;
      description?: string;
      visibility?: 'PERSONAL' | 'SHARED';
      allowedProfileIds?: string[];
      widgets: DashboardWidgetDto[];
      defaultFilters?: Record<string, unknown>;
    }
  ): Promise<DashboardDefinitionDto> {
    const vis = data.visibility ?? 'PERSONAL';
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    if (vis === 'SHARED' && !isAdmin) {
      throw new ForbiddenException('Only tenant administrators can create shared dashboards');
    }

    const dup = (
      await client.query(
        `SELECT 1 FROM sv_data.dashboard_definition WHERE tenant_id = $1 AND api_name = $2`,
        [tenantId, data.apiName]
      )
    ).rowCount;
    if (dup) throw new ConflictException(`Dashboard API name "${data.apiName}" already exists`);

    return (
      await client.query<DashboardDefinitionDto>(
        `INSERT INTO sv_data.dashboard_definition (
           tenant_id, api_name, name, description, visibility, owner_user_id,
           allowed_profile_ids, status, widgets_json, default_filters_json
         ) VALUES ($1,$2,$3,$4,$5,$6,$7::uuid[],'DRAFT',$8::jsonb,$9::jsonb)
         RETURNING id, tenant_id, api_name, name, description, visibility, owner_user_id,
                   allowed_profile_ids, status, published_version, widgets_json,
                   published_widgets_json, default_filters_json, created_at, updated_at`,
        [
          tenantId,
          data.apiName,
          data.name,
          data.description ?? '',
          vis,
          ctx.userId,
          data.allowedProfileIds ?? [],
          JSON.stringify(data.widgets),
          JSON.stringify(data.defaultFilters ?? {})
        ]
      )
    ).rows[0]!;
  }

  async updateDashboard(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    dashboardId: string,
    data: {
      name?: string;
      description?: string;
      allowedProfileIds?: string[];
      widgets?: DashboardWidgetDto[];
      defaultFilters?: Record<string, unknown>;
    }
  ): Promise<DashboardDefinitionDto> {
    const cur = (
      await client.query<DashboardDefinitionDto>(
        `SELECT id, visibility, owner_user_id FROM sv_data.dashboard_definition WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, dashboardId]
      )
    ).rows[0];
    if (!cur) throw new NotFoundException('Dashboard not found');
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    if (cur.visibility === 'SHARED' && !isAdmin) {
      throw new ForbiddenException('Only tenant administrators can modify shared dashboards');
    }
    if (cur.visibility === 'PERSONAL' && cur.owner_user_id !== ctx.userId) {
      throw new ForbiddenException('Cannot modify another user personal dashboard');
    }

    return (
      await client.query<DashboardDefinitionDto>(
        `UPDATE sv_data.dashboard_definition
         SET name = COALESCE($3, name),
             description = COALESCE($4, description),
             allowed_profile_ids = COALESCE($5::uuid[], allowed_profile_ids),
             widgets_json = COALESCE($6::jsonb, widgets_json),
             default_filters_json = COALESCE($7::jsonb, default_filters_json),
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, api_name, name, description, visibility, owner_user_id,
                   allowed_profile_ids, status, published_version, widgets_json,
                   published_widgets_json, default_filters_json, created_at, updated_at`,
        [
          tenantId,
          dashboardId,
          data.name ?? null,
          data.description ?? null,
          data.allowedProfileIds ?? null,
          data.widgets ? JSON.stringify(data.widgets) : null,
          data.defaultFilters ? JSON.stringify(data.defaultFilters) : null
        ]
      )
    ).rows[0]!;
  }

  async publishDashboard(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    dashboardId: string
  ): Promise<DashboardDefinitionDto> {
    const cur = (
      await client.query<DashboardDefinitionDto>(
        `SELECT id, visibility, owner_user_id, widgets_json, published_version
         FROM sv_data.dashboard_definition WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, dashboardId]
      )
    ).rows[0];
    if (!cur) throw new NotFoundException('Dashboard not found');
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    if (cur.visibility === 'SHARED' && !isAdmin) {
      throw new ForbiddenException('Only tenant administrators can publish shared dashboards');
    }
    if (cur.visibility === 'PERSONAL' && cur.owner_user_id !== ctx.userId) {
      throw new ForbiddenException('Cannot publish another user dashboard');
    }

    const nextVer = Number(cur.published_version) + 1;
    return (
      await client.query<DashboardDefinitionDto>(
        `UPDATE sv_data.dashboard_definition
         SET status = 'PUBLISHED',
             published_version = $3,
             published_widgets_json = widgets_json,
             updated_at = now()
         WHERE tenant_id = $1 AND id = $2
         RETURNING id, tenant_id, api_name, name, description, visibility, owner_user_id,
                   allowed_profile_ids, status, published_version, widgets_json,
                   published_widgets_json, default_filters_json, created_at, updated_at`,
        [tenantId, dashboardId, nextVer]
      )
    ).rows[0]!;
  }

  private buildScopeSqlPredicates(ctx: VerifiedTenantContext, params: unknown[]): string[] {
    const clauses: string[] = [];
    if (ctx.role !== 'OWNER' && ctx.role !== 'ADMIN') {
      if (ctx.allowedOrganizations.length > 0) {
        params.push(ctx.allowedOrganizations);
        clauses.push(`r.organization_id = ANY($${params.length}::uuid[])`);
      }
      if (ctx.allowedBranches.length > 0) {
        params.push(ctx.allowedBranches);
        clauses.push(`r.branch_id = ANY($${params.length}::uuid[])`);
      }
      if (ctx.allowedWarehouses.length > 0) {
        params.push(ctx.allowedWarehouses);
        clauses.push(`r.warehouse_id = ANY($${params.length}::uuid[])`);
      }
    }
    return clauses;
  }

  async executeDashboard(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    dashboardId: string,
    options: {
      previewDraft?: boolean;
      organizationId?: string | null;
      branchId?: string | null;
    } = {}
  ): Promise<DashboardExecutionResultDto> {
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';
    const userProfileId = await this.getUserProfileId(client, tenantId, ctx.userId);
    const dash = (
      await client.query<DashboardDefinitionDto>(
        `SELECT id, tenant_id, api_name, name, description, visibility, owner_user_id,
                allowed_profile_ids, status, published_version, widgets_json,
                published_widgets_json, default_filters_json, created_at, updated_at
         FROM sv_data.dashboard_definition
         WHERE tenant_id = $1 AND id = $2 AND status <> 'ARCHIVED'`,
        [tenantId, dashboardId]
      )
    ).rows[0];
    if (!dash) throw new NotFoundException('Dashboard not found');
    if (dash.visibility === 'PERSONAL' && dash.owner_user_id !== ctx.userId) {
      throw new ForbiddenException('Access denied to private personal dashboard');
    }
    if (
      dash.visibility === 'SHARED' &&
      !this.isProfileAuthorized(ctx, userProfileId, dash.allowed_profile_ids)
    ) {
      throw new ForbiddenException('Your profile is not authorized to view this shared dashboard');
    }

    const useDraft =
      Boolean(options.previewDraft) && (dash.owner_user_id === ctx.userId || isAdmin);
    const widgets = useDraft
      ? (dash.widgets_json ?? [])
      : (dash.published_widgets_json ?? (dash.status === 'PUBLISHED' ? dash.widgets_json : []));

    const results: DashboardWidgetResultDto[] = [];

    for (const w of widgets) {
      if (w.type === 'PENDING_APPROVALS') {
        const rows = (
          await client.query(
            `SELECT ar.id, ar.summary, ar.status, co.api_name AS object_api_name, ar.record_id, ar.created_at
             FROM sv_data.approval_request ar
             JOIN sv_data.custom_object_definition co ON co.tenant_id = ar.tenant_id AND co.id = ar.object_id
             WHERE ar.tenant_id = $1
               AND ar.status = 'PENDING'
               AND EXISTS (
                 SELECT 1 FROM sv_data.approval_step_instance si
                 WHERE si.tenant_id = ar.tenant_id AND si.approval_request_id = ar.id
                   AND si.status = 'PENDING' AND si.assigned_user_id = $2
               )
             ORDER BY ar.created_at DESC
             LIMIT $3`,
            [tenantId, ctx.userId, Math.min(Math.max(w.limit ?? 10, 1), 25)]
          )
        ).rows;
        results.push({
          widgetId: w.id,
          type: w.type,
          title: w.title,
          allowed: true,
          kpiValue: rows.length,
          rows
        });
        continue;
      }

      if (w.type === 'ASSIGNED_TASKS') {
        const rows = (
          await client.query(
            `SELECT id, title, priority, status, due_date::text, record_id
             FROM sv_data.workflow_task
             WHERE tenant_id = $1 AND assigned_to_user_id = $2 AND status IN ('OPEN', 'IN_PROGRESS')
             ORDER BY due_date ASC NULLS LAST, created_at DESC
             LIMIT $3`,
            [tenantId, ctx.userId, Math.min(Math.max(w.limit ?? 10, 1), 25)]
          )
        ).rows;
        results.push({
          widgetId: w.id,
          type: w.type,
          title: w.title,
          allowed: true,
          kpiValue: rows.length,
          rows
        });
        continue;
      }

      if (w.type === 'WORKFLOW_SUMMARY') {
        const series = (
          await client.query<{ label: string; value: number }>(
            `SELECT status AS label, count(*)::int AS value
             FROM sv_data.workflow_execution
             WHERE tenant_id = $1 AND ($2::boolean OR execution_user_id = $3)
             GROUP BY status
             ORDER BY value DESC`,
            [tenantId, isAdmin, ctx.userId]
          )
        ).rows;
        const total = series.reduce((sum, s) => sum + Number(s.value), 0);
        results.push({
          widgetId: w.id,
          type: w.type,
          title: w.title,
          allowed: true,
          kpiValue: total,
          series
        });
        continue;
      }

      // Dynamic Object / Record Analytics Widgets — strict Object CRUD + FLS + Scope enforcement
      if (!w.objectApiName) {
        results.push({
          widgetId: w.id,
          type: w.type,
          title: w.title,
          allowed: false,
          denialReason: 'Widget objectApiName is not configured'
        });
        continue;
      }

      const salesKind = (Object.keys(salesCatalog) as SalesKind[]).find(
        (k) => salesCatalog[k].object === w.objectApiName
      );
      if (salesKind) {
        results.push(await this.salesWidget(client, tenantId, ctx, salesKind, w));
        continue;
      }
      const purchaseKind = purchaseKindForObject(w.objectApiName);
      if (purchaseKind) {
        results.push(await this.purchaseWidget(client, tenantId, ctx, purchaseKind, w));
        continue;
      }

      let runtime;
      try {
        runtime = await this.recordsService.resolveRuntime(client, tenantId, w.objectApiName, ctx);
      } catch (err) {
        results.push({
          widgetId: w.id,
          type: w.type,
          title: w.title,
          allowed: false,
          denialReason: err instanceof Error ? err.message : 'Object access denied'
        });
        continue;
      }

      if (!runtime.permissions.canRead) {
        results.push({
          widgetId: w.id,
          type: w.type,
          title: w.title,
          allowed: false,
          denialReason: `Read permission denied on ${w.objectApiName}`
        });
        continue;
      }

      if (w.valueField && !runtime.readableFieldMap.has(w.valueField)) {
        results.push({
          widgetId: w.id,
          type: w.type,
          title: w.title,
          allowed: false,
          denialReason: `Field-level security denies aggregation on ${w.valueField}`
        });
        continue;
      }

      if (
        w.groupByField &&
        w.groupByField !== 'created_at' &&
        !runtime.readableFieldMap.has(w.groupByField)
      ) {
        results.push({
          widgetId: w.id,
          type: w.type,
          title: w.title,
          allowed: false,
          denialReason: `Field-level security denies grouping on ${w.groupByField}`
        });
        continue;
      }

      const params: unknown[] = [tenantId, runtime.object.id];
      const clauses: string[] = ['r.tenant_id = $1', 'r.object_id = $2', 'r.archived = false'];
      clauses.push(...this.buildScopeSqlPredicates(ctx, params));

      if (options.organizationId) {
        if (
          ctx.role !== 'OWNER' &&
          ctx.role !== 'ADMIN' &&
          !ctx.allowedOrganizations.includes(options.organizationId)
        ) {
          results.push({
            widgetId: w.id,
            type: w.type,
            title: w.title,
            allowed: false,
            denialReason: 'Organization out of scope'
          });
          continue;
        }
        params.push(options.organizationId);
        clauses.push(`r.organization_id = $${params.length}`);
      }
      if (options.branchId) {
        if (
          ctx.role !== 'OWNER' &&
          ctx.role !== 'ADMIN' &&
          !ctx.allowedBranches.includes(options.branchId)
        ) {
          results.push({
            widgetId: w.id,
            type: w.type,
            title: w.title,
            allowed: false,
            denialReason: 'Branch out of scope'
          });
          continue;
        }
        params.push(options.branchId);
        clauses.push(`r.branch_id = $${params.length}`);
      }

      let filterDeniedReason: string | null = null;
      for (const flt of w.filters ?? []) {
        if (!runtime.readableFieldMap.has(flt.field)) {
          filterDeniedReason = `Field-level security denies filtering on ${flt.field}`;
          break;
        }
        params.push(flt.field);
        const fParam = `$${params.length}`;
        params.push(String(flt.value));
        const vParam = `$${params.length}`;
        clauses.push(`(r.data_json ->> ${fParam}) = ${vParam}`);
      }
      if (filterDeniedReason) {
        results.push({
          widgetId: w.id,
          type: w.type,
          title: w.title,
          allowed: false,
          denialReason: filterDeniedReason
        });
        continue;
      }

      const whereSql = clauses.join(' AND ');

      if (w.type === 'KPI') {
        const metric = w.metric ?? 'COUNT';
        if ((metric === 'SUM' || metric === 'AVG') && w.valueField) {
          params.push(w.valueField);
          const vfIdx = params.length;
          const expr =
            metric === 'SUM'
              ? `COALESCE(SUM(CASE WHEN (r.data_json ->> $${vfIdx}) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (r.data_json ->> $${vfIdx})::numeric ELSE 0 END), 0)::float8`
              : `COALESCE(AVG(CASE WHEN (r.data_json ->> $${vfIdx}) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (r.data_json ->> $${vfIdx})::numeric END), 0)::float8`;
          const val =
            (
              await client.query<{ val: number }>(
                `SELECT ${expr} AS val FROM sv_data.dynamic_record r WHERE ${whereSql}`,
                params
              )
            ).rows[0]?.val ?? 0;
          results.push({
            widgetId: w.id,
            type: w.type,
            title: w.title,
            allowed: true,
            kpiValue: Number(val.toFixed(2)),
            kpiLabel: `${metric}(${w.valueField})`
          });
        } else {
          const val =
            (
              await client.query<{ val: number }>(
                `SELECT count(*)::int AS val FROM sv_data.dynamic_record r WHERE ${whereSql}`,
                params
              )
            ).rows[0]?.val ?? 0;
          results.push({
            widgetId: w.id,
            type: w.type,
            title: w.title,
            allowed: true,
            kpiValue: val,
            kpiLabel: 'Total Records'
          });
        }
      } else if (w.type === 'BAR' || w.type === 'LINE' || w.type === 'PIE') {
        const groupExpr =
          w.groupByField && w.groupByField !== 'created_at'
            ? (() => {
                params.push(w.groupByField);
                return `COALESCE(NULLIF(r.data_json ->> $${params.length}, ''), '(Blank)')`;
              })()
            : `to_char(date_trunc('day', r.created_at), 'YYYY-MM-DD')`;
        const metricExpr =
          (w.metric === 'SUM' || w.metric === 'AVG') && w.valueField
            ? (() => {
                params.push(w.valueField);
                const idx = params.length;
                return w.metric === 'SUM'
                  ? `COALESCE(SUM(CASE WHEN (r.data_json ->> $${idx}) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (r.data_json ->> $${idx})::numeric ELSE 0 END), 0)::float8`
                  : `COALESCE(AVG(CASE WHEN (r.data_json ->> $${idx}) ~ '^-?[0-9]+(\\.[0-9]+)?$' THEN (r.data_json ->> $${idx})::numeric END), 0)::float8`;
              })()
            : 'count(*)::int';
        const series = (
          await client.query<{ label: string; value: number }>(
            `SELECT ${groupExpr} AS label, ${metricExpr} AS value
             FROM sv_data.dynamic_record r
             WHERE ${whereSql}
             GROUP BY 1
             ORDER BY 2 DESC
             LIMIT 12`,
            params
          )
        ).rows.map((r) => ({ label: r.label, value: Number(r.value) }));
        results.push({ widgetId: w.id, type: w.type, title: w.title, allowed: true, series });
      } else {
        // TABLE or RECENT_RECORDS — strictly strip hidden FLS fields from data_json!
        const listRes = await this.recordsService.listRecords(
          client,
          tenantId,
          ctx,
          w.objectApiName,
          {
            limit: Math.min(Math.max(w.limit ?? 8, 1), 25),
            offset: 0
          }
        );
        const rows = listRes.items.map((item) => ({
          id: item.id,
          name: item.name,
          record_number: item.record_number,
          updated_at: item.updated_at,
          ...item.data_json
        }));
        results.push({ widgetId: w.id, type: w.type, title: w.title, allowed: true, rows });
      }
    }

    return {
      dashboardId: dash.id,
      name: dash.name,
      executedAt: new Date().toISOString(),
      widgets: results
    };
  }

  // ---------------- Universal Permission-Aware Search ----------------

  private async purchaseReadMetadata(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    kind: PurchaseKind
  ) {
    const entry = purchaseCatalog[kind];
    if (
      !ctx.effectivePermissions.includes('purchase.read') ||
      !ctx.allowedModules.includes(entry.feature)
    )
      return null;
    const enabled = await client.query(
      `SELECT 1 FROM sv_control.entitlement e JOIN sv_control.feature_catalog c ON c.code=e.feature_code
       WHERE e.tenant_id=$1 AND e.feature_code=$2 AND e.enabled AND c.implementation_available
         AND (e.expires_at IS NULL OR e.expires_at > now())`,
      [tenantId, entry.feature]
    );
    if (!enabled.rowCount) return null;
    const meta = await this.standardObjects.resolveStandardMetadata(
      client,
      tenantId,
      entry.object,
      ctx
    );
    return meta.objectOverride && !meta.objectOverride.canRead ? null : meta;
  }

  private async purchaseWidget(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    kind: PurchaseKind,
    widget: DashboardWidgetDto
  ): Promise<DashboardWidgetResultDto> {
    const common = { widgetId: widget.id, type: widget.type, title: widget.title };
    const meta = await this.purchaseReadMetadata(client, tenantId, ctx, kind);
    if (!meta)
      return { ...common, allowed: false, denialReason: 'Purchase document access denied' };
    const readable = (field: string) =>
      this.standardObjects.isCoreFieldReadable(ctx, meta.flsMap, field);
    if (
      (widget.metric && widget.metric !== 'COUNT') ||
      widget.valueField ||
      widget.filters?.length ||
      (widget.groupByField && widget.groupByField !== 'status')
    ) {
      return {
        ...common,
        allowed: false,
        denialReason: 'Purchase widgets support counts grouped by status and recent documents'
      };
    }
    const params = [tenantId, kind, ctx.allowedBranches, ctx.allowedWarehouses];
    const where =
      'tenant_id=$1 AND kind=$2 AND branch_id=ANY($3::uuid[]) AND warehouse_id=ANY($4::uuid[])';
    if (widget.type === 'KPI') {
      const result = await client.query<{ value: number }>(
        `SELECT count(*)::int AS value FROM sv_data.purchase_document WHERE ${where}`,
        params
      );
      return { ...common, allowed: true, kpiValue: result.rows[0]!.value };
    }
    if (widget.type === 'BAR' || widget.type === 'LINE' || widget.type === 'PIE') {
      if (!readable('status'))
        return { ...common, allowed: false, denialReason: 'Purchase status field access denied' };
      const result = await client.query<{ label: string; value: number }>(
        `SELECT status AS label, count(*)::int AS value FROM sv_data.purchase_document WHERE ${where} GROUP BY status ORDER BY status`,
        params
      );
      return { ...common, allowed: true, series: result.rows };
    }
    const result = await client.query<{
      id: string;
      number: string;
      status: string;
      document_date: string;
    }>(
      `SELECT id, number, status, document_date::text FROM sv_data.purchase_document WHERE ${where}
       ORDER BY document_date DESC,id DESC LIMIT $5`,
      [...params, Math.min(Math.max(widget.limit ?? 8, 1), 25)]
    );
    return {
      ...common,
      allowed: true,
      rows: result.rows.map((row) => ({
        id: row.id,
        name: readable('number') ? row.number : 'Restricted',
        ...(readable('status') ? { status: row.status } : {}),
        ...(readable('document_date') ? { document_date: row.document_date } : {})
      }))
    };
  }

  private async salesReadMetadata(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    kind: SalesKind
  ) {
    const entry = salesCatalog[kind];
    if (
      !ctx.effectivePermissions.includes('sales.read') ||
      !ctx.allowedModules.includes(entry.feature)
    )
      return null;
    const enabled = await client.query(
      `SELECT 1 FROM sv_control.entitlement e JOIN sv_control.feature_catalog c ON c.code=e.feature_code
       WHERE e.tenant_id=$1 AND e.feature_code=$2 AND e.enabled AND c.implementation_available
         AND (e.expires_at IS NULL OR e.expires_at > now())`,
      [tenantId, entry.feature]
    );
    if (!enabled.rowCount) return null;
    const meta = await this.standardObjects.resolveStandardMetadata(
      client,
      tenantId,
      entry.object,
      ctx
    );
    return meta.objectOverride && !meta.objectOverride.canRead ? null : meta;
  }

  private async salesWidget(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    kind: SalesKind,
    widget: DashboardWidgetDto
  ): Promise<DashboardWidgetResultDto> {
    const common = { widgetId: widget.id, type: widget.type, title: widget.title };
    const meta = await this.salesReadMetadata(client, tenantId, ctx, kind);
    if (!meta) return { ...common, allowed: false, denialReason: 'Sales document access denied' };
    const readable = (field: string) =>
      this.standardObjects.isCoreFieldReadable(ctx, meta.flsMap, field);
    if (
      (widget.metric && widget.metric !== 'COUNT') ||
      widget.valueField ||
      widget.filters?.length ||
      (widget.groupByField && widget.groupByField !== 'status')
    ) {
      return {
        ...common,
        allowed: false,
        denialReason: 'Sales widgets support counts grouped by status and recent documents'
      };
    }
    const params = [tenantId, kind, ctx.allowedBranches, ctx.allowedWarehouses];
    const where =
      'tenant_id=$1 AND kind=$2 AND branch_id=ANY($3::uuid[]) AND warehouse_id=ANY($4::uuid[])';
    if (widget.type === 'KPI') {
      const result = await client.query<{ value: number }>(
        `SELECT count(*)::int AS value FROM sv_data.sales_document WHERE ${where}`,
        params
      );
      return { ...common, allowed: true, kpiValue: result.rows[0]!.value };
    }
    if (widget.type === 'BAR' || widget.type === 'LINE' || widget.type === 'PIE') {
      if (!readable('status'))
        return { ...common, allowed: false, denialReason: 'Sales status field access denied' };
      const result = await client.query<{ label: string; value: number }>(
        `SELECT status AS label, count(*)::int AS value FROM sv_data.sales_document WHERE ${where} GROUP BY status ORDER BY status`,
        params
      );
      return { ...common, allowed: true, series: result.rows };
    }
    const result = await client.query<{
      id: string;
      number: string;
      status: string;
      document_date: string;
    }>(
      `SELECT id, number, status, document_date::text FROM sv_data.sales_document WHERE ${where}
       ORDER BY document_date DESC,id DESC LIMIT $5`,
      [...params, Math.min(Math.max(widget.limit ?? 8, 1), 25)]
    );
    return {
      ...common,
      allowed: true,
      rows: result.rows.map((row) => ({
        id: row.id,
        name: readable('number') ? row.number : 'Restricted',
        ...(readable('status') ? { status: row.status } : {}),
        ...(readable('document_date') ? { document_date: row.document_date } : {})
      }))
    };
  }

  async universalSearch(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    rawQuery: string,
    limitPerGroup = 6
  ): Promise<UniversalSearchGroupResultDto> {
    const q = rawQuery.trim();
    const safeLimit = Math.min(Math.max(limitPerGroup, 1), 15);
    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';

    if (!q) {
      return {
        apps: [],
        navItems: [],
        objects: [],
        records: [],
        tasks: [],
        approvals: [],
        setupSettings: []
      };
    }

    const qLower = q.toLowerCase();
    const likePattern = `%${q}%`;

    const visibleApps = await this.listApps(client, tenantId, ctx, false);
    const apps = visibleApps
      .filter(
        (a) => a.name.toLowerCase().includes(qLower) || a.description.toLowerCase().includes(qLower)
      )
      .slice(0, safeLimit)
      .map((a) => ({
        id: a.id,
        name: a.name,
        description: a.description,
        defaultRoute: a.default_route
      }));

    const navItems = STANDARD_SEARCH_ROUTES.filter(
      (r) => r.label.toLowerCase().includes(qLower) || r.category.toLowerCase().includes(qLower)
    ).slice(0, safeLimit);

    const setupSettings = isAdmin
      ? SETUP_SEARCH_ITEMS.filter(
          (s) => s.title.toLowerCase().includes(qLower) || s.summary.toLowerCase().includes(qLower)
        ).slice(0, safeLimit)
      : [];

    // Authorized published custom objects
    const publishedObjs = (
      await client.query<{ id: string; api_name: string; singular_label: string }>(
        `SELECT id, api_name, singular_label
         FROM sv_data.custom_object_definition
         WHERE tenant_id = $1 AND status = 'PUBLISHED' AND active = true`,
        [tenantId]
      )
    ).rows;

    const authorizedObjects: Array<{
      id: string;
      api_name: string;
      singular_label: string;
      readableFields: string[];
    }> = [];
    for (const obj of publishedObjs) {
      const rt = await this.recordsService
        .resolveRuntime(client, tenantId, obj.api_name, ctx)
        .catch(() => null);
      if (rt && rt.permissions.canRead) {
        authorizedObjects.push({
          ...obj,
          readableFields: Array.from(rt.readableFieldMap.keys())
        });
      }
    }

    const objects = authorizedObjects
      .filter(
        (o) =>
          o.singular_label.toLowerCase().includes(qLower) ||
          o.api_name.toLowerCase().includes(qLower)
      )
      .slice(0, safeLimit)
      .map((o) => ({ id: o.id, apiName: o.api_name, label: o.singular_label }));

    // Records: strictly query ONLY objects with canRead, match ONLY readable FLS fields / name / record_number + enforce scope!
    const records: UniversalSearchGroupResultDto['records'] = [];
    for (const obj of authorizedObjects) {
      if (records.length >= safeLimit) break;
      const scopeParams: unknown[] = [tenantId, obj.id, likePattern];
      const scopeClauses = this.buildScopeSqlPredicates(ctx, scopeParams);
      const readableFieldChecks = obj.readableFields.slice(0, 10).map((f) => {
        scopeParams.push(f);
        return `COALESCE(r.data_json ->> $${scopeParams.length}, '') ILIKE $3`;
      });
      const matchClause = [
        'r.name ILIKE $3',
        "COALESCE(r.record_number, '') ILIKE $3",
        ...readableFieldChecks
      ].join(' OR ');

      scopeParams.push(safeLimit - records.length);
      const foundRows = (
        await client.query<{ id: string; name: string; record_number: string | null }>(
          `SELECT r.id, r.name, r.record_number
           FROM sv_data.dynamic_record r
           WHERE r.tenant_id = $1
             AND r.object_id = $2
             AND r.archived = false
             ${scopeClauses.length > 0 ? `AND ${scopeClauses.join(' AND ')}` : ''}
             AND (${matchClause})
           ORDER BY r.updated_at DESC
           LIMIT $${scopeParams.length}`,
          scopeParams
        )
      ).rows;

      for (const r of foundRows) {
        records.push({
          objectApiName: obj.api_name,
          objectLabel: obj.singular_label,
          recordId: r.id,
          title: r.name,
          subtitle: r.record_number
            ? `${obj.singular_label} · ${r.record_number}`
            : obj.singular_label
        });
      }
    }

    // Standard M10.1 Master Data entities (gated by enabled commercial entitlement + module license + permission + scope)
    const enabledFeatRows = (
      await client.query<{ feature_code: string }>(
        `SELECT feature_code FROM sv_control.entitlement
         WHERE tenant_id = $1 AND enabled = true AND (expires_at IS NULL OR expires_at > now())`,
        [tenantId]
      )
    ).rows.map((r) => r.feature_code);
    const enabledFeats = new Set(enabledFeatRows);
    const hasModAccess = (feat: string, perm: string) =>
      enabledFeats.has(feat) &&
      ctx.allowedModules.includes(feat) &&
      ctx.effectivePermissions.includes(perm);

    const searchStandardTable = async (
      tableName: 'product' | 'customer' | 'supplier' | 'price_book',
      codeCol: string,
      objApiName: string,
      objLabel: string
    ) => {
      if (records.length >= safeLimit) return;
      const sParams: unknown[] = [tenantId, likePattern];
      const sClauses = this.buildScopeSqlPredicates(ctx, sParams);
      sParams.push(safeLimit - records.length);
      const rows = (
        await client.query<{ id: string; name: string; code: string }>(
          `SELECT r.id, r.name, r.${codeCol} AS code
           FROM sv_data.${tableName} r
           WHERE r.tenant_id = $1 AND r.archived = false
             ${sClauses.length > 0 ? `AND ${sClauses.join(' AND ')}` : ''}
             AND (r.name ILIKE $2 OR r.${codeCol} ILIKE $2)
           ORDER BY r.updated_at DESC
           LIMIT $${sParams.length}`,
          sParams
        )
      ).rows;
      for (const r of rows) {
        records.push({
          objectApiName: objApiName,
          objectLabel: objLabel,
          recordId: r.id,
          title: r.name,
          subtitle: `${objLabel} · ${r.code}`
        });
      }
    };

    if (hasModAccess('product_catalog', 'products.read')) {
      await searchStandardTable('product', 'product_code', 'product', 'Product');
    }
    if (hasModAccess('customer_management', 'customers.read')) {
      await searchStandardTable('customer', 'customer_code', 'customer', 'Customer');
    }
    if (hasModAccess('supplier_management', 'suppliers.read')) {
      await searchStandardTable('supplier', 'supplier_code', 'supplier', 'Supplier');
    }
    if (hasModAccess('pricing_management', 'pricing.read')) {
      await searchStandardTable('price_book', 'code', 'price_book', 'Price Book');
    }

    for (const kind of Object.keys(salesCatalog) as SalesKind[]) {
      if (records.length >= safeLimit) break;
      const meta = await this.salesReadMetadata(client, tenantId, ctx, kind);
      if (!meta || !this.standardObjects.isCoreFieldReadable(ctx, meta.flsMap, 'number')) continue;
      const matches = (
        await client.query<{ id: string; number: string }>(
          `SELECT id,number FROM sv_data.sales_document WHERE tenant_id=$1 AND kind=$2 AND branch_id=ANY($3::uuid[]) AND warehouse_id=ANY($4::uuid[]) AND strpos(lower(number),lower($5))>0 ORDER BY document_date DESC LIMIT $6`,
          [
            tenantId,
            kind,
            ctx.allowedBranches,
            ctx.allowedWarehouses,
            q,
            safeLimit - records.length
          ]
        )
      ).rows;
      for (const match of matches)
        records.push({
          objectApiName: salesCatalog[kind].object,
          objectLabel: kind,
          recordId: match.id,
          title: match.number,
          subtitle: kind
        });
    }
    for (const kind of purchaseKinds) {
      if (records.length >= safeLimit) break;
      const meta = await this.purchaseReadMetadata(client, tenantId, ctx, kind);
      if (!meta || !this.standardObjects.isCoreFieldReadable(ctx, meta.flsMap, 'number')) continue;
      const reference = this.standardObjects.isCoreFieldReadable(ctx, meta.flsMap, 'reference');
      const matches = (
        await client.query<{ id: string; number: string }>(
          `SELECT id, number FROM sv_data.purchase_document
         WHERE tenant_id=$1 AND kind=$2 AND branch_id=ANY($3::uuid[]) AND warehouse_id=ANY($4::uuid[])
           AND (strpos(lower(number),lower($5)) > 0 OR ($6 AND strpos(lower(coalesce(reference,'')), lower($5)) > 0))
         ORDER BY document_date DESC,id DESC LIMIT $7`,
          [
            tenantId,
            kind,
            ctx.allowedBranches,
            ctx.allowedWarehouses,
            q,
            reference,
            safeLimit - records.length
          ]
        )
      ).rows;
      for (const match of matches) {
        records.push({
          objectApiName: purchaseCatalog[kind].object,
          objectLabel: purchaseCatalog[kind].label,
          recordId: match.id,
          title: match.number,
          subtitle: purchaseCatalog[kind].label
        });
      }
    }

    const tasks = (
      await client.query<{
        id: string;
        title: string;
        status: string;
        priority: string;
        object_api_name: string | null;
        record_id: string | null;
      }>(
        `SELECT t.id, t.title, t.status, t.priority, co.api_name AS object_api_name, t.record_id
         FROM sv_data.workflow_task t
         LEFT JOIN sv_data.custom_object_definition co ON co.tenant_id = t.tenant_id AND co.id = t.object_id
         WHERE t.tenant_id = $1
           AND ($2::boolean OR t.assigned_to_user_id = $3 OR t.created_by_user_id = $3)
           AND (t.title ILIKE $4 OR t.description ILIKE $4)
         ORDER BY t.updated_at DESC
         LIMIT $5`,
        [tenantId, isAdmin, ctx.userId, likePattern, safeLimit]
      )
    ).rows.map((t) => ({
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      objectApiName: t.object_api_name,
      recordId: t.record_id
    }));

    const approvals = (
      await client.query<{
        id: string;
        summary: string;
        status: string;
        object_api_name: string | null;
        record_id: string;
      }>(
        `SELECT ar.id, ar.summary, ar.status, co.api_name AS object_api_name, ar.record_id
         FROM sv_data.approval_request ar
         JOIN sv_data.custom_object_definition co ON co.tenant_id = ar.tenant_id AND co.id = ar.object_id
         WHERE ar.tenant_id = $1
           AND ar.summary ILIKE $2
           AND ($3::boolean OR ar.submitted_by = $4 OR EXISTS (
             SELECT 1 FROM sv_data.approval_step_instance si
             WHERE si.tenant_id = ar.tenant_id AND si.approval_request_id = ar.id AND si.assigned_user_id = $4
           ))
         ORDER BY ar.created_at DESC
         LIMIT $5`,
        [tenantId, likePattern, isAdmin, ctx.userId, safeLimit]
      )
    ).rows.map((a) => ({
      id: a.id,
      summary: a.summary,
      status: a.status,
      objectApiName: a.object_api_name,
      recordId: a.record_id
    }));

    return { apps, navItems, objects, records, tasks, approvals, setupSettings };
  }

  // ---------------- Branding & Personalization ----------------

  async getBranding(client: PoolClient, tenantId: string): Promise<TenantBrandingDto> {
    const row = (
      await client.query<{
        tenant_id: string;
        legal_name: string;
        display_name: string;
        app_display_name: string | null;
        logo_url: string | null;
        primary_color: string;
        default_theme: WorkspaceTheme;
        default_density: WorkspaceDensity;
        default_dashboard_id: string | null;
      }>(
        `SELECT tenant_id, legal_name, display_name, app_display_name, logo_url,
                primary_color, default_theme, default_density, default_dashboard_id
         FROM sv_data.company_profile WHERE tenant_id = $1`,
        [tenantId]
      )
    ).rows[0];

    return {
      tenant_id: tenantId,
      legal_name: row?.legal_name ?? '',
      display_name: row?.display_name ?? '',
      app_display_name: row?.app_display_name ?? null,
      logo_url: row?.logo_url ?? null,
      primary_color: row?.primary_color ?? '#0f766e',
      default_theme: row?.default_theme ?? 'light',
      default_density: row?.default_density ?? 'comfortable',
      default_dashboard_id: row?.default_dashboard_id ?? null,
      product_name: DEFAULT_BRANDING.productName,
      company_attribution: DEFAULT_BRANDING.tagline
    };
  }

  async updateBranding(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    data: {
      appDisplayName?: string | null;
      logoUrl?: string | null;
      primaryColor?: string;
      defaultTheme?: WorkspaceTheme;
      defaultDensity?: WorkspaceDensity;
      defaultDashboardId?: string | null;
    }
  ): Promise<TenantBrandingDto> {
    const validatedLogo =
      data.logoUrl === undefined ? undefined : validateTenantLogoValue(data.logoUrl);

    if (data.defaultDashboardId) {
      const dashExists = (
        await client.query(
          `SELECT 1 FROM sv_data.dashboard_definition WHERE tenant_id = $1 AND id = $2`,
          [tenantId, data.defaultDashboardId]
        )
      ).rowCount;
      if (!dashExists) throw new BadRequestException('Invalid defaultDashboardId');
    }

    await client.query(
      `INSERT INTO sv_data.company_profile (
         tenant_id, app_display_name, logo_url, primary_color, default_theme, default_density, default_dashboard_id, updated_at
       ) VALUES (
         $1, $2, $3, COALESCE($4, '#0f766e'), COALESCE($5, 'light'), COALESCE($6, 'comfortable'), $7, now()
       )
       ON CONFLICT (tenant_id) DO UPDATE SET
         app_display_name = CASE WHEN $8::boolean THEN $2 ELSE sv_data.company_profile.app_display_name END,
         logo_url = CASE WHEN $9::boolean THEN $3 ELSE sv_data.company_profile.logo_url END,
         primary_color = COALESCE($4, sv_data.company_profile.primary_color),
         default_theme = COALESCE($5, sv_data.company_profile.default_theme),
         default_density = COALESCE($6, sv_data.company_profile.default_density),
         default_dashboard_id = CASE WHEN $10::boolean THEN $7 ELSE sv_data.company_profile.default_dashboard_id END,
         updated_at = now()`,
      [
        tenantId,
        data.appDisplayName ?? null,
        validatedLogo ?? null,
        data.primaryColor ?? null,
        data.defaultTheme ?? null,
        data.defaultDensity ?? null,
        data.defaultDashboardId ?? null,
        data.appDisplayName !== undefined,
        validatedLogo !== undefined,
        data.defaultDashboardId !== undefined
      ]
    );

    await client.query(
      `INSERT INTO sv_control.audit (tenant_id, actor, action, entity_type, entity_id, details)
       VALUES ($1,$2,'TENANT_BRANDING_UPDATED','company_profile',$3,$4::jsonb)`,
      [
        tenantId,
        ctx.userId,
        tenantId,
        JSON.stringify({ primaryColor: data.primaryColor, defaultTheme: data.defaultTheme })
      ]
    );

    return this.getBranding(client, tenantId);
  }

  async getPreferences(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext
  ): Promise<WorkspacePreferenceDto> {
    const row = (
      await client.query<WorkspacePreferenceDto>(
        `SELECT wp.tenant_id, wp.user_id, wp.default_app_id, wp.default_dashboard_id,
                wp.favourite_app_ids, wp.favourite_routes, wp.recent_routes, wp.recent_records,
                wp.recent_searches, wp.saved_nav_json, wp.open_tabs_json, wp.table_columns_json,
                wp.theme, wp.density, COALESCE(up.ui_mode, wp.ui_mode) AS ui_mode, wp.updated_at
         FROM sv_data.workspace_preference wp
         LEFT JOIN sv_data.user_preference up ON up.tenant_id = wp.tenant_id AND up.user_id = wp.user_id
         WHERE wp.tenant_id = $1 AND wp.user_id = $2`,
        [tenantId, ctx.userId]
      )
    ).rows[0];

    const branding = await this.getBranding(client, tenantId);
    if (!row) {
      const legacyMode = (
        await client.query<{ ui_mode: 'CLASSIC' | 'MODERN' }>(
          `SELECT ui_mode FROM sv_data.user_preference WHERE tenant_id = $1 AND user_id = $2`,
          [tenantId, ctx.userId]
        )
      ).rows[0]?.ui_mode;
      return {
        tenant_id: tenantId,
        user_id: ctx.userId,
        default_app_id: null,
        default_dashboard_id: branding.default_dashboard_id,
        favourite_app_ids: [],
        favourite_routes: [],
        recent_routes: [],
        recent_records: [],
        recent_searches: [],
        saved_nav_json: {},
        open_tabs_json: [],
        table_columns_json: {},
        theme: branding.default_theme,
        density: branding.default_density,
        ui_mode: legacyMode ?? 'CLASSIC',
        updated_at: new Date().toISOString()
      };
    }

    // Filter out unauthorized or deleted record tabs before returning persisted tabs/recents!
    const authorizedTabs: WorkspaceTabDescriptorDto[] = [];
    for (const tab of row.open_tabs_json ?? []) {
      if (tab.kind === 'RECORD' && tab.objectApiName && tab.recordId) {
        const recOk = await this.recordsService
          .getRecord(client, tenantId, ctx, tab.objectApiName, tab.recordId)
          .catch(() => null);
        if (!recOk) continue;
      } else if (tab.kind === 'CUSTOM_OBJECT' && tab.objectApiName) {
        const rt = await this.recordsService
          .resolveRuntime(client, tenantId, tab.objectApiName, ctx)
          .catch(() => null);
        if (!rt || !rt.permissions.canRead) continue;
      }
      authorizedTabs.push(tab);
    }

    const authorizedRecents = [];
    for (const rr of row.recent_records ?? []) {
      const recOk = await this.recordsService
        .getRecord(client, tenantId, ctx, rr.objectApiName, rr.recordId)
        .catch(() => null);
      if (recOk) {
        authorizedRecents.push({
          ...rr,
          title: recOk.record.name
        });
      }
    }

    return {
      ...row,
      open_tabs_json: authorizedTabs,
      recent_records: authorizedRecents
    };
  }

  async updatePreferences(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    data: Partial<{
      defaultAppId: string | null;
      defaultDashboardId: string | null;
      favouriteAppIds: string[];
      favouriteRoutes: string[];
      recentRoutes: string[];
      recentRecords: Array<{
        objectApiName: string;
        recordId: string;
        title: string;
        visitedAt: string;
      }>;
      recentSearches: string[];
      savedNavJson: { collapsedGroups?: string[]; sidebarCollapsed?: boolean };
      openTabsJson: WorkspaceTabDescriptorDto[];
      tableColumnsJson: Record<string, string[]>;
      theme: WorkspaceTheme;
      density: WorkspaceDensity;
      uiMode: 'CLASSIC' | 'MODERN';
    }>
  ): Promise<WorkspacePreferenceDto> {
    if (data.uiMode) {
      await client.query(
        `INSERT INTO sv_data.user_preference (tenant_id, user_id, ui_mode)
         VALUES ($1,$2,$3)
         ON CONFLICT (tenant_id, user_id) DO UPDATE SET ui_mode = excluded.ui_mode`,
        [tenantId, ctx.userId, data.uiMode]
      );
    }

    const branding = await this.getBranding(client, tenantId);
    await client.query(
      `INSERT INTO sv_data.workspace_preference (
         tenant_id, user_id, theme, density, ui_mode, updated_at
       ) VALUES ($1,$2,$3,$4,'MODERN',now())
       ON CONFLICT (tenant_id, user_id) DO NOTHING`,
      [tenantId, ctx.userId, branding.default_theme, branding.default_density]
    );

    await client.query(
      `UPDATE sv_data.workspace_preference
       SET default_app_id = CASE WHEN $3::boolean THEN $4 ELSE default_app_id END,
           default_dashboard_id = CASE WHEN $5::boolean THEN $6 ELSE default_dashboard_id END,
           favourite_app_ids = COALESCE($7::uuid[], favourite_app_ids),
           favourite_routes = COALESCE($8::jsonb, favourite_routes),
           recent_routes = COALESCE($9::jsonb, recent_routes),
           recent_records = COALESCE($10::jsonb, recent_records),
           recent_searches = COALESCE($11::jsonb, recent_searches),
           saved_nav_json = COALESCE($12::jsonb, saved_nav_json),
           open_tabs_json = COALESCE($13::jsonb, open_tabs_json),
           table_columns_json = COALESCE($14::jsonb, table_columns_json),
           theme = COALESCE($15, theme),
           density = COALESCE($16, density),
           ui_mode = COALESCE($17, ui_mode),
           updated_at = now()
       WHERE tenant_id = $1 AND user_id = $2`,
      [
        tenantId,
        ctx.userId,
        data.defaultAppId !== undefined,
        data.defaultAppId ?? null,
        data.defaultDashboardId !== undefined,
        data.defaultDashboardId ?? null,
        data.favouriteAppIds ?? null,
        data.favouriteRoutes ? JSON.stringify(data.favouriteRoutes.slice(0, 30)) : null,
        data.recentRoutes ? JSON.stringify(data.recentRoutes.slice(0, 20)) : null,
        data.recentRecords ? JSON.stringify(data.recentRecords.slice(0, 15)) : null,
        data.recentSearches ? JSON.stringify(data.recentSearches.slice(0, 15)) : null,
        data.savedNavJson ? JSON.stringify(data.savedNavJson) : null,
        data.openTabsJson ? JSON.stringify(data.openTabsJson.slice(0, 20)) : null,
        data.tableColumnsJson ? JSON.stringify(data.tableColumnsJson) : null,
        data.theme ?? null,
        data.density ?? null,
        data.uiMode ?? null
      ]
    );

    return this.getPreferences(client, tenantId, ctx);
  }

  async resetPreferences(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext
  ): Promise<WorkspacePreferenceDto> {
    await client.query(
      `DELETE FROM sv_data.workspace_preference WHERE tenant_id = $1 AND user_id = $2`,
      [tenantId, ctx.userId]
    );
    return this.getPreferences(client, tenantId, ctx);
  }

  async getRecordInsights(
    client: PoolClient,
    tenantId: string,
    ctx: VerifiedTenantContext,
    objectApiName: string,
    recordId: string
  ) {
    // Re-verifies object read, record existence, and org/branch/warehouse scope!
    const detail = await this.recordsService.getRecord(
      client,
      tenantId,
      ctx,
      objectApiName,
      recordId
    );

    // Related child objects referencing this object via LOOKUP fields
    const childLookupFields = (
      await client.query<{
        object_id: string;
        object_api_name: string;
        object_label: string;
        field_api_name: string;
        field_label: string;
      }>(
        `SELECT cf.object_id, co.api_name AS object_api_name, co.plural_label AS object_label,
                cf.api_name AS field_api_name, cf.label AS field_label
         FROM sv_data.custom_field_definition cf
         JOIN sv_data.custom_object_definition co ON co.tenant_id = cf.tenant_id AND co.id = cf.object_id
         WHERE cf.tenant_id = $1 AND cf.field_type = 'LOOKUP' AND cf.lookup_object_id = $2 AND co.status = 'PUBLISHED'`,
        [tenantId, detail.record.object_id]
      )
    ).rows;

    const relatedLists: Array<{
      objectApiName: string;
      objectLabel: string;
      lookupFieldApiName: string;
      lookupFieldLabel: string;
      records: Array<{
        id: string;
        name: string;
        record_number: string | null;
        updated_at: string;
      }>;
    }> = [];

    const isAdmin = ctx.role === 'OWNER' || ctx.role === 'ADMIN';

    for (const rel of childLookupFields) {
      const rt = await this.recordsService
        .resolveRuntime(client, tenantId, rel.object_api_name, ctx)
        .catch(() => null);
      if (!rt || !rt.permissions.canRead) continue;

      // Phase 0 M09 FLS Closure: NEVER expose child records linked via an inaccessible lookup field
      const lookupFieldPerm = rt.readableFieldMap.get(rel.field_api_name);
      if (!lookupFieldPerm || !lookupFieldPerm.effectiveRead) {
        continue;
      }

      let canReadName = true;
      let canReadNumber = true;
      if (rt.profileId && !isAdmin) {
        const sysFls = (
          await client.query<{ field_name: string; can_read: boolean }>(
            `SELECT field_name, can_read
             FROM sv_data.field_permission
             WHERE tenant_id = $1 AND profile_id = $2 AND object_name = $3
               AND field_name IN ('name', 'record_number')`,
            [tenantId, rt.profileId, rel.object_api_name]
          )
        ).rows;
        for (const sf of sysFls) {
          if (sf.field_name === 'name' && !sf.can_read) canReadName = false;
          if (sf.field_name === 'record_number' && !sf.can_read) canReadNumber = false;
        }
      }

      const scopeParams: unknown[] = [tenantId, rel.object_id, rel.field_api_name, recordId];
      const scopeClauses = this.buildScopeSqlPredicates(ctx, scopeParams);
      const rows = (
        await client.query<{
          id: string;
          name: string;
          record_number: string | null;
          updated_at: string;
        }>(
          `SELECT r.id, r.name, r.record_number, r.updated_at
           FROM sv_data.dynamic_record r
           WHERE r.tenant_id = $1 AND r.object_id = $2 AND r.archived = false
             AND (r.data_json ->> $3) = $4
             ${scopeClauses.length > 0 ? `AND ${scopeClauses.join(' AND ')}` : ''}
           ORDER BY r.updated_at DESC
           LIMIT 25`,
          scopeParams
        )
      ).rows.map((r) => ({
        id: r.id,
        name: canReadName ? r.name : r.id,
        record_number: canReadNumber ? r.record_number : null,
        updated_at: r.updated_at
      }));
      relatedLists.push({
        objectApiName: rel.object_api_name,
        objectLabel: rel.object_label,
        lookupFieldApiName: rel.field_api_name,
        lookupFieldLabel: rel.field_label,
        records: rows
      });
    }

    const approvals = (
      await client.query(
        `SELECT ar.id, ap.name AS process_name, ar.status, ar.summary, ar.current_step_order, ar.created_at, ar.resolved_at
         FROM sv_data.approval_request ar
         JOIN sv_data.approval_process_definition ap ON ap.tenant_id = ar.tenant_id AND ap.id = ar.process_id
         WHERE ar.tenant_id = $1
           AND ar.record_id = $2
           AND (
             $3::boolean
             OR ar.submitted_by = $4
             OR EXISTS (
               SELECT 1 FROM sv_data.approval_step_instance si
               WHERE si.tenant_id = ar.tenant_id
                 AND si.approval_request_id = ar.id
                 AND si.assigned_user_id = $4
             )
           )
         ORDER BY ar.created_at DESC LIMIT 20`,
        [tenantId, recordId, isAdmin, ctx.userId]
      )
    ).rows;

    const canViewWorkflowHistory = isAdmin && ctx.effectivePermissions.includes('admin.automation');
    const executions = canViewWorkflowHistory
      ? (
          await client.query(
            `SELECT we.id, wd.name AS workflow_name, we.workflow_id, we.trigger_type, we.status, we.started_at, we.completed_at, we.created_at
             FROM sv_data.workflow_execution we
             JOIN sv_data.workflow_definition wd ON wd.tenant_id = we.tenant_id AND wd.id = we.workflow_id
             WHERE we.tenant_id = $1 AND we.record_id = $2
             ORDER BY we.created_at DESC LIMIT 20`,
            [tenantId, recordId]
          )
        ).rows
      : [];

    const tasks = (
      await client.query(
        `SELECT id, title, priority, status, due_date::text, created_at
         FROM sv_data.workflow_task
         WHERE tenant_id = $1
           AND record_id = $2
           AND ($3::boolean OR assigned_to_user_id = $4 OR created_by_user_id = $4)
         ORDER BY created_at DESC LIMIT 20`,
        [tenantId, recordId, isAdmin, ctx.userId]
      )
    ).rows;

    return {
      record: detail.record,
      history: detail.history,
      relatedLists,
      approvals,
      executions,
      tasks
    };
  }
}
