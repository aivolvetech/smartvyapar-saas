import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { createBaUserWithSession } from './helpers/better-auth-qa.mjs';
import { baseUrl, fixture, localQa, origin, startApi, stopApi } from './helpers/sales-fixture.mjs';

test(
  'M11.3.1 LIVE: Universal Business Actions, MFA aal2 Enforcement, Concurrent Confirm Race, Custom Objects & E2E Flow',
  {
    skip: localQa ? false : 'Requires disposable local QA database',
    timeout: 240_000
  },
  async () => {
    const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
    const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
    let api;

    try {
      api = await startApi();
      const f = await fixture(admin, auth);

      await admin.query(
        `INSERT INTO sv_control.entitlement(tenant_id, feature_code, enabled)
         SELECT $1, code, true FROM sv_control.feature_catalog
         ON CONFLICT (tenant_id, feature_code) DO UPDATE SET enabled = true`,
        [f.tenant]
      );
      await admin.query(
        `UPDATE sv_control.membership
         SET grants = grants || ARRAY[
           'core.context.read','ai.action.use','ai.workflow.execute',
           'products.create','products.update',
           'customers.create','suppliers.create',
           'master_data.create','pricing.create',
           'sales.order.create','sales.order.edit','sales.invoice.post',
           'purchase.order.create','purchase.order.edit','purchase.receipt.post','purchase.invoice.post',
           'inventory.transaction.create','accounting.accounts.manage'
         ]::text[]
         WHERE tenant_id = $1 AND user_id = $2`,
        [f.tenant, f.owner.id]
      );
      await admin.query(
        `INSERT INTO sv_control.ai_tenant_config
           (tenant_id, ai_enabled, bi_enabled, action_agent_enabled, multi_step_workflow_enabled, provider_mode)
         VALUES ($1, true, true, true, true, 'DETERMINISTIC')
         ON CONFLICT (tenant_id) DO UPDATE SET
           ai_enabled = true,
           bi_enabled = true,
           action_agent_enabled = true,
           multi_step_workflow_enabled = true,
           provider_mode = 'DETERMINISTIC'`,
        [f.tenant]
      );

      const postOwner = (path, body, cookie = f.owner.cookie) =>
        fetch(`${baseUrl}/v1${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie, origin },
          body: JSON.stringify(body)
        });

      // 1. Create custom UOM + unused product -> delete_unused_record (aal2 required for CRITICAL)
      const unusedPrev = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
          actionId: 'master_data.create_product',
          rawInput: { name: `Unused Prod ${randomUUID().slice(0, 6)}`, sellingPrice: '25' }
        })
      ).json();
      assert.equal(unusedPrev.plan.status, 'CONFIRMATION_REQUIRED');
      const unusedExec = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/${unusedPrev.plan.id}/confirm`, {
          confirmationToken: unusedPrev.plan.confirmationToken,
          payloadHash: unusedPrev.plan.payloadHash
        })
      ).json();
      assert.equal(unusedExec.status, 'SUCCEEDED');
      const unusedProdId = unusedExec.result.data.productId;

      // 2. Concurrent confirmation race test on a new product creation
      const racePrev = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
          actionId: 'master_data.create_product',
          rawInput: { name: `Race Prod ${randomUUID().slice(0, 6)}`, sellingPrice: '99' }
        })
      ).json();
      const [r1, r2] = await Promise.all([
        postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/${racePrev.plan.id}/confirm`, {
          confirmationToken: racePrev.plan.confirmationToken,
          payloadHash: racePrev.plan.payloadHash
        }),
        postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/${racePrev.plan.id}/confirm`, {
          confirmationToken: racePrev.plan.confirmationToken,
          payloadHash: racePrev.plan.payloadHash
        })
      ]);
      const statuses = [r1.status, r2.status].sort();
      assert.deepEqual(statuses, [201, 409]);

      // 3. CRITICAL action (delete_unused_record) succeeds for aal2 owner, and rejects aal1 outsider
      const delPrev = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
          actionId: 'master_data.delete_unused_record',
          rawInput: { entityType: 'PRODUCT', recordId: unusedProdId, reason: 'QA cleanup' }
        })
      ).json();
      assert.equal(delPrev.plan.requiresMfa, true);
      const delConfirm = await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/${delPrev.plan.id}/confirm`, {
        confirmationToken: delPrev.plan.confirmationToken,
        payloadHash: delPrev.plan.payloadHash
      });
      assert.equal(delConfirm.status, 201);
      const delExec = await delConfirm.json();
      assert.equal(delExec.status, 'SUCCEEDED');
      assert.equal(delExec.result.data.deleted, true);

      // Create a genuine aal1 session (without TOTP) to verify MFA (aal2) enforcement on HIGH/CRITICAL actions
      const baCtx = await auth.auth.$context;
      const aal1Email = `m1131-aal1-${randomUUID().slice(0, 8)}@test.invalid`;
      const aal1Pwd = `Pass!${randomUUID()}99`;
      const aal1User = await baCtx.internalAdapter.createUser({
        email: aal1Email,
        name: 'AAL1 Operator',
        emailVerified: true
      });
      await baCtx.internalAdapter.linkAccount({
        userId: aal1User.id,
        providerId: 'credential',
        accountId: aal1User.id,
        password: await baCtx.password.hash(aal1Pwd)
      });
      await admin.query(
        `INSERT INTO sv_auth.user (id, email, display_name, status, mfa_enabled)
         VALUES ($1, $2, 'AAL1 Operator', 'ACTIVE', false)
         ON CONFLICT (id) DO UPDATE SET status = 'ACTIVE', mfa_enabled = false`,
        [aal1User.id, aal1Email]
      );
      await admin.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
         VALUES ($1, $2, 'OPERATOR', true, ARRAY['core.context.read','ai.action.use','master_data.products.update']::text[])`,
        [f.tenant, aal1User.id]
      );
      await admin.query(
        `INSERT INTO sv_control.license_assignment (tenant_id, user_id, license_type_id, status, assigned_by)
         SELECT tenant_id, $2, license_type_id, 'ACTIVE', $3
         FROM sv_control.license_assignment WHERE tenant_id = $1 AND user_id = $3 LIMIT 1`,
        [f.tenant, aal1User.id, f.owner.id]
      );
      const aal1SignIn = await fetch(`${baseUrl}/api/auth/sign-in/email`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin },
        body: JSON.stringify({ email: aal1Email, password: aal1Pwd })
      });
      assert.equal(aal1SignIn.status, 200);
      const aal1Cookie = aal1SignIn.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

      const aal1PrevRes = await postOwner(
        `/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`,
        {
          actionId: 'master_data.delete_unused_record',
          rawInput: { entityType: 'PRODUCT', recordId: randomUUID(), reason: 'Should fail aal1' }
        },
        aal1Cookie
      );
      if (aal1PrevRes.status === 403) {
        assert.equal(aal1PrevRes.status, 403);
      } else {
        const aal1Prev = await aal1PrevRes.json();
        assert.equal(aal1Prev.plan.status, 'CONFIRMATION_REQUIRED');
        const aal1Confirm = await postOwner(
          `/tenants/${f.tenant}/m11/vyapar-ai/actions/${aal1Prev.plan.id}/confirm`,
          {
            confirmationToken: aal1Prev.plan.confirmationToken,
            payloadHash: aal1Prev.plan.payloadHash
          },
          aal1Cookie
        );
        assert.equal(aal1Confirm.status, 403);
      }

      // 4. Draft Sales Order create -> update_draft_order
      const soPrev = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
          actionId: 'sales.create_order',
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse,
          rawInput: {
            customerId: f.customer,
            lines: [{ productId: f.product, quantity: '10' }]
          }
        })
      ).json();
      assert.equal(soPrev.plan.status, 'CONFIRMATION_REQUIRED');
      const soExec = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/${soPrev.plan.id}/confirm`, {
          confirmationToken: soPrev.plan.confirmationToken,
          payloadHash: soPrev.plan.payloadHash,
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse
        })
      ).json();
      assert.equal(soExec.status, 'SUCCEEDED');

      const updPrev = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
          actionId: 'sales.update_draft_order',
          rawInput: {
            documentId: soExec.result.data.documentId,
            lines: [{ productId: f.product, quantity: '30' }]
          }
        })
      ).json();
      assert.equal(updPrev.plan.status, 'CONFIRMATION_REQUIRED');
      const updExec = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/${updPrev.plan.id}/confirm`, {
          confirmationToken: updPrev.plan.confirmationToken,
          payloadHash: updPrev.plan.payloadHash
        })
      ).json();
      assert.equal(updExec.status, 'SUCCEEDED');

      // 5. Purchase Order create -> update_draft_order
      const poPrev = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
          actionId: 'purchase.create_order',
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse,
          rawInput: {
            supplierId: f.supplier,
            lines: [{ productId: f.product, quantity: '100', unitPrice: '10' }]
          }
        })
      ).json();
      const poExec = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/${poPrev.plan.id}/confirm`, {
          confirmationToken: poPrev.plan.confirmationToken,
          payloadHash: poPrev.plan.payloadHash,
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse
        })
      ).json();
      assert.equal(poExec.status, 'SUCCEEDED');

      // 6. Custom Object creation + AI record create -> update -> archive
      const customObjApi = `fleet_log_${randomUUID().slice(0, 6)}_c`;
      const coId = randomUUID();
      await admin.query(
        `INSERT INTO sv_data.custom_object_definition
           (id, tenant_id, api_name, singular_label, plural_label, is_standard, status, active, created_by, updated_by)
         VALUES ($1,$2,$3,'Fleet Log','Fleet Logs',false,'PUBLISHED',true,$4,$4)`,
        [coId, f.tenant, customObjApi, f.owner.id]
      );
      await admin.query(
        `INSERT INTO sv_data.custom_object_permission
           (tenant_id, object_id, profile_id, can_read, can_create, can_update, can_delete)
         SELECT $1, $2, uaa.profile_id, true, true, true, true
         FROM sv_data.user_access_assignment uaa WHERE uaa.tenant_id = $1 AND uaa.user_id = $3 AND uaa.profile_id IS NOT NULL
         ON CONFLICT DO NOTHING`,
        [f.tenant, coId, f.owner.id]
      );

      const coPrev = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
          actionId: 'custom_object.create_record',
          organizationId: f.organization,
          branchId: f.branch,
          warehouseId: f.warehouse,
          rawInput: { objectApiName: customObjApi, name: 'Truck Dispatch #1', data: {} }
        })
      ).json();
      assert.equal(coPrev.plan.status, 'CONFIRMATION_REQUIRED');
      const coExec = await (
        await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/${coPrev.plan.id}/confirm`, {
          confirmationToken: coPrev.plan.confirmationToken,
          payloadHash: coPrev.plan.payloadHash
        })
      ).json();
      assert.equal(coExec.status, 'SUCCEEDED');
      assert.ok(coExec.result.data.recordId);

      // 7. DEF-BE-02 & DEF-BE-04 LIVE: Delegated non-admin OPERATOR (Accountant) + dynamic ai_action_plan.requires_mfa
      const acctUser = await createBaUserWithSession(
        auth,
        admin,
        baseUrl,
        origin,
        `acct-op-${randomUUID().slice(0, 6)}@test.invalid`,
        'AcctOp!12345'
      );
      await admin.query(
        `INSERT INTO sv_control.membership (tenant_id, user_id, role, active, grants)
         VALUES ($1, $2, 'OPERATOR', true, ARRAY['core.context.read','ai.action.use','accounting.read','accounting.accounts.manage','accounting.voucher.create']::text[])`,
        [f.tenant, acctUser.id]
      );
      await admin.query(
        `INSERT INTO sv_control.license_assignment (tenant_id, user_id, license_type_id, status, expires_at, assigned_by)
         SELECT $1, $2, license_type_id, 'ACTIVE', now() + interval '30 days', $3 FROM sv_control.license_assignment WHERE tenant_id=$1 AND user_id=$3 LIMIT 1`,
        [f.tenant, acctUser.id, f.owner.id]
      );
      await admin.query(
        `INSERT INTO sv_data.user_branch_assignment (tenant_id, user_id, branch_id)
         VALUES ($1, $2, $3)
         ON CONFLICT DO NOTHING`,
        [f.tenant, acctUser.id, f.branch]
      );
      const acctCapsRes = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/m11/vyapar-ai/actions/capabilities`, {
        headers: { cookie: acctUser.cookie, origin }
      });
      assert.equal(acctCapsRes.status, 200);
      const acctCaps = await acctCapsRes.json();
      assert.ok(Array.isArray(acctCaps.capabilities));
      assert.equal(acctCaps.capabilities.find((c) => c.actionId === 'accounting.create_voucher')?.authorizedForUser, true);
      assert.equal(acctCaps.capabilities.find((c) => c.actionId === 'sales.create_order')?.authorizedForUser, false);

      // Initialize accounting book + verify delegated non-admin executes accounting.create_voucher cleanly
      const acctInitRes = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/accounting/initialize`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: f.owner.cookie, origin },
        body: JSON.stringify({ organizationId: f.organization })
      });
      assert.equal(acctInitRes.status, 201);
      const acctSetup = await acctInitRes.json();
      const cashAcctId = acctSetup.accounts.find((a) => a.code === '1000').id;
      const apAcctId = acctSetup.accounts.find((a) => a.code === '2000').id;

      // Under tenant_mfa_policy = DISABLED, persisted ai_action_plan.requires_mfa must be false (DEF-BE-04)
      await admin.query(
        `INSERT INTO sv_control.tenant_settings (tenant_id, mfa_required_for_all, mfa_policy, mfa_policy_updated_at)
         VALUES ($1, false, 'DISABLED', now() + interval '1 minute')
         ON CONFLICT (tenant_id) DO UPDATE SET mfa_required_for_all = false, mfa_policy = 'DISABLED', mfa_policy_updated_at = now() + interval '1 minute'`,
        [f.tenant]
      );
      const vPrevRes = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: acctUser.cookie, origin },
        body: JSON.stringify({
          actionId: 'accounting.create_voucher',
          organizationId: f.organization,
          branchId: f.branch,
          rawInput: {
            voucherType: 'PAYMENT',
            partyType: 'SUPPLIER',
            partyId: f.supplier,
            lines: [
              { accountId: apAcctId, debit: '50', partyType: 'SUPPLIER', partyId: f.supplier },
              { accountId: cashAcctId, credit: '50' }
            ]
          }
        })
      });
      assert.equal(vPrevRes.status, 201);
      const vPrev = await vPrevRes.json();
      assert.equal(vPrev.plan.requiresMfa, false, 'DISABLED policy must persist requiresMfa=false on ai_action_plan');
      const vExecRes = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/m11/vyapar-ai/actions/${vPrev.plan.id}/confirm`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: acctUser.cookie, origin },
        body: JSON.stringify({ confirmationToken: vPrev.plan.confirmationToken, payloadHash: vPrev.plan.payloadHash })
      });
      assert.equal(vExecRes.status, 201);
      assert.equal((await vExecRes.json()).status, 'SUCCEEDED');

      // Non-admin Accountant must still be denied unauthorized domain actions (sales.create_order -> 403)
      const deniedSalesRes = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: acctUser.cookie, origin },
        body: JSON.stringify({ actionId: 'sales.create_order', rawInput: {} })
      });
      assert.equal(deniedSalesRes.status, 403);
    } finally {
      await stopApi(api);
      await admin.end();
    }
  }
);
