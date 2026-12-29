import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('M11.2 migration 052 enforces FORCE RLS, composite FKs, and GPS coordinate bounds', () => {
  const sql = readFileSync('packages/database/migrations/052_m11_2_mobile_sfa_gaps.sql', 'utf8');
  assert.match(sql, /CREATE TABLE IF NOT EXISTS sv_data\.sales_rep_attendance/);
  assert.match(sql, /ALTER TABLE sv_data\.sales_rep_attendance ENABLE ROW LEVEL SECURITY/);
  assert.match(sql, /ALTER TABLE sv_data\.sales_rep_attendance FORCE ROW LEVEL SECURITY/);
  assert.match(sql, /FOREIGN KEY \(tenant_id, user_id\) REFERENCES sv_control\.membership/);
  assert.match(sql, /check_in_latitude >= -90 AND check_in_latitude <= 90/);
  assert.match(sql, /check_in_longitude >= -180 AND check_in_longitude <= 180/);
  assert.match(sql, /check_in_idempotency_key/);
  assert.match(sql, /check_out_idempotency_key/);
});
