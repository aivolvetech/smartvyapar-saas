import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test('M10.6.1 claim approval, partial accounting settlement and reversal reconcile GL', {
  skip: localQa ? false : 'Requires disposable local QA database', timeout: 180_000
}, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  try {
    api = await startApi();
    const f = await fixture(admin, auth);
    const date = new Date().toISOString().slice(0, 10);
    await admin.query(`INSERT INTO sv_control.entitlement(tenant_id,feature_code,enabled) VALUES($1,'distribution_management',true)
      ON CONFLICT(tenant_id,feature_code) DO UPDATE SET enabled=true`, [f.tenant]);
    await admin.query(`UPDATE sv_control.membership SET grants=grants || ARRAY[
      'distribution.claim.read','distribution.claim.create','distribution.claim.review','distribution.claim.settle','distribution.claim.reverse',
      'accounting.accounts.manage','accounting.voucher.create','accounting.voucher.post','accounting.journal.approve',
      'accounting.journal.post','accounting.journal.reverse']::text[]
      WHERE tenant_id=$1 AND user_id=ANY($2::uuid[])`, [f.tenant, [f.owner.id, f.approver.id]]);
    const call = async (module, path, body, actor = f.owner) => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}${module}${path}`, {
        method: body === undefined ? 'GET' : 'POST', headers: { Cookie: actor.cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      return { status: response.status, body: await response.json() };
    };
    const request = async (module, path, body, actor = f.owner) => {
      const result = await call(module, path, body, actor);
      assert.ok(result.status >= 200 && result.status < 300, `${module}${path}: ${JSON.stringify(result)}`);
      return result.body;
    };
    const setup = await request('/accounting', '/initialize', { organizationId: f.organization });
    const account = (code) => setup.accounts.find((row) => row.code === code).id;
    const periodId = setup.periods.find((row) => row.status === 'OPEN').id;
    const opening = await request('/accounting', '/vouchers', { bookId: setup.book.id, organizationId: f.organization, branchId: f.branch,
      periodId, voucherType: 'OPENING_BALANCE', voucherDate: date, lines: [
        { accountId: account('1000'), debit: '1000' }, { accountId: account('3000'), credit: '1000' }
      ] });
    await request('/accounting', `/vouchers/${opening.voucherId}/approve`, {}, f.approver);
    await request('/accounting', `/vouchers/${opening.voucherId}/post`, {}, f.approver);
    const expenseGroup = (await admin.query("SELECT id FROM sv_data.account_group WHERE tenant_id=$1 AND book_id=$2 AND code='EXPENSE'", [f.tenant, setup.book.id])).rows[0].id;
    const expense = await request('/accounting', '/accounts', { bookId: setup.book.id, groupId: expenseGroup, code: '5100', name: 'Distributor Claim Reimbursement', classification: 'EXPENSE', normalBalance: 'DEBIT' });
    const claim = await request('/distribution', '/claims', { organizationId: f.organization, branchId: f.branch, claimantCustomerId: f.customer,
      claimType: 'PROMOTIONAL_REIMBURSEMENT', claimDate: date, claimedAmount: '100.0000', description: 'Synthetic retail promotion reimbursement',
      supportingReferences: ['SYNTHETIC-PROMO-1'] });
    assert.equal(claim.status, 'DRAFT');
    await request('/distribution', `/claims/${claim.id}/transition`, { action: 'SUBMIT', reason: 'Submit supported claim' });
    assert.equal((await call('/distribution', `/claims/${claim.id}/transition`, { action: 'APPROVE', reason: 'Self approval', approvedAmount: '80' })).status, 403);
    await request('/distribution', `/claims/${claim.id}/transition`, { action: 'APPROVE', reason: 'Approved eligible reimbursement', approvedAmount: '80.0000' }, f.approver);
    const settle = async (key, amount) => request('/distribution', `/claims/${claim.id}/settlements`, { idempotencyKey: key, amount,
      expenseAccountId: expense.id, settlementDate: date });
    const first = await settle('claim-partial-30', '30.0000');
    assert.equal(first.status, 'PENDING_APPROVAL');
    assert.equal((await call('/distribution', `/claims/${claim.id}/settlements`, { idempotencyKey: 'claim-partial-30', amount: '30', expenseAccountId: expense.id, settlementDate: date })).status, 409);
    const second = await settle('claim-partial-50', '50.0000');
    assert.equal((await call('/distribution', `/claims/${claim.id}/settlements`, { idempotencyKey: 'claim-over-1', amount: '0.0001', expenseAccountId: expense.id, settlementDate: date })).status, 409);
    assert.equal((await call('/distribution', `/claim-settlements/${first.id}/transition`, { action: 'APPROVE', reason: 'Self approval attempt' })).status, 409);
    const step = (id, action, actor = f.approver) => request('/distribution', `/claim-settlements/${id}/transition`, { action, reason: `Authorized ${action.toLowerCase()} of synthetic claim` }, actor);
    await step(first.id, 'APPROVE');
    await step(first.id, 'POST');
    assert.equal((await request('/distribution', `/claims/${claim.id}`)).claim.status, 'PARTIALLY_SETTLED');
    await step(second.id, 'APPROVE');
    await step(second.id, 'POST');
    assert.equal((await request('/distribution', `/claims/${claim.id}`)).claim.status, 'SETTLED');
    const reversed = await step(first.id, 'REVERSE');
    assert.equal(reversed.claimStatus, 'PARTIALLY_SETTLED');
    assert.equal((await call('/distribution', `/claim-settlements/${first.id}/transition`, { action: 'REVERSE', reason: 'Duplicate reversal' }, f.approver)).status, 409);
    const balances = (await admin.query(`SELECT a.code,coalesce(sum(l.debit-l.credit),0)::text balance FROM sv_data.journal_entry_line l
      JOIN sv_data.journal_entry j ON j.tenant_id=l.tenant_id AND j.id=l.journal_id
      JOIN sv_data.account a ON a.tenant_id=l.tenant_id AND a.id=l.account_id
      WHERE j.tenant_id=$1 AND j.book_id=$2 AND j.status IN ('POSTED','REVERSED') AND a.code IN ('1000','5100') GROUP BY a.code`, [f.tenant, setup.book.id])).rows;
    assert.equal(balances.find((row) => row.code === '1000').balance, '950.0000');
    assert.equal(balances.find((row) => row.code === '5100').balance, '50.0000');
    const settlementRows = (await admin.query('SELECT amount::text,status FROM sv_data.distribution_claim_settlement WHERE tenant_id=$1 AND claim_id=$2 ORDER BY amount', [f.tenant, claim.id])).rows;
    assert.deepEqual(settlementRows, [{ amount: '30.0000', status: 'REVERSED' }, { amount: '50.0000', status: 'POSTED' }]);
    const checksum = createHash('sha256').update(readFileSync('packages/database/migrations/047_m10_6_1_distribution_claims.sql')).digest('hex');
    assert.equal((await admin.query('SELECT checksum FROM sv_control.schema_migrations WHERE version=$1', ['047_m10_6_1_distribution_claims.sql'])).rows[0].checksum, checksum);
  } finally {
    await stopApi(api);
    await admin.end();
  }
});
