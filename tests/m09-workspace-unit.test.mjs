import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveTenantCalendarDate } from '../apps/api/dist/automation/automation-worker.service.js';
import { verifyWorkerExecutionContext } from '../apps/api/dist/common/tenant-guard.helper.js';
import { validateTenantLogoValue } from '../apps/api/dist/workspace/workspace.service.js';

test('M09 unit / Phase 0: verifyWorkerExecutionContext never fabricates synthetic aal2 even when MFA is enrolled', async () => {
  const futureIso = new Date(Date.now() + 86_400_000).toISOString();
  const mockClient = {
    async query(sql) {
      if (sql.includes('sv_auth.is_user_active')) {
        return { rows: [{ user_active: true }] };
      }
      if (sql.includes('sv_control.tenant_session_revocation')) {
        return { rows: [] };
      }
      if (sql.includes('sv_data.system_settings')) {
        return { rows: [{ session_timeout_minutes: 60, mfa_required_for_all: false }] };
      }
      if (sql.includes('sv_control.membership')) {
        return {
          rows: [
            {
              role: 'ADMIN',
              active: true,
              grants: ['core.context.read', 'admin.apps'],
              tenant_status: 'ACTIVE',
              license_status: 'ACTIVE',
              tenant_license_expires_at: futureIso,
              sub_status: 'ACTIVE',
              sub_ends_at: futureIso,
              sub_grace_ends_at: null,
              assignment_id: 'la-1',
              assignment_status: 'ACTIVE',
              assignment_expires_at: futureIso,
              license_type_id: 'lt-1',
              license_type_code: 'full_business_user',
              license_type_active: true,
              allowed_modules: ['core'],
              max_permissions: 500,
              user_capacity: 25,
              api_access: true,
              desktop_access: true,
              mobile_access: true,
              is_read_only: false
            }
          ]
        };
      }
      if (sql.includes('sv_control.tenant_license_allocation')) {
        return { rows: [{ allocated_seats: 10, active: true }] };
      }
      if (
        sql.includes('sv_data.user_access_assignment') ||
        sql.includes('sv_data.profile_permission') ||
        sql.includes('sv_data.permission_set_assignment') ||
        sql.includes('sv_data.organization') ||
        sql.includes('sv_data.branch') ||
        sql.includes('sv_data.warehouse') ||
        sql.includes('sv_data.user_branch_assignment') ||
        sql.includes('sv_data.user_warehouse_assignment')
      ) {
        return { rows: [] };
      }
      throw new Error(`Unexpected query in mock: ${sql}`);
    }
  };

  const ctx = await verifyWorkerExecutionContext(mockClient, {
    actorUserId: 'user-1',
    tenantId: 'tenant-1',
    write: true
  });
  assert.equal(ctx.executionPrincipal, 'WORKER_DELEGATED');
  assert.equal(ctx.userId, 'user-1');
  assert.equal(ctx.role, 'ADMIN');

  // Verify the worker helper ALWAYS sends aal1 and nonInteractiveWorker: true without any synthetic aal2 path
  const helperSrc = fs.readFileSync('apps/api/src/common/tenant-guard.helper.ts', 'utf8');
  assert.ok(helperSrc.includes("aal: 'aal1'"));
  assert.ok(!/mfa_enabled\s*\?\s*'aal2'/i.test(helperSrc));
});

test('M09 unit / Phase 0: resolveTenantCalendarDate handles cross-day timezone offsets accurately', () => {
  // 2026-06-15T20:00:00Z is 2026-06-16 01:30 in Asia/Kolkata (+05:30), still 2026-06-15 in America/New_York (-04:00)
  const utcEvening = new Date('2026-06-15T20:00:00Z');
  assert.equal(resolveTenantCalendarDate('Asia/Kolkata', 0, utcEvening), '2026-06-16');
  assert.equal(resolveTenantCalendarDate('America/New_York', 0, utcEvening), '2026-06-15');
  assert.equal(resolveTenantCalendarDate('Asia/Kolkata', -1, utcEvening), '2026-06-15');
  // Invalid timezone safely falls back to Asia/Kolkata
  assert.equal(resolveTenantCalendarDate('Invalid/Zone', 0, utcEvening), '2026-06-16');
});

test('M09 unit: validateTenantLogoValue blocks SVG/XSS/oversized payloads and accepts HTTPS or safe raster data URIs', () => {
  assert.equal(validateTenantLogoValue(null), null);
  assert.equal(validateTenantLogoValue('   '), null);
  assert.equal(validateTenantLogoValue('https://cdn.example.com/logo.png'), 'https://cdn.example.com/logo.png');
  assert.equal(
    validateTenantLogoValue('data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='),
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='
  );

  assert.throws(
    () => validateTenantLogoValue('data:image/svg+xml;base64,PHN2Zz48c2NyaXB0Pjwvc2NyaXB0Pjwvc3ZnPg=='),
    /prohibited/i
  );
  assert.throws(() => validateTenantLogoValue('javascript:alert(1)'), /prohibited/i);
  assert.throws(() => validateTenantLogoValue('http://insecure.example.com/logo.png'), /HTTPS/i);
  assert.throws(
    () => validateTenantLogoValue(`data:image/png;base64,${'A'.repeat(350_005)}`),
    /exceeds maximum allowed size/i
  );
});

test('M09 unit: migration 024 enforces FORCE RLS, schedule leasing columns, and least-privilege worker functions', () => {
  const sql24 = fs.readFileSync('packages/database/migrations/024_m09_workspace_and_m08_closure.sql', 'utf8');
  for (const tbl of ['business_application', 'dashboard_definition', 'workspace_preference']) {
    assert.ok(sql24.includes(`ALTER TABLE sv_data.${tbl} FORCE ROW LEVEL SECURITY`), `Missing FORCE RLS for ${tbl}`);
  }
  assert.ok(sql24.includes('sv_control.claim_due_scheduled_workflows'));
  assert.ok(sql24.includes('sv_control.complete_scheduled_workflow_enqueue'));
  assert.ok(sql24.includes('REVOKE ALL ON FUNCTION sv_control.claim_due_scheduled_workflows'));
  assert.ok(
    sql24.includes('GRANT EXECUTE ON FUNCTION sv_control.claim_due_scheduled_workflows(text, integer) TO sv_worker_api')
  );
  assert.ok(
    sql24.includes(
      'GRANT EXECUTE ON FUNCTION sv_control.complete_scheduled_workflow_enqueue(uuid, uuid, text, timestamptz, boolean) TO sv_worker_api'
    )
  );
  assert.ok(sql24.includes('target_workflow_id'));
  assert.ok(sql24.includes('target_version_number'));
  assert.ok(!/ALTER ROLE\b.*\bBYPASSRLS/i.test(sql24));
});
