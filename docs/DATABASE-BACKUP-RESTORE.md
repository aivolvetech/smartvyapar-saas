# Database Backup & Restore Procedures

## Strategy
- **Neon Point-in-Time Recovery (PITR)**: Leverage Neon's continuous WAL history to create instant recovery branches at any timestamp within the retention window (target **RPO <= 1 minute**, target **RTO < 5 minutes** via Neon Console / `neonctl` branch restore).
- **Logical Backups**: Schedule encrypted `pg_dump --format=custom` exports for compliance archiving when `pg_dump` is available on the ops runner.

## Executed Restore & Integrity Drill (M10.7 — 2026-12-16)
Executed against an isolated disposable database (`sv_m107_restore_drill`) on the authorized Neon PostgreSQL 18.7 development cluster (`ep-polished-waterfall-bithspt9`):
- **Schema & Migration Rebuild Time:** `26,080 ms` (all 50 migrations `001`–`050` applied from scratch).
- **Idempotent Rerun & Checksum Verification:** Second `runMigrations` pass skipped all 50 migrations with zero checksum mismatches (`totalDrillMs: 34,146 ms`).
- **Schema Table Counts Verified:** `sv_auth` (`9` tables), `sv_control` (`25` tables), `sv_data` (`145` tables).
- **Restricted Role Verification:** `assertRestrictedDatabaseRoles()` passed for `sv_tenant_api`, `sv_platform_api`, `sv_auth_api`, and `sv_worker_api`.
- **Cleanup:** `DROP DATABASE IF EXISTS sv_m107_restore_drill WITH (FORCE)` completed; production and `neondb` development data were untouched.
- **Limitation:** `neonctl` and `NEON_API_KEY` were not installed on the local Windows workstation, so a full Neon PITR WAL branch-fork with populated customer rows must be exercised from Neon Console or an authorized ops runner before production cutover.

## Restore Verification Checklist
1. Restore to an isolated staging Neon branch via Neon Console or `neonctl branches create --parent <branch> --timestamp <iso>`.
2. Verify `sv_control`, `sv_auth`, and `sv_data` row counts, `sv_control.schema_migrations` (`50`+ rows), and `assertRestrictedDatabaseRoles()`.
3. Run `npm run test:db` against the restored branch before promoting.
