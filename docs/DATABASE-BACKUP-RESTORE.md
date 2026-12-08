# Database Backup & Restore Procedures

## Strategy
- **Neon Point-in-Time Recovery (PITR)**: Leverage Neon's continuous WAL history to create instant recovery branches at any timestamp within the retention window.
- **Logical Backups**: Schedule encrypted `pg_dump --format=custom` exports for compliance archiving.

## Restore Verification Drill
1. Restore to an isolated staging Neon branch.
2. Verify `sv_control`, `sv_auth`, and `sv_data` row counts and `assertRestrictedDatabaseRoles()`.
3. Run `npm run test:db` against the restored branch before promoting.
