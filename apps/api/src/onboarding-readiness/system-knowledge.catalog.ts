import type {
  VyaparAiLanguage,
  VyaparAiPageContextDto,
  VyaparAiSystemKnowledgeEntryDto
} from '@sv/shared-types';

export const SYSTEM_KNOWLEDGE_VERSION = '2027.01-vyapar-ai-2.0';

const SENSITIVE_KEY_PATTERN = /(password|secret|token|totp|otp|cookie|api[_-]?key|authorization|session|pin|cvv)/i;
const SECRET_VALUE_PATTERN = /(password|secret|token|totp|api[_-]?key|bearer)\s*[:=]\s*\S+/gi;

export const SYSTEM_KNOWLEDGE_CATALOG: ReadonlyArray<VyaparAiSystemKnowledgeEntryDto & { keywords: string[] }> = [
  {
    key: 'company_setup',
    module: 'Setup & Organization',
    title: 'Organization, Branches, Warehouses & Financial Years',
    description:
      'Every Smart Vyapar tenant requires an active Organization, at least one Branch, a Warehouse linked to that Branch, and an open non-overlapping Financial Year.',
    businessProcess: [
      'Open Setup -> Company & Structure.',
      'Verify or create the primary Organization and set base currency (INR).',
      'Create Branches and Warehouses (stock ledger tracks inventory per warehouse).',
      'Configure Financial Year dates cleanly without overlaps and initialize Accounting Books.'
    ],
    requiredPermissions: ['admin.org.manage', 'accounting.accounts.manage'],
    objectApiNames: ['organization', 'branch', 'warehouse', 'financial_year'],
    dependencies: ['Active tenant membership and Admin MFA (aal2) when policy requires it.'],
    navigationRoute: 'setup-company',
    implemented: true,
    keywords: ['organization', 'branch', 'warehouse', 'financial year', 'fy', 'company', 'setup', 'overlap']
  },
  {
    key: 'onboarding_smart_import',
    module: 'M11 Onboarding & Smart Import',
    title: 'Operational Bootstrap & Validated Bulk CSV/XLSX Import',
    description:
      'Seed default units, GST rates, and starter accounts via Operational Bootstrap, then import 14 master and opening entities via CSV or XLSX with Validate-before-Commit previews.',
    businessProcess: [
      'Run Operational Bootstrap in Setup -> Go-Live Readiness.',
      'Download blank or filled CSV/XLSX sample templates.',
      'Import strictly in order: Units -> Categories -> Brands -> Tax Rates -> Products -> Customers -> Suppliers -> Price Books -> Opening Stock & Opening Balances.',
      'Resolve missing dependencies inline and re-run Validate before Commit.'
    ],
    requiredPermissions: ['onboarding.wizard.manage', 'import.execute', 'inventory.opening_stock.post'],
    objectApiNames: ['unit_of_measure', 'product_category', 'brand', 'tax_rate', 'product', 'customer', 'supplier'],
    dependencies: ['Open Financial Year and active Warehouse required for Opening Stock & Opening AR/AP.'],
    navigationRoute: 'setup-onboarding',
    implemented: true,
    keywords: ['import', 'csv', 'xlsx', 'excel', 'bootstrap', 'opening stock', 'opening balance', 'wizard', 'template']
  },
  {
    key: 'master_data_pricing',
    module: 'M10.1 Master Data & Pricing',
    title: 'Products, Customers, Suppliers, Units, Tax Rates & Price Books',
    description:
      'Manage item catalogs, HSN/SAC codes, GST CGST/SGST/IGST rates, multi-UOM conversions, customer credit terms, and multi-tier price books.',
    businessProcess: [
      'Define base Unit of Measurement and Tax Rate before creating Products.',
      'Assign Price Books for retail/wholesale/distributor tiers.',
      'Clone draft products cleanly or archive/restore unused masters without breaking ledger references.'
    ],
    requiredPermissions: ['products.create', 'products.update', 'customers.create', 'suppliers.create', 'pricing.create', 'tax.create'],
    objectApiNames: ['product', 'customer', 'supplier', 'unit_of_measure', 'tax_rate', 'price_book'],
    dependencies: ['Units & Tax Rates must exist before Product creation.'],
    navigationRoute: 'products',
    implemented: true,
    keywords: ['product', 'customer', 'supplier', 'unit', 'uom', 'price book', 'tax', 'gst', 'hsn', 'clone', 'archive']
  },
  {
    key: 'inventory_warehouse',
    module: 'M10.2 Inventory & Warehouse',
    title: 'Stock Ledger, Transfers, Reservations, Batches & Physical Counts',
    description:
      'All inventory changes move exclusively through InventoryTransactionService. Supports sellable/reserved/damaged/expired buckets, inter-warehouse transfers, and stock counts.',
    businessProcess: [
      'Post Opening Stock or Goods Receipt to increase warehouse stock.',
      'Reserve stock for approved sales orders or release expired reservations.',
      'Create Stock Transfers across authorized warehouses and complete Physical Stock Counts.'
    ],
    requiredPermissions: ['inventory.read', 'inventory.transaction.create', 'inventory.adjust', 'inventory.transfer.manage'],
    objectApiNames: ['inventory_transaction', 'stock_transfer', 'physical_stock_count', 'warehouse_location'],
    dependencies: ['Operator requires explicit Branch and Warehouse assignments to transact.'],
    navigationRoute: 'stock-overview',
    implemented: true,
    keywords: ['stock', 'inventory', 'warehouse', 'transfer', 'reservation', 'batch', 'expiry', 'count', 'insufficient']
  },
  {
    key: 'purchase_procure_to_pay',
    module: 'M10.3 Purchase (Procure-to-Pay)',
    title: 'Purchase Orders, Goods Receipts (GRN), Invoices & Debit Notes',
    description:
      'Create and approve Purchase Orders, receive stock once via Goods Receipt (GRN), match Purchase Invoices without double-receiving inventory, and post Purchase Returns / Debit Notes.',
    businessProcess: [
      'Create Draft Purchase Order -> Submit & Approve.',
      'Post Goods Receipt (GRN) to credit inventory valuation once.',
      'Match Purchase Invoice against posted GRN and settle Supplier Payments via Accounting Vouchers.'
    ],
    requiredPermissions: ['purchase.order.create', 'purchase.order.approve', 'purchase.receipt.post', 'purchase.invoice.post'],
    objectApiNames: ['purchase_order', 'goods_receipt', 'purchase_invoice', 'purchase_return'],
    dependencies: ['Requires active Supplier, Warehouse, and Open Accounting Period.'],
    navigationRoute: 'purchase-orders',
    implemented: true,
    keywords: ['purchase', 'po', 'grn', 'goods receipt', 'supplier bill', 'debit note', 'vendor', 'procure']
  },
  {
    key: 'sales_pos',
    module: 'M10.4 Sales & POS (Order-to-Cash)',
    title: 'Quotations, Sales Orders, Deliveries, GST Tax Invoices, POS & Returns',
    description:
      'Convert Quotations or create Sales Orders, dispatch Deliveries, issue GST Invoices without deducting delivery-backed stock twice, and process Sales Returns preserving original issue cost.',
    businessProcess: [
      'Select Customer & Warehouse and resolve pricing via Price Book.',
      'Approve Sales Order (or enforce credit limit / discount override approvals).',
      'Dispatch Delivery -> Derive Tax Invoice -> Record Receipt & Allocate Open Items.'
    ],
    requiredPermissions: ['sales.order.create', 'sales.approve', 'sales.delivery.post', 'sales.invoice.post', 'sales.pos'],
    objectApiNames: ['sales_quotation', 'sales_order', 'sales_delivery', 'sales_invoice', 'sales_return'],
    dependencies: ['Sufficient sellable warehouse stock, Customer credit limit compliance, Open Accounting Period.'],
    navigationRoute: 'sales-orders',
    implemented: true,
    keywords: ['sales', 'order', 'quotation', 'delivery', 'invoice', 'pos', 'billing', 'credit limit', 'return']
  },
  {
    key: 'accounting_banking',
    module: 'M10.5 Accounting & Bank Reconciliation',
    title: 'Double-Entry Journals, Vouchers, Open Items, Trial Balance & Bank Recon',
    description:
      'Maintains balanced double-entry journals (SUM(debit) === SUM(credit)) using exact BigInt scaled arithmetic, AP/AR allocations, period locks, and bank statement matching.',
    businessProcess: [
      'Initialize Chart of Accounts and verify OPEN accounting periods.',
      'Post Journals or Payment/Receipt/Contra Vouchers with maker-checker approval.',
      'Allocate receipts/payments to open invoices and reconcile imported bank statements.'
    ],
    requiredPermissions: ['accounting.read', 'accounting.accounts.manage', 'accounting.journal.create', 'accounting.voucher.create', 'accounting.period.manage'],
    objectApiNames: ['accounting_account', 'accounting_journal', 'accounting_voucher', 'accounting_period', 'bank_account'],
    dependencies: ['Open Financial Year and OPEN accounting period matching voucher/journal date.'],
    navigationRoute: 'accounting-dashboard',
    implemented: true,
    keywords: ['accounting', 'journal', 'voucher', 'trial balance', 'profit', 'loss', 'cash flow', 'bank', 'reconcile', 'period', 'ledger']
  },
  {
    key: 'distribution_sfa',
    module: 'M10.6 / M10.6.1 Distribution & Field Sales',
    title: 'Territories, Beats, Outlet Visits, Schemes, Claims & Targets',
    description:
      'Manage field hierarchies, beats and outlet visits, PRIMARY/SECONDARY/BOTH trade schemes, claim reimbursements via Accounting, and sales targets.',
    businessProcess: [
      'Configure Territories, Routes/Beats, and Outlets.',
      'Publish approved Schemes and Targets.',
      'Book secondary orders, log Collections, and settle approved Claims.'
    ],
    requiredPermissions: ['distribution.read', 'distribution.territory.manage', 'distribution.route.manage', 'distribution.claim.manage'],
    objectApiNames: ['distribution_territory', 'distribution_route', 'distribution_order', 'distribution_scheme', 'distribution_claim'],
    dependencies: ['Distribution feature entitlement and branch/warehouse operator scope.'],
    navigationRoute: 'distribution-dashboard',
    implemented: true,
    keywords: ['distribution', 'territory', 'route', 'beat', 'scheme', 'claim', 'target', 'sfa', 'collection']
  },
  {
    key: 'customization_automation',
    module: 'M07 / M08 Customization & Automation',
    title: 'Custom Objects, Page Layouts, Approval Rules & Declarative Workflows',
    description:
      'Create published custom business objects, enforce field-level security (effectiveRead/effectiveEdit), configure maker-checker approvals, and run safe declarative JSON-AST workflows.',
    businessProcess: [
      'Define custom objects & fields in Setup -> Object Manager and publish.',
      'Assign profile/permission-set object & field permissions.',
      'Configure declarative approval rules and workflow transitions without custom eval scripts.'
    ],
    requiredPermissions: ['admin.customization', 'admin.automation'],
    objectApiNames: ['custom_object_definition', 'workflow_definition', 'approval_process'],
    dependencies: ['Customization / Automation feature entitlements and Admin MFA (aal2) where required.'],
    navigationRoute: 'setup-objects',
    implemented: true,
    keywords: ['custom object', 'page layout', 'workflow', 'approval', 'automation', 'field security', 'fls']
  },
  {
    key: 'security_mfa_rbac',
    module: 'Enterprise Security, RBAC & Tri-State MFA',
    title: 'Users, Roles, Profiles, Permission Sets & Tenant MFA Policies',
    description:
      'Zero-trust access control combining PostgreSQL FORCE RLS, canonical RBAC profiles/permission sets, branch/warehouse scopes, and tenant MFA policy (REQUIRED / OPTIONAL / DISABLED).',
    businessProcess: [
      'Platform Admin sets tenant MFA policy (REQUIRED / OPTIONAL / DISABLED).',
      'Tenant Admins invite users, assign license seats, roles, profiles, permission sets, and branch/warehouse scope.',
      'Users manage personal TOTP enrollment & active sessions inside Setup -> Security Center.'
    ],
    requiredPermissions: ['admin.users.manage', 'core.context.read'],
    objectApiNames: ['user', 'membership', 'profile', 'permission_set'],
    dependencies: ['Available tenant license seats; Platform Admin stays strictly isolated from tenant data.'],
    navigationRoute: 'setup-security',
    implemented: true,
    keywords: ['security', 'mfa', 'totp', 'aal2', 'permission', 'role', 'profile', '403', 'session', 'user']
  },
  {
    key: 'gst_boundaries',
    module: 'Statutory Boundaries & Unimplemented Integrations',
    title: 'GST Calculation vs E-Invoicing / E-Way Bill / Messaging Limits',
    description:
      'Smart Vyapar RDMS computes CGST, SGST, and IGST with HSN/SAC tax snapshots cleanly, but live NIC/GSTN e-Invoice IRN generation, e-Way Bill portal APIs, GSTN return filing, SMS/WhatsApp dispatch, and external MCP transport are not yet active.',
    businessProcess: [
      'Use Tax Rates and GSTIN configuration for accurate invoice tax calculation.',
      'Use Trial Balance / Sales / Purchase CSV exports for offline GST return preparation.'
    ],
    requiredPermissions: ['tax.read'],
    objectApiNames: ['tax_rate'],
    dependencies: ['Planned post-Phase 1 statutory integration milestone.'],
    navigationRoute: 'tax',
    implemented: false,
    limitations:
      'NIC e-Invoice IRN, e-Way Bill government APIs, automated GSTN filing, external SMS/WhatsApp notifications, and live MCP server execution are NOT implemented.',
    keywords: ['e-invoice', 'einvoice', 'irn', 'eway', 'e-way', 'gstn', 'gstr', 'whatsapp', 'sms', 'mcp', 'limitation', 'not implemented']
  }
];

export function sanitizePageContext(
  pageContext?: VyaparAiPageContextDto | null
): VyaparAiPageContextDto | null {
  if (!pageContext || typeof pageContext !== 'object') return null;
  const cleanSummary: Record<string, string> = {};
  if (pageContext.formFieldsSummary && typeof pageContext.formFieldsSummary === 'object') {
    for (const [k, v] of Object.entries(pageContext.formFieldsSummary).slice(0, 15)) {
      if (SENSITIVE_KEY_PATTERN.test(k)) continue;
      if (typeof v !== 'string') continue;
      cleanSummary[k.slice(0, 48)] = v.replace(SECRET_VALUE_PATTERN, '$1=[REDACTED]').slice(0, 120);
    }
  }
  return {
    activeRoute: typeof pageContext.activeRoute === 'string' ? pageContext.activeRoute.slice(0, 80) : undefined,
    activeModule: typeof pageContext.activeModule === 'string' ? pageContext.activeModule.slice(0, 60) : undefined,
    financialYearCode:
      typeof pageContext.financialYearCode === 'string' ? pageContext.financialYearCode.slice(0, 32) : null,
    selectedRecord:
      pageContext.selectedRecord && typeof pageContext.selectedRecord === 'object'
        ? {
            entityType: String(pageContext.selectedRecord.entityType ?? '').slice(0, 48),
            id: String(pageContext.selectedRecord.id ?? '').slice(0, 64),
            label: pageContext.selectedRecord.label
              ? String(pageContext.selectedRecord.label).slice(0, 100)
              : undefined
          }
        : null,
    validationErrors: Array.isArray(pageContext.validationErrors)
      ? pageContext.validationErrors
          .slice(0, 8)
          .map((e) => String(e).replace(SECRET_VALUE_PATTERN, '$1=[REDACTED]').slice(0, 200))
      : undefined,
    formFieldsSummary: Object.keys(cleanSummary).length > 0 ? cleanSummary : undefined
  };
}

export function searchSystemKnowledge(
  query: string,
  routeContext?: string | null,
  limit = 4
): VyaparAiSystemKnowledgeEntryDto[] {
  const lower = query.toLowerCase();
  const routeLower = (routeContext ?? '').toLowerCase();
  const tokens = lower.split(/[^a-z0-9_-]+/).filter((t) => t.length >= 2);

  const scored = SYSTEM_KNOWLEDGE_CATALOG.map((entry) => {
    let score = 0;
    if (routeLower && (entry.navigationRoute.includes(routeLower) || routeLower.includes(entry.navigationRoute))) {
      score += 4;
    }
    for (const kw of entry.keywords) {
      if (lower.includes(kw)) score += 6;
    }
    for (const tok of tokens) {
      if (entry.title.toLowerCase().includes(tok)) score += 2;
      if (entry.description.toLowerCase().includes(tok)) score += 1;
      if (entry.module.toLowerCase().includes(tok)) score += 2;
    }
    return { entry, score };
  })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  return scored.map(({ entry: { keywords: _kw, ...rest } }) => rest);
}

export function formatSystemKnowledgeAnswer(
  entries: VyaparAiSystemKnowledgeEntryDto[],
  language: VyaparAiLanguage,
  pageContext: VyaparAiPageContextDto | null
): {
  answer: string;
  steps: string[];
  navigationLinks: Array<{ label: string; route: string }>;
} {
  if (entries.length === 0) {
    const fallback =
      language === 'hi'
        ? 'कृपया मॉड्यूल, फॉर्म फ़ील्ड या अनुमति का नाम बताएं ताकि मैं सटीक सिस्टम मार्गदर्शन दे सकूं।'
        : language === 'hinglish'
          ? 'Kripya module ya feature ka naam batayein jisse main exact system guidance aur navigation bata sakun.'
          : 'Ask about any Smart Vyapar RDMS module, setup requirement, permission, record lifecycle, or feature boundary for verified system documentation.';
    return {
      answer: fallback,
      steps: ['Try asking: "What permissions are needed for purchase orders?" or "Are e-Way Bills implemented?"'],
      navigationLinks: [{ label: 'Go-Live Readiness', route: 'setup-onboarding' }]
    };
  }

  const primary = entries[0]!;
  const boundaryNote = primary.implemented
    ? ''
    : ` Limitation: ${primary.limitations ?? 'Not implemented in current Phase 1 release.'}`;
  const ctxNote = pageContext?.financialYearCode ? ` Current Financial Year context: ${pageContext.financialYearCode}.` : '';

  const answer =
    language === 'hi'
      ? `${primary.title}: ${primary.description}${boundaryNote}${ctxNote}`
      : language === 'hinglish'
        ? `${primary.title}: ${primary.description}${boundaryNote}${ctxNote}`
        : `${primary.title}: ${primary.description}${boundaryNote}${ctxNote}`;

  const steps = [
    ...primary.businessProcess.slice(0, 4),
    `Required permissions: ${primary.requiredPermissions.join(', ')}`
  ];

  const navigationLinks = entries
    .map((e) => ({ label: e.title.split(':')[0]!.slice(0, 40), route: e.navigationRoute }))
    .filter((v, i, arr) => arr.findIndex((x) => x.route === v.route) === i);

  return { answer, steps, navigationLinks };
}
