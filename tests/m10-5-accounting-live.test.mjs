import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { parseEnv } from '../apps/api/dist/config/env.js';
import { createBetterAuthInstance } from '../apps/api/dist/auth/better-auth.server.js';
import { localQa, baseUrl, origin, startApi, stopApi, fixture } from './helpers/sales-fixture.mjs';

test('M10.5 local PostgreSQL accounting book, balanced journal and immutability', { skip: localQa ? false : 'Requires disposable local QA database', timeout: 180000 }, async () => {
  const admin = new pg.Pool({ connectionString: process.env.ADMIN_DATABASE_URL });
  const auth = createBetterAuthInstance(parseEnv({ ...process.env, BETTER_AUTH_URL: baseUrl }));
  let api;
  try {
    api = await startApi();
    const f = await fixture(admin, auth);
    const call = async (path, body, method = body === undefined ? 'GET' : 'POST') => {
      const response = await fetch(`${baseUrl}/v1/tenants/${f.tenant}/accounting${path}`, {
        method,
        headers: { Cookie: f.owner.cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      const payload = await response.json();
      assert.ok(response.status >= 200 && response.status < 300, `${path}: ${response.status} ${JSON.stringify(payload)}`);
      return payload;
    };
    const initialized = await call('/initialize', { organizationId: f.organization });
    assert.equal(initialized.book.base_currency, 'INR');
    const cash = initialized.accounts.find((account) => account.code === '1000');
    const revenue = initialized.accounts.find((account) => account.code === '4000');
    const period = initialized.periods.find((item) => item.status === 'OPEN');
    assert.ok(cash && revenue && period);
    const journal = await call('/journals', {
      bookId: initialized.book.id,
      organizationId: f.organization,
      branchId: f.branch,
      periodId: period.id,
      entryDate: new Date().toISOString().slice(0, 10),
      narration: 'M10.5 live balance check',
      lines: [{ accountId: cash.id, debit: '100.00' }, { accountId: revenue.id, credit: '100.00' }]
    });
    await call(`/journals/${journal.id}/post`, {});
    const balance = await call(`/reports/trial-balance?bookId=${initialized.book.id}`);
    assert.equal(balance.find((row) => row.code === '1000').debit, '100.0000');
    await assert.rejects(
      admin.query(`UPDATE sv_data.journal_entry SET narration='tamper' WHERE tenant_id=$1 AND id=$2`, [f.tenant, journal.id]),
      /immutable|Posted accounting records/i
    );
    const processing = await call('/events/process', { limit: 50 });
    assert.ok(Number.isInteger(processing.processed));
  } finally {
    await stopApi(api);
    await admin.end();
  }
});
