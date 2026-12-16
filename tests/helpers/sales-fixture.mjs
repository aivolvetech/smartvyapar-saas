import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { createBaUserWithSession } from './better-auth-qa.mjs';

const keys = [
  'ADMIN_DATABASE_URL',
  'AUTH_DATABASE_URL',
  'TENANT_DATABASE_URL',
  'PLATFORM_DATABASE_URL',
  'WORKER_DATABASE_URL'
];
const localQa = keys.every((key) => {
  if (!process.env[key]) return false;
  const { hostname, pathname } = new URL(process.env[key]);
  return ['127.0.0.1', 'localhost'].includes(hostname) && pathname === '/smartvyapar_m103_qa';
});
const apiPort = process.env.SV_TEST_API_PORT ?? '3344';
if (!/^3[0-9]{3}$/.test(apiPort)) throw new Error('Invalid QA API port');
const baseUrl = `http://127.0.0.1:${apiPort}`;
const origin = 'http://127.0.0.1:5173';
const features = [
  'sales_orders',
  'sales_invoices',
  'sales_returns',
  'pos',
  'customer_management',
  'pricing_management',
  'tax_configuration',
  'purchase_orders',
  'purchase_invoices',
  'purchase_returns',
  'inventory',
  'warehouse_management',
  'product_catalog',
  'supplier_management',
  'accounting'
];
const grants = [
  'sales.read',
  'sales.order.create',
  'sales.order.edit',
  'sales.approve',
  'sales.reserve',
  'sales.delivery.post',
  'sales.invoice.post',
  'sales.pos',
  'sales.pos.manage',
  'sales.discount.override',
  'sales.price.override',
  'sales.credit.override',
  'sales.credit.manage',
  'sales.return',
  'sales.credit.issue',
  'sales.credit.allocate',
  'sales.cancel',
  'sales.reverse',
  'sales.cost.read',
  'pricing.read',
  'customers.read',
  'admin.customization',
  'admin.automation',
  'core.context.read',
  'core.preference.write',
  'purchase.settings.manage',
  'purchase.read',
  'purchase.cost.read',
  'purchase.order.create',
  'purchase.order.edit',
  'purchase.order.approve',
  'purchase.receipt.post',
  'purchase.invoice.post',
  'purchase.return.post',
  'purchase.debit_note.create',
  'purchase.reverse',
  'purchase.cancel',
  'products.read',
  'suppliers.read',
  'inventory.read',
  'inventory.transaction.create',
  'inventory.post',
  'inventory.reverse',
  'inventory.cost.read',
  'accounting.read',
  'accounting.accounts.manage',
  'accounting.journal.create',
  'accounting.journal.post',
  'accounting.journal.reverse',
  'accounting.reports.read'
];

async function startApi() {
  const api = spawn(process.execPath, ['apps/api/dist/main.js'], {
    env: { ...process.env, PORT: apiPort, BETTER_AUTH_URL: baseUrl },
    stdio: ['ignore', 'inherit', 'inherit']
  });
  for (let attempt = 0; attempt < 75 && api.exitCode === null; attempt++) {
    if (
      await fetch(baseUrl + '/v1/health/ready')
        .then((r) => r.ok)
        .catch(() => false)
    )
      return api;
    await sleep(100);
  }
  api.kill();
  throw new Error('Purchase QA API failed readiness');
}

async function stopApi(api) {
  if (api && api.exitCode === null) {
    const stopped = once(api, 'exit');
    api.kill();
    await stopped;
  }
}

async function fixture(admin, auth, onCredentials) {
  const suffix = randomBytes(5).toString('hex');
  const password = randomBytes(18).toString('base64url');
  const owner = await createBaUserWithSession(
    auth,
    admin,
    baseUrl,
    origin,
    `m104-owner-${suffix}@test.invalid`,
    password
  );
  const approver = await createBaUserWithSession(
    auth,
    admin,
    baseUrl,
    origin,
    `m104-approver-${suffix}@test.invalid`,
    password
  );
  const outsider = await createBaUserWithSession(
    auth,
    admin,
    baseUrl,
    origin,
    `m104-outsider-${suffix}@test.invalid`,
    password
  );
  if (onCredentials) onCredentials({ password, owner });
  const tenant = randomUUID();
  const otherTenant = randomUUID();
  const organization = randomUUID();
  const branch = randomUUID();
  const warehouse = randomUUID();
  const secondWarehouse = randomUUID();
  const supplier = randomUUID();
  const product = randomUUID();
  const uom = randomUUID();
  const plan = (
    await admin.query('SELECT id FROM sv_control.subscription_plan ORDER BY max_seats DESC LIMIT 1')
  ).rows[0].id;
  const license = (
    await admin.query("SELECT id FROM sv_control.license_type WHERE code='full_business_user'")
  ).rows[0].id;
  const purchaseFeatures = (
    await admin.query(`SELECT code FROM sv_control.feature_catalog
    WHERE code IN ('purchase_orders','purchase_invoices','purchase_returns') AND implementation_available ORDER BY code`)
  ).rows;
  assert.deepEqual(
    purchaseFeatures.map((row) => row.code),
    ['purchase_invoices', 'purchase_orders', 'purchase_returns']
  );
  for (const [id, slug, users] of [
    [
      tenant,
      `qa-sales-${suffix}`,
      [
        [owner.id, 'OWNER'],
        [approver.id, 'ADMIN'],
        [outsider.id, 'OPERATOR']
      ]
    ],
    [otherTenant, `qa-foreign-${suffix}`, [[outsider.id, 'OWNER']]]
  ]) {
    await admin.query(
      "INSERT INTO sv_control.tenant (id,slug,name,status) VALUES ($1,$2,$2,'ACTIVE')",
      [id, slug]
    );
    await admin.query(
      `INSERT INTO sv_control.subscription (tenant_id,plan_id,status,billing_cycle,starts_at,ends_at)
      VALUES ($1,$2,'ACTIVE','MONTHLY',now()-interval '1 day',now()+interval '30 days')`,
      [id, plan]
    );
    await admin.query(
      `INSERT INTO sv_control.license (tenant_id,status,seats,expires_at,license_type_id)
      VALUES ($1,'ACTIVE',10,now()+interval '30 days',$2)`,
      [id, license]
    );
    await admin.query(
      `INSERT INTO sv_control.tenant_license_allocation (tenant_id,license_type_id,allocated_seats,active)
      VALUES ($1,$2,10,true)`,
      [id, license]
    );
    for (const feature of features) {
      await admin.query(
        'INSERT INTO sv_control.entitlement (tenant_id,feature_code,enabled) VALUES ($1,$2,true)',
        [id, feature]
      );
    }
    for (const [user, role] of users) {
      await admin.query(
        'INSERT INTO sv_control.membership (tenant_id,user_id,role,active,grants) VALUES ($1,$2,$3,true,$4)',
        [id, user, role, role === 'OPERATOR' ? ['purchase.read', 'sales.read'] : grants]
      );
      await admin.query(
        `INSERT INTO sv_control.license_assignment
        (tenant_id,user_id,status,license_type_id,expires_at,assigned_by) VALUES ($1,$2,'ACTIVE',$3,now()+interval '30 days',$2)`,
        [id, user, license]
      );
    }
  }
  await admin.query(
    `INSERT INTO sv_data.organization (id,tenant_id,code,name,legal_name)
    VALUES ($1,$2,'QA','QA organization','QA organization')`,
    [organization, tenant]
  );
  await admin.query(
    `INSERT INTO sv_data.branch (id,tenant_id,organization_id,code,name)
    VALUES ($1,$2,$3,'QA','QA branch')`,
    [branch, tenant, organization]
  );
  await admin.query(
    `INSERT INTO sv_data.warehouse (id,tenant_id,organization_id,branch_id,code,name)
    VALUES ($1,$3,$4,$5,'QA','QA warehouse'),($2,$3,$4,$5,'QA2','QA secondary warehouse')`,
    [warehouse, secondWarehouse, tenant, organization, branch]
  );
  await admin.query(
    `INSERT INTO sv_data.user_branch_assignment (tenant_id,user_id,branch_id)
    VALUES ($1,$2,$3)`,
    [tenant, outsider.id, branch]
  );
  await admin.query(
    `INSERT INTO sv_data.user_warehouse_assignment (tenant_id,user_id,warehouse_id)
    VALUES ($1,$2,$3)`,
    [tenant, outsider.id, secondWarehouse]
  );
  await admin.query(
    `INSERT INTO sv_data.financial_year (tenant_id,organization_id,code,starts_on,ends_on)
    VALUES ($1,$2,'QA FY',current_date-30,current_date+30)`,
    [tenant, organization]
  );
  await admin.query(
    `INSERT INTO sv_data.supplier (id,tenant_id,supplier_code,normalized_code,name,normalized_name,
    owner_user_id,created_by,updated_by) VALUES ($1,$2,'QA-S','qa-s','QA supplier','qa supplier',$3,$3,$3)`,
    [supplier, tenant, owner.id]
  );
  await admin.query(
    `INSERT INTO sv_data.unit_of_measure (id,tenant_id,code,normalized_code,name,normalized_name,created_by,updated_by)
    VALUES ($1,$2,'EA','ea','Each','each',$3,$3)`,
    [uom, tenant, owner.id]
  );
  await admin.query(
    `INSERT INTO sv_data.product (id,tenant_id,product_code,normalized_code,name,normalized_name,
    base_uom_id,owner_user_id,created_by,updated_by) VALUES ($1,$2,'QA-P','qa-p','QA product','qa product',$3,$4,$4,$4)`,
    [product, tenant, uom, owner.id]
  );
  const customer = randomUUID();
  await admin.query(
    `INSERT INTO sv_data.customer(id,tenant_id,customer_code,normalized_code,name,normalized_name,credit_limit,credit_period_days,owner_user_id,created_by,updated_by) VALUES($1,$2,'QA-C','qa-c','QA customer','qa customer',100000,30,$3,$3,$3)`,
    [customer, tenant, owner.id]
  );
  await admin.query('UPDATE sv_data.product SET selling_price=10 WHERE tenant_id=$1 AND id=$2', [
    tenant,
    product
  ]);
  return {
    customer,
    secondWarehouse,
    tenant,
    tenantName: `qa-sales-${suffix}`,
    otherTenant,
    owner,
    approver,
    outsider,
    organization,
    branch,
    warehouse,
    supplier,
    product,
    uom
  };
}

export { localQa, baseUrl, origin, startApi, stopApi, fixture };
