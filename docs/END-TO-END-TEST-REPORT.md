# End-to-End Test Report — M04.2 (Live Neon)

## Status: **PASSED (64 / 64 Passed, 0 Failed, 0 Skipped)**

| Suite | Scope | Status |
|---|---|---|
| `tests/db-integration.test.mjs` | Live Neon PostgreSQL 18 RLS (`SELECT`/`INSERT`/`UPDATE`/`DELETE`), role restrictions, `sv_platform_api` `sv_data` denial, audit immutability, concurrent sequence allocation | **PASSED (6/6)** |
| `tests/e2e-flows.test.mjs` | Live Better Auth sign-in, disabled public sign-up, `aal1` pre-MFA denial on `/v1/platform/dashboard` (`403`), session revocation (`401`), fail-closed Platform/Client portals | **PASSED (3/3)** |
| `tests/m04-1-verification.test.mjs` | Migration `000`–`005` ordering, duplicate-prefix rejection, Better Auth `emailVerified`/`banned`/expired/revoked/`aal2` checks | **PASSED (4/4)** |
| Unit & Security Regression Suites | `authorization`, `env-validation`, `vendor-neutral-auth`, `m02`, `m03`, `m04` | **PASSED (51/51)** |
