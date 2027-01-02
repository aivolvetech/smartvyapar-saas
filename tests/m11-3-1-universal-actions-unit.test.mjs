import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { planActionIntentDeterministically } from '../apps/api/dist/onboarding-readiness/action-nlp-planner.helper.js';
import { BusinessActionRegistryService } from '../apps/api/dist/onboarding-readiness/business-action-registry.service.js';

function createRegistryWithStubs() {
  const noop = {};
  return new BusinessActionRegistryService(
    noop,
    noop,
    noop,
    noop,
    noop,
    noop,
    noop,
    noop,
    noop,
    noop,
    noop,
    noop,
    noop,
    noop,
    noop,
    noop
  );
}

test('M11.3.1 registry preserves all 33 baseline actions and adds universal domain coverage', () => {
  const registry = createRegistryWithStubs();
  const defs = registry.listAllDefinitions();
  assert.ok(defs.length >= 56, `Expected >= 56 actions, got ${defs.length}`);

  const ids = new Set(defs.map((d) => d.actionId));
  for (const required of [
    'master_data.create_product',
    'master_data.create_uom',
    'master_data.create_tax_rate',
    'master_data.add_customer_address',
    'master_data.create_price_book',
    'master_data.delete_unused_record',
    'sales.create_order',
    'sales.update_draft_order',
    'sales.create_delivery',
    'sales.create_return',
    'sales.create_credit_note',
    'sales.reverse_invoice',
    'purchase.create_order',
    'purchase.update_draft_order',
    'purchase.create_invoice',
    'purchase.create_return',
    'purchase.create_debit_note',
    'purchase.reverse_document',
    'inventory.create_opening_stock',
    'inventory.create_goods_receipt_or_issue',
    'inventory.reverse_transaction',
    'inventory.transition_transfer',
    'inventory.release_reservation',
    'inventory.create_stock_count',
    'accounting.initialize_books',
    'accounting.create_and_post_journal',
    'accounting.create_voucher',
    'accounting.create_bank_account',
    'organization.toggle_user_status',
    'organization.assign_user_scope',
    'distribution.create_route',
    'distribution.transition_order',
    'distribution.create_target',
    'distribution.create_claim',
    'custom_object.create_record',
    'custom_object.update_record',
    'custom_object.archive_record',
    'data_import.smart_import'
  ]) {
    assert.ok(ids.has(required), `Missing action ${required}`);
  }
});

test('M11.3.1 reconciles HIGH/CRITICAL risk levels with mandatory MFA (aal2) enforcement', () => {
  const registry = createRegistryWithStubs();
  const cfg = {
    tenant_id: '00000000-0000-0000-0000-000000000001',
    ai_enabled: true,
    action_agent_enabled: true,
    multi_step_workflow_enabled: true,
    allowed_action_categories: [],
    restricted_action_categories: [],
    provider_mode: 'DETERMINISTIC',
    monthly_request_quota: 500,
    requests_this_month: 0,
    daily_rate_limit: 60,
    retention_days: 30,
    estimated_cost_usd: '0',
    provider_model: null,
    allow_external_data_sharing: false,
    concurrent_limit: 3,
    input_cost_per_1k_usd: '0',
    output_cost_per_1k_usd: '0'
  };
  const ownerCtx = {
    tenantId: cfg.tenant_id,
    userId: '00000000-0000-0000-0000-000000000002',
    role: 'OWNER',
    grants: [],
    effectivePermissions: [],
    licenseStatus: 'ACTIVE',
    subscriptionStatus: 'ACTIVE',
    licenseTypeId: 'lt-1',
    licenseTypeCode: 'ENTERPRISE',
    isReadOnly: false,
    allowedModules: [],
    allowedOrganizations: [],
    allowedBranches: [],
    allowedWarehouses: []
  };

  for (const def of registry.listAllDefinitions()) {
    if (def.riskLevel === 'HIGH' || def.riskLevel === 'CRITICAL') {
      assert.throws(
        () => registry.assertActionAuthorized(ownerCtx, cfg, def, { requireMfaNow: true, actorAal: 'aal1' }),
        /requires MFA verification \(aal2\)/i,
        `Expected HIGH/CRITICAL action ${def.actionId} to reject aal1`
      );
      assert.doesNotThrow(() =>
        registry.assertActionAuthorized(ownerCtx, cfg, def, { requireMfaNow: true, actorAal: 'aal2' })
      );
    }
  }
});

test('M11.3.1 NLP planner recognizes extended Sales, Purchase, and Custom Object intents', () => {
  const upd = planActionIntentDeterministically('Update draft sales order SO-0001 with product Biscuit 12 pcs');
  assert.equal(upd.kind, 'SINGLE_ACTION');
  assert.equal(upd.actionId, 'sales.update_draft_order');

  const ret = planActionIntentDeterministically('Create sales return against invoice INV-0005 for 5 pcs');
  assert.equal(ret.kind, 'SINGLE_ACTION');
  assert.equal(ret.actionId, 'sales.create_return');

  const pi = planActionIntentDeterministically('Create purchase invoice for PO-0002');
  assert.equal(pi.kind, 'SINGLE_ACTION');
  assert.equal(pi.actionId, 'purchase.create_invoice');

  const co = planActionIntentDeterministically('Create record in vehicle_inspection_c');
  assert.equal(co.kind, 'SINGLE_ACTION');
  assert.equal(co.actionId, 'custom_object.create_record');
  assert.equal(co.rawInput.objectApiName, 'vehicle_inspection_c');
});

test('M11.3.1 regression: all 66 AI action permissions exist in SQL permission catalog and delegated roles authorize cleanly', () => {
  const migDir = 'packages/database/migrations';
  const seeded = new Set();
  for (const f of fs.readdirSync(migDir).filter((x) => x.endsWith('.sql'))) {
    const sql = fs.readFileSync(path.join(migDir, f), 'utf8');
    for (const m of sql.matchAll(/\(\s*'([a-z0-9_]+\.[a-z0-9_.]+)'\s*,/g)) {
      seeded.add(m[1]);
    }
  }
  const registry = createRegistryWithStubs();
  for (const def of registry.listAllDefinitions()) {
    for (const perm of def.requiredPermissions) {
      assert.ok(seeded.has(perm), `Action ${def.actionId} declares unseeded permission ${perm}`);
    }
  }
  const accountantCtx = {
    tenantId: '00000000-0000-0000-0000-000000000001',
    userId: '00000000-0000-0000-0000-000000000009',
    role: 'OPERATOR',
    grants: ['accounting.voucher.create'],
    effectivePermissions: ['accounting.voucher.create'],
    licenseStatus: 'ACTIVE',
    subscriptionStatus: 'ACTIVE',
    licenseTypeId: 'lt-1',
    licenseTypeCode: 'ENTERPRISE',
    isReadOnly: false,
    allowedModules: [],
    allowedOrganizations: [],
    allowedBranches: [],
    allowedWarehouses: []
  };
  assert.equal(
    registry.isPermissionGranted(accountantCtx, registry.getDefinition('accounting.create_voucher').requiredPermissions),
    true
  );
  assert.equal(
    registry.isPermissionGranted(accountantCtx, registry.getDefinition('sales.create_order').requiredPermissions),
    false
  );
});

test('M11.3.1 NLP planner regression: parses Section 9 business prompts including comma-separated quantities and vouchers', () => {
  const prod = planActionIntentDeterministically('Create a product QA Product A with UOM PCS.');
  assert.equal(prod.kind, 'SINGLE_ACTION');
  assert.equal(prod.actionId, 'master_data.create_product');
  assert.equal(prod.rawInput.name, 'QA Product A');
  assert.equal(prod.rawInput.uom, 'PCS');

  const so = planActionIntentDeterministically('Create a sales order for QA Customer with Product A, quantity 5.');
  assert.equal(so.kind, 'SINGLE_ACTION');
  assert.equal(so.actionId, 'sales.create_order');
  assert.equal(so.rawInput.customerRef, 'QA Customer');
  assert.equal(so.rawInput.lines?.[0]?.productRef, 'Product A');
  assert.equal(so.rawInput.lines?.[0]?.quantity, '5');

  const wh = planActionIntentDeterministically('Create a warehouse named QA Warehouse.');
  assert.equal(wh.kind, 'SINGLE_ACTION');
  assert.equal(wh.actionId, 'organization.create_warehouse');
  assert.equal(wh.rawInput.name, 'QA Warehouse');

  const upd = planActionIntentDeterministically('Update the draft sales order quantity to 10.');
  assert.equal(upd.kind, 'SINGLE_ACTION');
  assert.equal(upd.actionId, 'sales.update_draft_order');

  const voucher = planActionIntentDeterministically('Create a customer payment voucher.');
  assert.equal(voucher.kind, 'SINGLE_ACTION');
  assert.equal(voucher.actionId, 'accounting.create_voucher');
  assert.equal(voucher.rawInput.voucherType, 'PAYMENT');
  assert.equal(voucher.rawInput.partyType, 'CUSTOMER');
});
