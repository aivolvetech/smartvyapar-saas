# Smart Vyapar RDMS — Neon Reliability & Populated-Data PITR Runbook

## 1. Neon Reliability & Pool Assessment
- **Current Pool Protections (`packages/database/src/index.ts`):**
  - `dns.setDefaultResultOrder('ipv4first')` and `net.setDefaultAutoSelectFamily(false)` prevent dual-stack IPv6 stalls.
  - `createDatabasePool` configures `connectionTimeoutMillis: 30000`, `statement_timeout: 30000`, `idleTimeoutMillis: 25000`, `keepAlive: true`, and a pool-level `error` notice handler.
  - `withTransaction` attaches a per-checkout `error` listener (`broken = true`) and calls `client.release(broken)` so broken sockets are evicted rather than returned to the pool.
- **Observed Remote Neon Behavior (`ECONNRESET` / `ETIMEDOUT`):**
  - Transient TLS/pooler socket resets between remote clients and Neon (`ap-southeast-1`) are caught by `AllExceptionsFilter` and returned as HTTP `500` (`Internal server error`).
  - **Safety Policy:** `withTransaction` MUST NOT blindly auto-retry arbitrary financial or inventory transactions because a socket reset after `COMMIT` submission could duplicate non-idempotent side effects. Callers must rely on explicit transactional `idempotencyKey` controls (`executeIdempotent`) and safe client retry on idempotent reads/writes.

## 2. Isolated Populated-Data PITR Execution Checklist
*(Execute only against an isolated non-production Neon branch; never run against production.)*

1. **Seed Synthetic Staging Data & Capture `T0`:**
   - Provision a synthetic tenant (org/branch/warehouse, M10.1 product/customer/supplier, M10.2 opening stock + issue, M10.5 posted voucher/journal).
   - Record recovery timestamp `T0 = now()` and expected balances (`on_hand_qty`, `stock_ledger` sum, posted `journal_line` debits/credits).
2. **Fork Isolated Recovery Branch:**
   - Create branch via Neon Console or secret-managed `neonctl branches create --parent <staging-branch> --timestamp <T0>`.
3. **Verify Migrations & Restricted Roles:**
   - Run `node scripts/db-migrate.mjs` (`001`–`050` all `[skip]`, `0` mismatches) and `assertRestrictedDatabaseRoles()`.
4. **Reconcile Inventory & Accounting Balances:**
   - Inventory balance vs ledger:
     ```sql
     SELECT b.tenant_id, b.product_id, b.warehouse_id, b.on_hand_qty, coalesce(sum(l.quantity_delta), 0) AS ledger_qty
     FROM sv_data.inventory_balance b
     LEFT JOIN sv_data.stock_ledger l ON l.tenant_id = b.tenant_id AND l.product_id = b.product_id AND l.warehouse_id = b.warehouse_id
     GROUP BY b.tenant_id, b.product_id, b.warehouse_id, b.on_hand_qty
     HAVING b.on_hand_qty <> coalesce(sum(l.quantity_delta), 0);
     ```
     *(Must return `0` rows.)*
   - Posted accounting double-entry balance:
     ```sql
     SELECT e.tenant_id, e.book_id, sum(l.debit) AS total_debit, sum(l.credit) AS total_credit
     FROM sv_data.journal_entry e
     JOIN sv_data.journal_line l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
     WHERE e.status = 'POSTED'
     GROUP BY e.tenant_id, e.book_id
     HAVING sum(l.debit) <> sum(l.credit);
     ```
     *(Must return `0` rows.)*
5. **Validate Tenant Isolation (RLS):**
   - Run `npm run test:db` (`6/6` passed) against the recovery branch.
6. **Measure RPO & RTO:**
   - `RPO = T0 - max(committed_tx_timestamp)` (target `<= 1 min`).
   - `RTO = recovery_ready_timestamp - drill_start_timestamp` (target `< 5 min`).
7. **Clean Up Safely:**
   - Delete temporary recovery branch (`neonctl branches delete <recovery-branch>`) and verify parent branch is untouched.
