import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const {
  MAX_CSV_ROWS,
  normalizeCsvHeader,
  parseCsvBoolean,
  parseCsvText,
  sanitizeCsvCell
} = await import('../apps/api/dist/onboarding-readiness/csv-import.helper.js');

test('M10.9 unit: parseCsvText parses RFC 4180 quoted fields, escaped quotes, and BOM', () => {
  const csv = '\uFEFFProduct Code,Name,Description\r\nPRD-1,"Rice, 5kg","Best ""A+"" Grade"\r\n';
  const parsed = parseCsvText(csv);
  assert.deepEqual(parsed.headers, ['product_code', 'name', 'description']);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].rowNumber, 2);
  assert.deepEqual(parsed.rows[0].values, {
    product_code: 'PRD-1',
    name: 'Rice, 5kg',
    description: 'Best "A+" Grade'
  });
});

test('M10.9 unit: parseCsvText rejects empty, duplicate headers, unterminated quotes, and row overflow', () => {
  assert.throws(() => parseCsvText(''), /empty/);
  assert.throws(() => parseCsvText('a,b\n'), /at least one data row/);
  assert.throws(() => parseCsvText('Code,code\n1,2\n'), /Duplicate CSV header/);
  assert.throws(() => parseCsvText('a,b\n"unterminated,2\n'), /Unterminated/);

  const tooManyRows = ['code', ...Array.from({ length: MAX_CSV_ROWS + 1 }, (_, i) => `C-${i}`)].join('\n');
  assert.throws(() => parseCsvText(tooManyRows), /exceeds maximum/);
});

test('M10.9 unit: sanitizeCsvCell neutralizes spreadsheet formula prefixes', () => {
  assert.equal(sanitizeCsvCell('=CMD()'), "'=CMD()");
  assert.equal(sanitizeCsvCell('+1+1'), "'+1+1");
  assert.equal(sanitizeCsvCell('-2+3'), "'-2+3");
  assert.equal(sanitizeCsvCell('@SUM(A1)'), "'@SUM(A1)");
  assert.equal(sanitizeCsvCell('hello, world'), '"hello, world"');
  assert.equal(normalizeCsvHeader('  Base-UOM Code '), 'base_uom_code');
  assert.equal(parseCsvBoolean('YES'), true);
  assert.equal(parseCsvBoolean('0'), false);
  assert.throws(() => parseCsvBoolean('maybe'), /Invalid boolean/);
});

test('M10.9 unit: controller enforces verifyTenantContext and service never mutates inventory_balance directly', () => {
  const ctrlSrc = fs.readFileSync(
    path.resolve('apps/api/src/onboarding-readiness/onboarding-readiness.controller.ts'),
    'utf8'
  );
  const svcSrc = fs.readFileSync(
    path.resolve('apps/api/src/onboarding-readiness/onboarding-readiness.service.ts'),
    'utf8'
  );

  const routeCount = (ctrlSrc.match(/@(Get|Post|Patch|Put|Delete)\(/g) ?? []).length;
  const guardCount = (ctrlSrc.match(/verifyTenantContext\(/g) ?? []).length;
  assert.equal(routeCount, 5);
  assert.equal(guardCount, 6);

  const readinessRoute = ctrlSrc.match(/@Get\('readiness'\)[\s\S]*?@Post\('bootstrap'\)/)?.[0];
  assert.ok(readinessRoute, 'readiness route should be present');
  assert.match(readinessRoute, /category:\s*'CORE_TENANT'/);
  assert.match(readinessRoute, /requiredPermission:\s*'core\.context\.read'/);
  assert.match(readinessRoute, /admin:\s*false/);
  assert.doesNotMatch(readinessRoute, /admin:\s*true/);

  assert.match(ctrlSrc, /category:\s*'CORE_ADMIN'/);
  assert.match(ctrlSrc, /category:\s*'COMMERCIAL_MODULE'/);
  assert.match(ctrlSrc, /requireModuleImplemented:\s*true/);
  assert.match(ctrlSrc, /targetOrganizationId:/);
  assert.match(ctrlSrc, /targetWarehouseId:\s*data\.warehouseId/);
  assert.match(ctrlSrc, /requiredPermission:\s*'admin\.organization'/);
  assert.match(ctrlSrc, /'inventory\.opening\.post'/);
  assert.match(ctrlSrc, /'inventory\.transaction\.create'/);
  assert.doesNotMatch(ctrlSrc, /'admin\.org'/);
  assert.doesNotMatch(ctrlSrc, /'inventory\.transactions\.(create|post)'/);

  assert.match(svcSrc, /executeIdempotent\(/);
  assert.match(svcSrc, /this\.inventoryTx\.createTransaction\(/);
  assert.doesNotMatch(svcSrc, /INSERT\s+INTO\s+sv_data\.inventory_balance/i);
  assert.doesNotMatch(svcSrc, /UPDATE\s+sv_data\.inventory_balance/i);
});

const { evaluateEntitlementAccess } = await import('@sv/authorization');

test('M10.9 unit: authorization-denial regression for admin.organization, inventory.opening.post, and module entitlement', () => {
  const TENANT_A = '20000000-0000-4000-8000-000000000001';
  const USER_1 = '10000000-0000-4000-8000-000000000001';
  const baseInput = {
    identity: {
      id: USER_1,
      email: 'operator@example.com',
      emailVerified: true,
      status: 'ACTIVE',
      mfaLevel: 'aal2'
    },
    userActive: true,
    membership: { tenantId: TENANT_A, userId: USER_1, active: true },
    tenantActive: true,
    license: { tenantId: TENANT_A, status: 'ACTIVE', expiresAt: '2030-01-01T00:00:00Z' },
    feature: { tenantId: TENANT_A, enabled: true },
    subscription: { tenantId: TENANT_A, status: 'ACTIVE', endsAt: '2030-01-01T00:00:00Z' },
    userLicense: {
      tenantId: TENANT_A,
      userId: USER_1,
      active: true,
      expiresAt: '2030-01-01T00:00:00Z',
      allowedModules: ['inventory']
    },
    licenseType: {
      id: '40000000-0000-4000-8000-000000000099',
      code: 'inventory_user',
      active: true,
      allowedModules: ['inventory'],
      maxPermissions: 20,
      userCapacity: 100,
      apiAccess: true,
      desktopAccess: true,
      mobileAccess: true,
      isReadOnly: false
    },
    moduleCode: 'inventory',
    moduleImplemented: true,
    targetTenantId: TENANT_A,
    profilePermissions: ['inventory.read'],
    permissionSetGrants: [],
    now: Date.parse('2026-12-18T00:00:00Z')
  };

  // Operator without admin.organization is denied readiness/bootstrap
  const denyAdmin = evaluateEntitlementAccess({
    ...baseInput,
    moduleCode: undefined,
    feature: undefined,
    requiredPermission: 'admin.organization',
    write: false
  });
  assert.notEqual(denyAdmin, 'ALLOW');

  // Operator without inventory.opening.post is denied bulk opening stock COMMIT
  const denyOpening = evaluateEntitlementAccess({
    ...baseInput,
    requiredPermission: 'inventory.opening.post',
    write: true
  });
  assert.notEqual(denyOpening, 'ALLOW');

  // Read-only license is denied opening stock COMMIT even with permission
  const denyReadOnly = evaluateEntitlementAccess({
    ...baseInput,
    licenseType: { ...baseInput.licenseType, isReadOnly: true },
    profilePermissions: ['inventory.opening.post'],
    requiredPermission: 'inventory.opening.post',
    write: true
  });
  assert.notEqual(denyReadOnly, 'ALLOW');

  // Operator with inventory.opening.post, active license, and inventory module is allowed
  const allowOpening = evaluateEntitlementAccess({
    ...baseInput,
    profilePermissions: ['inventory.opening.post'],
    requiredPermission: 'inventory.opening.post',
    write: true
  });
  assert.equal(allowOpening, 'ALLOW');
});

test('Product CSV interprets explicit GST and stable master codes without guessing taxes', async () => {
  const { importMasterCode, matchImportedMaster, parseImportedGst } = await import('../apps/api/dist/onboarding-readiness/product-import.helper.js');
  assert.equal(parseImportedGst('GST_18'),'18.0000');
  assert.equal(parseImportedGst(' 5% '),'5.0000');
  assert.equal(parseImportedGst('0'),'0.0000');
  assert.equal(parseImportedGst('EXEMPT'),null);
  assert.throws(()=>parseImportedGst('101%'),/between 0 and 100/);
  assert.equal(importMasterCode('  Long Brand Name  ',40),'LONG_BRAND_NAME');
  assert.equal(importMasterCode('A'.repeat(50),24).length,24);
  assert.equal(matchImportedMaster([{id:'x',code:'BRAND_A',name:'Brand A'}],' brand a ').id,'x');
  assert.throws(()=>matchImportedMaster([{id:'x',code:'A',name:'B'},{id:'y',code:'B',name:'C'}],'B'),/Ambiguous/);
});

test('Product import provisions missing masters, reuses them, and preserves CSV fields in organization scope', async () => {
  const { OnboardingReadinessService } = await import('../apps/api/dist/onboarding-readiness/onboarding-readiness.service.js');
  const service = Object.create(OnboardingReadinessService.prototype);
  const rows = {unit_of_measure:[],product_category:[],brand:[],supplier:[]};
  const taxes=[], products=[], permissions=[], sqls=[];
  const ctx={tenantId:'tenant',userId:'actor'};
  const master=(name,code,id)=>({name,code,id,active:true,archived:false,organization_id:'org',branch_id:null});
  service.adapter={resolveScopeAndAssert:async()=>({organizationId:'org',branchId:null}),assertRecordScope:()=>{}};
  service.catalog={
    createUnit:async(_c,_t,_u,data)=>{const r=master(data.name,data.code,'u1'); rows.unit_of_measure.push(r);return r;},
    createCategory:async(_c,_t,_x,data)=>{const r=master(data.name,data.code,'c1'); rows.product_category.push(r);return r;},
    createBrand:async(_c,_t,_x,data)=>{const r=master(data.name,data.code,'b1'); rows.brand.push(r);return r;},
    listTaxRates:async()=>taxes,
    createTaxRate:async(_c,_t,_x,data)=>{const r={id:'t1',tax_code:data.taxCode,tax_type:data.taxType,rate_percent:data.ratePercent,cess_percent:'0.0000',effective_from:data.effectiveFrom,organization_id:'org',branch_id:null}; taxes.push(r);return r;},
    createProduct:async(_c,_t,_x,data)=>{products.push(data);return{id:'p'+products.length};}
  };
  service.party={createSupplier:async(_c,_t,_x,data)=>{const r=master(data.name,data.supplierCode,'s1');rows.supplier.push(r);return r;}};
  const client={query:async(sql,args)=>{sqls.push(sql);const table=sql.match(/FROM sv_data\.(unit_of_measure|product_category|brand|supplier)\b/)?.[1]; if(table){assert.equal(args[0],'tenant');return {rows:rows[table]};}return {rows:[]};}};
  const authorize=async(f,p,w)=>{permissions.push([f,p,w]);return ctx;};
  const values={product_code:'P001',name:'Example',category:'Food',brand:'Best Brand',uom:'Packets',manufacturer:'Maker',gst_rate:'18%',supplier:'Local Supplier',product_scheme_value:'10+1'};
  const result=await service.executeMasterDataImport(client,ctx,[{rowNumber:2,values},{rowNumber:3,values:{...values,product_code:'P002'}}],{entity:'PRODUCT',mode:'COMMIT',defaultOrganizationId:'org',defaultBranchId:'branch'},false,authorize);
  assert.equal(result.errorCount,0);
  assert.equal(result.validCount,2);
  assert.deepEqual(products.map(p=>[p.categoryId,p.brandId,p.baseUomId,p.taxRateId,p.primarySupplierId,p.manufacturer,p.productSchemeValue,p.organizationId,p.branchId]),Array(2).fill(['c1','b1','u1','t1','s1','Maker','10+1','org',null]));
  assert.equal(rows.unit_of_measure.length,1);assert.equal(rows.brand.length,1);assert.equal(taxes.length,1);assert.equal(rows.supplier.length,1);
  assert.equal(permissions.filter(p=>p[1]==='tax.create').length,1);
  assert.equal(permissions.filter(p=>p[1]==='suppliers.create').length,1);
  assert.ok(sqls.includes('RELEASE SAVEPOINT m10_9_csv_batch'));
  const template = service.getCsvTemplate('PRODUCT');
  const parsed = parseCsvText(template.content);
  assert.equal(parsed.rows[0].values.product_scheme_value,'10+1');
  assert.equal(parsed.rows[0].values.manufacturer,'Sample Manufacturer');
});

test('Product import stops on missing lookup permissions and validation rolls back', async () => {
  const { OnboardingReadinessService }=await import('../apps/api/dist/onboarding-readiness/onboarding-readiness.service.js');
  const service=Object.create(OnboardingReadinessService.prototype);
  const sqls=[];
  service.adapter={resolveScopeAndAssert:async()=>({organizationId:'org',branchId:null})};
  service.catalog={createProduct:async()=>{throw Error('must not create product');}};
  const client={query:async(sql)=>{sqls.push(sql);return{rows:sql.includes('unit_of_measure')?[{id:'u',code:'PCS',name:'Piece',active:true}]:[]};}};
  const result=await service.executeMasterDataImport(client,{tenantId:'tenant',userId:'actor'},[{rowNumber:2,values:{product_code:'A',name:'A',uom:'PCS',gst:'18'}}],{entity:'PRODUCT',mode:'VALIDATE',defaultOrganizationId:'org'},true,async()=>{throw Error('tax permission denied');});
  assert.equal(result.errorCount,1);
  assert.match(result.errors[0].message,/tax permission denied/);
  assert.equal(sqls.at(-1),'ROLLBACK TO SAVEPOINT m10_9_csv_batch');
});
