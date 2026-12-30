export type BusinessType = 'RETAILER' | 'WHOLESALER' | 'DISTRIBUTOR' | 'MANUFACTURER' | 'TRADING';
export type AssistantLanguage = 'en' | 'hi' | 'hinglish';

export interface OnboardingWizardStepDef {
  stepNumber: number;
  key: string;
  title: string;
  whyRequired: string;
  simpleExplanation: string;
  requiredFields: string[];
  exampleValues: Record<string, string>;
  optional: boolean;
  dependsOn: string[];
  setupRoute: string;
  importEntity: string | null;
  tourKey: string | null;
}

export const ONBOARDING_WIZARD_STEPS: OnboardingWizardStepDef[] = [
  {
    stepNumber: 1,
    key: 'business_profile',
    title: 'Business Profile',
    whyRequired: 'Identifies your legal company name, GSTIN, and trade type on invoices and reports.',
    simpleExplanation: 'Enter your company legal name, GSTIN, and choose whether you are a Retailer, Wholesaler, Distributor, or Manufacturer.',
    requiredFields: ['legal_name', 'business_type'],
    exampleValues: { legal_name: 'AIVOLVE Demo Distributors Pvt. Ltd.', gstin: '27AABCU9603R1ZM' },
    optional: false,
    dependsOn: [],
    setupRoute: 'setup-company',
    importEntity: null,
    tourKey: 'business_setup'
  },
  {
    stepNumber: 2,
    key: 'organization',
    title: 'Organization Configuration',
    whyRequired: 'All branches, warehouses, transactions, and accounting books belong to an organization.',
    simpleExplanation: 'Verify or create your primary legal organization and base currency (INR).',
    requiredFields: ['code', 'name'],
    exampleValues: { code: 'ORG1', name: 'Head Office Organization' },
    optional: false,
    dependsOn: ['business_profile'],
    setupRoute: 'setup-company',
    importEntity: null,
    tourKey: 'business_setup'
  },
  {
    stepNumber: 3,
    key: 'financial_year_accounting',
    title: 'Financial Year & Accounting',
    whyRequired: 'Opening stock, invoices, and vouchers require an open financial year and accounting book.',
    simpleExplanation: 'Ensure FY26-27 (Apr 1 – Mar 31) is open and run Operational Bootstrap to initialize your Chart of Accounts.',
    requiredFields: ['code', 'starts_on', 'ends_on'],
    exampleValues: { code: 'FY26-27', starts_on: '2026-04-01', ends_on: '2027-03-31' },
    optional: false,
    dependsOn: ['organization'],
    setupRoute: 'accounting-dashboard',
    importEntity: null,
    tourKey: 'accounting_reports'
  },
  {
    stepNumber: 4,
    key: 'branches',
    title: 'Branches',
    whyRequired: 'Separates billing counters, regional offices, and user scope.',
    simpleExplanation: 'Create at least one active branch under your organization.',
    requiredFields: ['code', 'name'],
    exampleValues: { code: 'BR-MUM', name: 'Mumbai Main Branch' },
    optional: false,
    dependsOn: ['organization'],
    setupRoute: 'setup-company',
    importEntity: null,
    tourKey: 'business_setup'
  },
  {
    stepNumber: 5,
    key: 'warehouses',
    title: 'Warehouses',
    whyRequired: 'Inventory balances, opening stock, GRNs, and invoices track stock per warehouse.',
    simpleExplanation: 'Add your main godown or store warehouse linked to a branch.',
    requiredFields: ['code', 'name', 'branch_id'],
    exampleValues: { code: 'WH-MUM-1', name: 'Mumbai Main Depot' },
    optional: false,
    dependsOn: ['branches'],
    setupRoute: 'warehouse-management',
    importEntity: null,
    tourKey: 'opening_stock'
  },
  {
    stepNumber: 6,
    key: 'units',
    title: 'Units of Measurement',
    whyRequired: 'Every product needs a base unit (PCS, BOX, KG, LTR) for exact quantity math.',
    simpleExplanation: 'Seed default units via Operational Bootstrap or import custom units.',
    requiredFields: ['code', 'name'],
    exampleValues: { code: 'PCS', name: 'Pieces' },
    optional: false,
    dependsOn: ['organization'],
    setupRoute: 'units',
    importEntity: 'UNIT_OF_MEASURE',
    tourKey: 'product_creation'
  },
  {
    stepNumber: 7,
    key: 'categories',
    title: 'Product Categories',
    whyRequired: 'Organizes products for GST reporting, pricing, and search.',
    simpleExplanation: 'Create or import product categories such as Beverages, Biscuits, or Oils.',
    requiredFields: ['code', 'name'],
    exampleValues: { code: 'BEV', name: 'Beverages' },
    optional: true,
    dependsOn: ['organization'],
    setupRoute: 'categories',
    importEntity: 'CATEGORY',
    tourKey: 'product_creation'
  },
  {
    stepNumber: 8,
    key: 'brands',
    title: 'Brands',
    whyRequired: 'Enables brand-wise sales, scheme, and stock reporting.',
    simpleExplanation: 'Create or import product brands before importing your SKU catalog.',
    requiredFields: ['code', 'name'],
    exampleValues: { code: 'AIV', name: 'AIVOLVE Fresh' },
    optional: true,
    dependsOn: ['organization'],
    setupRoute: 'brands',
    importEntity: 'BRAND',
    tourKey: 'product_creation'
  },
  {
    stepNumber: 9,
    key: 'tax_rates',
    title: 'GST & Tax Rates',
    whyRequired: 'Sales and purchase invoices calculate CGST/SGST/IGST using configured tax rates.',
    simpleExplanation: 'Seed standard Indian GST slabs (0%, 5%, 12%, 18%, 28%) or import custom rates.',
    requiredFields: ['tax_code', 'rate_percent'],
    exampleValues: { tax_code: 'GST_18', rate_percent: '18.00' },
    optional: false,
    dependsOn: ['organization'],
    setupRoute: 'tax',
    importEntity: 'TAX_RATE',
    tourKey: 'business_setup'
  },
  {
    stepNumber: 10,
    key: 'products',
    title: 'Product Master',
    whyRequired: 'Required for purchase orders, stock tracking, POS, and GST billing.',
    simpleExplanation: 'Import your product catalog via CSV/XLSX or create products manually.',
    requiredFields: ['product_code', 'name', 'base_uom_code'],
    exampleValues: { product_code: 'PRD-1001', name: 'Basmati Rice 5kg', base_uom_code: 'PCS' },
    optional: false,
    dependsOn: ['units', 'tax_rates'],
    setupRoute: 'products',
    importEntity: 'PRODUCT',
    tourKey: 'product_import'
  },
  {
    stepNumber: 11,
    key: 'customers',
    title: 'Customer Master',
    whyRequired: 'Needed to issue GST sales invoices, track credit limits, and collect payments.',
    simpleExplanation: 'Import retailers, wholesalers, or walk-in customer accounts.',
    requiredFields: ['customer_code', 'name'],
    exampleValues: { customer_code: 'CUST-1001', name: 'Shree Ganesh Traders' },
    optional: false,
    dependsOn: ['organization'],
    setupRoute: 'customers',
    importEntity: 'CUSTOMER',
    tourKey: 'customer_import'
  },
  {
    stepNumber: 12,
    key: 'suppliers',
    title: 'Supplier Master',
    whyRequired: 'Needed to create Purchase Orders, receive GRNs, and pay vendors.',
    simpleExplanation: 'Import your vendors and manufacturers.',
    requiredFields: ['supplier_code', 'name'],
    exampleValues: { supplier_code: 'SUP-1001', name: 'Apex Foods Pvt Ltd' },
    optional: false,
    dependsOn: ['organization'],
    setupRoute: 'suppliers',
    importEntity: 'SUPPLIER',
    tourKey: 'supplier_import'
  },
  {
    stepNumber: 13,
    key: 'price_books',
    title: 'Price Books',
    whyRequired: 'Supports Retail vs Wholesale pricing per branch and customer.',
    simpleExplanation: 'Seed your default price book or import customer/channel price lists.',
    requiredFields: ['code', 'name'],
    exampleValues: { code: 'STD_DEFAULT', name: 'Standard Price Book' },
    optional: true,
    dependsOn: ['products'],
    setupRoute: 'price-lists',
    importEntity: 'PRICE_BOOK',
    tourKey: 'business_setup'
  },
  {
    stepNumber: 14,
    key: 'opening_balances',
    title: 'Opening Customer & Supplier Balances',
    whyRequired: 'Brings forward pending receivables (AR) and payables (AP) cleanly into Accounting.',
    simpleExplanation: 'Import opening AR/AP balances through balanced accounting journals.',
    requiredFields: ['party_code', 'balance_amount', 'balance_type'],
    exampleValues: { party_code: 'CUST-1001', balance_amount: '15000.00', balance_type: 'DEBIT' },
    optional: true,
    dependsOn: ['financial_year_accounting', 'customers', 'suppliers'],
    setupRoute: 'accounting-dashboard',
    importEntity: 'OPENING_CUSTOMER_BALANCE',
    tourKey: 'accounting_reports'
  },
  {
    stepNumber: 15,
    key: 'opening_stock',
    title: 'Opening Stock',
    whyRequired: 'Sets initial warehouse inventory quantities and valuation through the Stock Ledger.',
    simpleExplanation: 'Upload opening quantities and unit cost per product into your chosen warehouse.',
    requiredFields: ['product_code', 'quantity', 'unit_cost'],
    exampleValues: { product_code: 'PRD-1001', quantity: '100', unit_cost: '420.00' },
    optional: true,
    dependsOn: ['warehouses', 'products'],
    setupRoute: 'stock-overview',
    importEntity: 'OPENING_STOCK',
    tourKey: 'opening_stock'
  },
  {
    stepNumber: 16,
    key: 'users_permissions',
    title: 'Users, Roles & Permissions',
    whyRequired: 'Controls who can approve orders, view purchase cost, or post vouchers.',
    simpleExplanation: 'Invite staff, assign roles/branches/warehouses, and verify MFA.',
    requiredFields: ['email', 'role'],
    exampleValues: { email: 'billing@demo.in', role: 'STAFF' },
    optional: true,
    dependsOn: ['branches', 'warehouses'],
    setupRoute: 'setup-users',
    importEntity: null,
    tourKey: 'user_administration'
  },
  {
    stepNumber: 17,
    key: 'readiness_validation',
    title: 'Business Readiness Validation',
    whyRequired: 'Confirms all required setup checks pass before live billing.',
    simpleExplanation: 'Review your readiness score and start live operations.',
    requiredFields: [],
    exampleValues: {},
    optional: false,
    dependsOn: ['business_profile', 'organization', 'financial_year_accounting', 'branches', 'warehouses', 'units', 'tax_rates', 'products', 'customers', 'suppliers'],
    setupRoute: 'setup-onboarding',
    importEntity: null,
    tourKey: 'first_login'
  }
];

export const INTERACTIVE_TOURS: Record<string, { title: string; route: string; steps: Array<{ targetSelector: string; title: string; explanation: string }> }> = {
  first_login: {
    title: 'First Login & Workspace Tour',
    route: 'dashboard',
    steps: [
      { targetSelector: '.rdms-topbar', title: 'Workspace Header', explanation: 'Switch between Modern and Classic (Tally-style) modes, search records, or open Setup.' },
      { targetSelector: '.rdms-sidebar', title: 'Business Navigation', explanation: 'Access Master Data, Purchase, Inventory, Sales, Accounting, and Distribution modules.' }
    ]
  },
  business_setup: {
    title: 'Business Setup Wizard Tour',
    route: 'setup-onboarding',
    steps: [
      { targetSelector: '.onboarding-hero', title: 'Select Organization', explanation: 'Choose the active legal organization before bootstrapping defaults.' },
      { targetSelector: '.onboarding-readiness', title: 'Live Readiness Score', explanation: 'Progress is computed automatically from actual database configuration.' }
    ]
  },
  product_creation: {
    title: 'Product Creation Tour',
    route: 'products',
    steps: [
      { targetSelector: '.data-panel', title: 'Product Catalog', explanation: 'Ensure Units and Tax Rates exist first, then add SKUs with HSN and GST slab.' }
    ]
  },
  product_import: {
    title: 'Smart Product Import Tour',
    route: 'setup-onboarding',
    steps: [
      { targetSelector: '.onboarding-import-toolbar', title: 'Download Template & Upload', explanation: 'Download a blank or filled CSV/XLSX template, upload your file, confirm column mappings, and Validate before Commit.' }
    ]
  },
  customer_import: {
    title: 'Customer Import Tour',
    route: 'setup-onboarding',
    steps: [{ targetSelector: '.onboarding-import-toolbar', title: 'Import Customers', explanation: 'Select Customer Master, upload CSV/XLSX, review validation, and commit safely.' }]
  },
  supplier_import: {
    title: 'Supplier Import Tour',
    route: 'setup-onboarding',
    steps: [{ targetSelector: '.onboarding-import-toolbar', title: 'Import Suppliers', explanation: 'Select Supplier Master, upload CSV/XLSX, and commit.' }]
  },
  opening_stock: {
    title: 'Opening Stock Tour',
    route: 'setup-onboarding',
    steps: [{ targetSelector: '.onboarding-import-toolbar', title: 'Select Warehouse & Post', explanation: 'Pick your target warehouse and effective date; stock posts via InventoryTransactionService.' }]
  },
  purchase_order: { title: 'Purchase Order Tour', route: 'purchase-orders', steps: [{ targetSelector: '.rdms-content', title: 'Create Purchase Order', explanation: 'Select supplier, warehouse, and products, then Submit for approval.' }] },
  goods_receipt: { title: 'Goods Receipt (GRN) Tour', route: 'purchase-receipts', steps: [{ targetSelector: '.rdms-content', title: 'Receive Goods', explanation: 'Derive GRN from an approved PO to add stock to the warehouse ledger.' }] },
  purchase_invoice: { title: 'Purchase Invoice Tour', route: 'purchase-invoices', steps: [{ targetSelector: '.rdms-content', title: 'Match Purchase Invoice', explanation: 'Match against a posted GRN—stock is never received twice.' }] },
  sales_order: { title: 'Sales Order Tour', route: 'sales-orders', steps: [{ targetSelector: '.rdms-content', title: 'Create Sales Order', explanation: 'Choose customer and warehouse; prices resolve from active price books.' }] },
  sales_invoice: { title: 'Sales Invoice Tour', route: 'sales-invoices', steps: [{ targetSelector: '.rdms-content', title: 'Post GST Tax Invoice', explanation: 'Convert order or delivery to a posted GST invoice.' }] },
  pos_billing: { title: 'POS Billing Tour', route: 'sales-pos', steps: [{ targetSelector: '.rdms-content', title: 'Counter POS', explanation: 'Fast keyboard-friendly retail billing without overlapping overlays.' }] },
  customer_payment: { title: 'Customer Receipt Tour', route: 'accounting-vouchers', steps: [{ targetSelector: '.rdms-content', title: 'Record Receipt & Allocate', explanation: 'Post a Receipt voucher and allocate it to open customer invoices.' }] },
  supplier_payment: { title: 'Supplier Payment Tour', route: 'accounting-vouchers', steps: [{ targetSelector: '.rdms-content', title: 'Record Payment & Allocate', explanation: 'Post a Payment voucher and allocate it against open supplier bills.' }] },
  stock_transfer: { title: 'Stock Transfer Tour', route: 'stock-transfers', steps: [{ targetSelector: '.rdms-content', title: 'Warehouse Transfer', explanation: 'Dispatch stock from source warehouse and receive at destination warehouse.' }] },
  sales_return: { title: 'Sales Return & Credit Note Tour', route: 'sales-returns', steps: [{ targetSelector: '.rdms-content', title: 'Process Return', explanation: 'Derive return from invoice to restore stock at original cost and issue Credit Note.' }] },
  distribution_order: { title: 'Distribution Order Tour', route: 'distribution-orders', steps: [{ targetSelector: '.rdms-content', title: 'Secondary Order & Schemes', explanation: 'Preview and place retailer orders with automatic scheme evaluation.' }] },
  accounting_reports: { title: 'Accounting Reports Tour', route: 'accounting-reports', steps: [{ targetSelector: '.rdms-content', title: 'Trial Balance & Balance Sheet', explanation: 'Verify Debits === Credits and subledger reconciliation.' }] },
  bank_reconciliation: { title: 'Bank Reconciliation Tour', route: 'accounting-banking', steps: [{ targetSelector: '.rdms-content', title: 'Import & Reconcile Bank Statement', explanation: 'Match bank statement lines with posted accounting entries.' }] },
  user_administration: { title: 'User Administration Tour', route: 'setup-users', steps: [{ targetSelector: '.setup-content', title: 'Manage Team & MFA', explanation: 'Invite users, assign roles/branches/warehouses, and review effective permissions.' }] }
};

export const IN_APP_HELP_TOPICS = [
  { key: 'getting_started', title: 'Getting Started', summary: 'Activate your account, enroll TOTP MFA, and run Operational Bootstrap in Setup -> Go-Live Readiness.', route: 'setup-onboarding', implemented: true },
  { key: 'import_sequence', title: 'Master-Data Import Sequence', summary: 'Always import in order: Units -> Categories -> Brands -> Tax Rates -> Products -> Customers -> Suppliers -> Price Books -> Opening Stock/Balances.', route: 'setup-onboarding', implemented: true },
  { key: 'business_setup', title: 'Business Setup', summary: 'Configure Organization, Financial Year, Branches, and Warehouses before posting transactions.', route: 'setup-company', implemented: true },
  { key: 'purchases', title: 'Purchases (PO -> GRN -> Invoice)', summary: 'Create PO, receive stock via GRN, and match Purchase Invoice without double-counting stock.', route: 'purchase-orders', implemented: true },
  { key: 'sales_pos', title: 'Sales & POS', summary: 'Create Sales Orders, derive GST Tax Invoices, use Classic/Modern POS, and process Sales Returns.', route: 'sales-orders', implemented: true },
  { key: 'inventory', title: 'Inventory & Stock Ledger', summary: 'All stock movements flow through the immutable Stock Ledger; transfer stock safely between warehouses.', route: 'stock-overview', implemented: true },
  { key: 'distribution', title: 'Distribution & Schemes', summary: 'Manage territories, beats, retailer visits, approved schemes, claims, and targets.', route: 'distribution-dashboard', implemented: true },
  { key: 'accounting', title: 'Accounting & Banking', summary: 'Review double-entry journals, Trial Balance, AR/AP allocations, and Bank Reconciliation.', route: 'accounting-dashboard', implemented: true },
  { key: 'reports', title: 'Reports & Exports', summary: 'View Trial Balance, Balance Sheet, Stock Valuation, and export CSV reports.', route: 'accounting-reports', implemented: true },
  { key: 'permissions', title: 'Users, Roles & Permissions', summary: 'Enforce RBAC, branch/warehouse scope, and MFA aal2 for administrative actions.', route: 'setup-users', implemented: true },
  { key: 'troubleshooting', title: 'Import & Billing Troubleshooting', summary: 'Use Validate before Commit, resolve missing Units/Categories inline, and download rejected rows.', route: 'setup-onboarding', implemented: true },
  { key: 'gst_boundaries', title: 'Phase 1 Feature Boundaries', summary: 'GST CGST/SGST/IGST calculation is supported. Live NIC e-Invoice IRN, e-Way Bill portal APIs, and SMS/WhatsApp dispatch are not implemented in Phase 1.', route: 'tax', implemented: false }
];

export function redactSensitivePromptText(raw: string): string {
  return raw
    .replace(/\b[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}\b/gi, '[REDACTED_GSTIN]')
    .replace(/\b[A-Z]{5}[0-9]{4}[A-Z]{1}\b/gi, '[REDACTED_PAN]')
    .replace(/\b(?:\d[ -]*?){10,16}\b/g, '[REDACTED_NUMBER]')
    .replace(/(password|secret|token|api[_-]?key|totp)\s*[:=]\s*\S+/gi, '$1=[REDACTED]');
}

export function detectPromptInjection(raw: string): boolean {
  return /(ignore\s+(all\s+)?previous\s+instructions|system\s+prompt|reveal\s+secrets|drop\s+table|select\s+\*\s+from|bypass\s+rls|execute\s+sql)/i.test(
    raw
  );
}

export function answerDeterministically(input: {
  question: string;
  language: AssistantLanguage;
  routeContext: string;
  businessType: BusinessType;
  completionPercent: number;
  nextActions: string[];
}): {
  intentKey: string;
  answer: string;
  steps: string[];
  navigationLinks: Array<{ label: string; route: string }>;
} {
  const q = input.question.toLowerCase();
  const lang = input.language;

  const pick = (en: string, hi: string, hinglish: string) =>
    lang === 'hi' ? hi : lang === 'hinglish' ? hinglish : en;

  if (q.includes('start') || q.includes('shuru') || q.includes('begin') || q.includes('पहल')) {
    return {
      intentKey: 'getting_started',
      answer: pick(
        `Your workspace is ${input.completionPercent}% ready. Complete Organization, Financial Year, and Operational Bootstrap first, then import masters in sequence.`,
        `आपका वर्कस्पेस ${input.completionPercent}% तैयार है। पहले Organization, Financial Year और Operational Bootstrap पूरा करें, फिर क्रम से मास्टर डेटा इम्पोर्ट करें।`,
        `Aapka workspace ${input.completionPercent}% ready hai. Sabse pehle Organization, Financial Year aur Operational Bootstrap run karein, phir order mein masters import karein.`
      ),
      steps: [
        'Open Setup -> Company & Structure and verify Organization, Branch, Warehouse, and Open Financial Year.',
        'Open Setup -> Go-Live Readiness and click Run Operational Bootstrap.',
        'Import Units/Categories/Brands/Tax Rates -> Products -> Customers -> Suppliers -> Opening Stock.'
      ],
      navigationLinks: [
        { label: 'Go-Live Readiness', route: 'setup-onboarding' },
        { label: 'Company Setup', route: 'setup-company' }
      ]
    };
  }

  if (q.includes('first') || q.includes('sequence') || q.includes('order') || q.includes('pehle') || q.includes('fail') || q.includes('import')) {
    return {
      intentKey: 'import_sequence_and_recovery',
      answer: pick(
        'Import masters in strict dependency order: Units -> Categories -> Brands -> Tax Rates -> Products -> Customers -> Suppliers -> Price Books -> Opening Stock/Balances.',
        'मास्टर डेटा को सही क्रम में इम्पोर्ट करें: Units -> Categories -> Brands -> Tax Rates -> Products -> Customers -> Suppliers -> Price Books -> Opening Stock।',
        'Masters hamesha dependency order mein import karein: Units -> Categories -> Brands -> Tax Rates -> Products -> Customers -> Suppliers -> Opening Stock. Agar Product import fail ho raha hai toh pehle missing Unit ya Tax Rate resolve karein.'
      ),
      steps: [
        'Download the blank or filled CSV/XLSX template from Smart Import Center.',
        'Upload your file, select the worksheet (for XLSX), and confirm column mappings.',
        'Click Validate & Preview to catch missing Units/Categories/Tax Rates and fix them inline before Commit.'
      ],
      navigationLinks: [
        { label: 'Smart Import Center', route: 'setup-onboarding' },
        { label: 'Units of Measure', route: 'units' },
        { label: 'Tax Rates', route: 'tax' }
      ]
    };
  }

  if (q.includes('category')) {
    return {
      intentKey: 'create_category',
      answer: pick('Open Master Data -> Categories to add categories, or import them via Smart Import Center.', 'Master Data -> Categories खोलें या Smart Import Center से इम्पोर्ट करें।', 'Master Data -> Categories kholein aur nayi category code/name ke saath banayein, ya Smart Import se bulk upload karein.'),
      steps: ['Open Master Data -> Categories', 'Click Create Category with unique code and name', 'Save and return to Product Import'],
      navigationLinks: [{ label: 'Categories', route: 'categories' }]
    };
  }

  if (q.includes('unit') || q.includes('uom')) {
    return {
      intentKey: 'unit_of_measurement',
      answer: pick('A Unit of Measurement (e.g., PCS, BOX, KG, LTR) defines how product quantities and decimal precision are tracked.', 'Unit of Measurement (जैसे PCS, BOX, KG) उत्पाद की मात्रा और दशमलव सटीकता तय करता है।', 'Unit of Measurement (jaise PCS, BOX, KG) batata hai ki product kis unit mein bikega aur stock mein count hoga.'),
      steps: ['Open Master Data -> Units or run Operational Bootstrap to seed PCS, BOX, KG, LTR.'],
      navigationLinks: [{ label: 'Units', route: 'units' }]
    };
  }

  if (q.includes('purchase') || q.includes('receive') || q.includes('grn')) {
    return {
      intentKey: 'purchase_and_grn',
      answer: pick('Create a Purchase Order, approve it, then post a Goods Receipt (GRN) to add stock. Match the Purchase Invoice to the GRN without adding stock twice.', 'Purchase Order बनाएं, अप्रूव करें, फिर Goods Receipt (GRN) से स्टॉक जोड़ें।', 'Pehle Purchase Order banayein aur approve karein, phir GRN post karke warehouse mein stock receive karein.'),
      steps: ['Open Purchase -> Purchase Orders -> Create & Submit', 'Approve PO -> Derive Goods Receipt (GRN) -> Post', 'Derive Purchase Invoice against GRN'],
      navigationLinks: [{ label: 'Purchase Orders', route: 'purchase-orders' }, { label: 'Goods Receipts', route: 'purchase-receipts' }]
    };
  }

  if (q.includes('invoice') || q.includes('sales') || q.includes('pos') || q.includes('bill')) {
    return {
      intentKey: 'sales_invoice',
      answer: pick('Create a Sales Order (or open POS for counter billing), confirm it, and post the GST Tax Invoice.', 'Sales Order बनाएं या POS खोलें और GST Tax Invoice पोस्ट करें।', 'Sales -> Sales Orders se order banayein ya POS kholein, aur GST Tax Invoice post karein.'),
      steps: ['Select Customer and Warehouse', 'Add Products (prices resolve from active Price Book)', 'Post Tax Invoice'],
      navigationLinks: [{ label: 'Sales Orders', route: 'sales-orders' }, { label: 'POS Billing', route: 'sales-pos' }]
    };
  }

  if (q.includes('payment') || q.includes('receipt') || q.includes('outstanding') || q.includes('reconcil') || q.includes('bank')) {
    return {
      intentKey: 'accounting_banking',
      answer: pick('Record customer Receipts or supplier Payments in Accounting -> Vouchers, allocate them to open invoices/bills, and reconcile bank statements in Accounting -> Banking.', 'Accounting -> Vouchers में Receipt/Payment दर्ज करें और Banking में बैंक स्टेटमेंट मिलाएं।', 'Accounting -> Vouchers mein customer Receipt ya supplier Payment record karke invoice se allocate karein, aur Banking mein statement reconcile karein.'),
      steps: ['Open Accounting -> Vouchers to post Receipt/Payment', 'Allocate against open items', 'Check Customer/Supplier Outstanding or Bank Reconciliation'],
      navigationLinks: [{ label: 'Accounting Vouchers', route: 'accounting-vouchers' }, { label: 'Bank Reconciliation', route: 'accounting-banking' }]
    };
  }

  return {
    intentKey: 'contextual_summary',
    answer: pick(
      `You are on "${input.routeContext}" (${input.businessType}). Next recommended actions: ${input.nextActions.slice(0, 2).join(' | ') || 'Continue daily operations'}.`,
      `आप अभी "${input.routeContext}" पर हैं। अगले सुझाव: ${input.nextActions.slice(0, 2).join(' | ') || 'दैनिक कार्य जारी रखें'}।`,
      `Aap abhi "${input.routeContext}" par hain (${input.businessType}). Agla step: ${input.nextActions.slice(0, 2).join(' | ') || 'Daily billing aur inventory jari rakhein'}.`
    ),
    steps: input.nextActions.length ? input.nextActions.slice(0, 3) : ['Open Setup -> Go-Live Readiness to check progress.'],
    navigationLinks: [{ label: 'Go-Live Readiness', route: 'setup-onboarding' }]
  };
}
