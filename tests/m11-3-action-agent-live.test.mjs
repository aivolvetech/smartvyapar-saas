import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { baseUrl, fixture, localQa, origin, startApi, stopApi } from './helpers/sales-fixture.mjs';

test(
  'M11.3 LIVE: Business Action Engine, Preview->Confirm->Execute, Workflows, Security & RLS',
  {
    skip: localQa ? false : 'Requires disposable local QA database',
    timeout: 180_000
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
         SET grants = grants || ARRAY['core.context.read','ai.action.use','ai.workflow.execute','master_data.products.create','master_data.customers.create','sales.orders.create','inventory.transactions.create']::text[]
         WHERE tenant_id = $1 AND user_id = $2`,
        [f.tenant, f.owner.id]
      );
      // Outsider only has read permissions + ai.action.use (no create permissions)
      await admin.query(
        `UPDATE sv_control.membership
         SET grants = ARRAY['core.context.read','ai.action.use','sales.read']::text[]
         WHERE tenant_id = $1 AND user_id = $2`,
        [f.tenant, f.outsider.id]
      );

      const postOwner = (path, body) =>
        fetch(`${baseUrl}/v1${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: f.owner.cookie,
            origin
          },
          body: JSON.stringify(body)
        });

      const getOwner = (path) =>
        fetch(`${baseUrl}/v1${path}`, {
          headers: { cookie: f.owner.cookie, origin }
        });

      const postOutsider = (path, body) =>
        fetch(`${baseUrl}/v1${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            cookie: f.outsider.cookie,
            origin
          },
          body: JSON.stringify(body)
        });

      // 1. Default-disabled check: action_agent_enabled defaults to false
      const disabledRes = await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
        actionId: 'master_data.create_product',
        rawInput: { name: 'Blocked Product', sellingPrice: '50' }
      });
      assert.equal(disabledRes.status, 403);

      // Enable action_agent_enabled & multi_step_workflow_enabled in sv_control.ai_tenant_config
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

      // 2. Capability discovery
      const capRes = await getOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/capabilities`);
      assert.equal(capRes.status, 200);
      const capBody = await capRes.json();
      assert.equal(capBody.actionAgentEnabled, true);
      assert.equal(capBody.multiStepWorkflowEnabled, true);
      assert.ok(capBody.capabilities.some((c) => c.actionId === 'sales.create_order' && c.authorizedForUser));

      // 3. Clarification required when missing mandatory fields
      const clarRes = await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
        actionId: 'master_data.create_product',
        rawInput: {}
      });
      assert.equal(clarRes.status, 201);
      const clarBody = await clarRes.json();
      assert.equal(clarBody.plan.status, 'CLARIFICATION_REQUIRED');
      assert.ok(clarBody.missingFields.includes('name'));

      // 4. Single Action Preview -> Tamper Reject -> Confirm -> Replay Reject
      const prodName = `AI Action Biscuit ${randomUUID().slice(0, 6)}`;
      const prevRes = await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
        actionId: 'master_data.create_product',
        rawInput: { name: prodName, sellingPrice: '45', uom: 'PCS' }
      });
      assert.equal(prevRes.status, 201);
      const prevBody = await prevRes.json();
      assert.equal(prevBody.plan.status, 'CONFIRMATION_REQUIRED');
      assert.ok(prevBody.plan.confirmationToken);
      assert.equal(prevBody.plan.payloadHash.length, 64);

      // Tampered payloadHash must fail with 403
      const tamperRes = await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/${prevBody.plan.id}/confirm`, {
        confirmationToken: prevBody.plan.confirmationToken,
        payloadHash: '0'.repeat(64)
      });
      assert.equal(tamperRes.status, 403);

      // Valid confirmation executes and creates product
      const confRes = await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/${prevBody.plan.id}/confirm`, {
        confirmationToken: prevBody.plan.confirmationToken,
        payloadHash: prevBody.plan.payloadHash
      });
      assert.equal(confRes.status, 201);
      const confBody = await confRes.json();
      assert.equal(confBody.status, 'SUCCEEDED');
      assert.ok(confBody.result.data.productId);

      // Replay must fail with 409
      const replayRes = await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/${prevBody.plan.id}/confirm`, {
        confirmationToken: prevBody.plan.confirmationToken,
        payloadHash: prevBody.plan.payloadHash
      });
      assert.equal(replayRes.status, 409);

      // 5. Permission escalation denial: outsider cannot preview create_product
      const deniedOutsider = await postOutsider(`/tenants/${f.tenant}/m11/vyapar-ai/actions/preview`, {
        actionId: 'master_data.create_product',
        rawInput: { name: 'Unauthorized Product', sellingPrice: '10' }
      });
      assert.equal(deniedOutsider.status, 403);

      // 6. Multi-step Workflow: Create Customer -> Create Product -> Create Sales Order (bound outputs)
      const wfCustName = `WF Customer ${randomUUID().slice(0, 6)}`;
      const wfProdName = `WF Product ${randomUUID().slice(0, 6)}`;
      const wfPrevRes = await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/workflows/preview`, {
        title: 'Onboard & Book Order',
        goalSummary: 'Create customer, product, and sales order',
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse,
        steps: [
          {
            actionId: 'master_data.create_customer',
            rawInput: { name: wfCustName, customerType: 'RETAILER' }
          },
          {
            actionId: 'master_data.create_product',
            rawInput: { name: wfProdName, sellingPrice: '120', uom: 'PCS' }
          },
          {
            actionId: 'sales.create_order',
            dependsOnStepNumbers: [1, 2],
            inputBindings: { customerId: { fromStepNumber: 1, field: 'customerId' } },
            rawInput: {
              lines: [{ productRef: wfProdName, quantity: '3' }]
            }
          }
        ]
      });
      assert.equal(wfPrevRes.status, 201);
      const wfPrev = await wfPrevRes.json();
      assert.equal(wfPrev.status, 'CONFIRMATION_REQUIRED');
      assert.equal(wfPrev.stepCount, 3);

      const wfConfRes = await postOwner(`/tenants/${f.tenant}/m11/vyapar-ai/workflows/${wfPrev.id}/confirm`, {
        confirmationToken: wfPrev.confirmationToken,
        payloadHash: wfPrev.payloadHash,
        organizationId: f.organization,
        branchId: f.branch,
        warehouseId: f.warehouse
      });
      assert.equal(wfConfRes.status, 201);
      const wfConf = await wfConfRes.json();
      assert.equal(wfConf.status, 'SUCCEEDED');
      assert.equal(wfConf.steps.every((s) => s.status === 'SUCCEEDED'), true);
      assert.ok(wfConf.steps[2].result.data.documentNumber);

      // 7. Audit history recorded & immutable
      const histRes = await getOwner(`/tenants/${f.tenant}/m11/vyapar-ai/actions/history`);
      assert.equal(histRes.status, 200);
      const histBody = await histRes.json();
      assert.ok(histBody.actions.length >= 2);
      assert.ok(histBody.workflows.length >= 1);
      assert.ok(histBody.audits.some((a) => a.event_type === 'ACTION_EXECUTED'));

      // 8. Immutable audit DB check
      await assert.rejects(
        admin.query(`UPDATE sv_data.ai_action_audit SET outcome = 'FAILED' WHERE tenant_id = $1`, [f.tenant])
      );
    } finally {
      await stopApi(api);
      await admin.end();
    }
  }
);
