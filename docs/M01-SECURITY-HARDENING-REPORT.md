# Milestone 01 — Security Hardening & Foundation Review Report

**Product**: Smart Vyapar RDMS (*Retail & Distribution Management System*) — A Product of **AIVOLVE Tech**
**Branch**: `feature/enterprise-saas-foundation`
**Date**: 2026-12-08

## 1. Dependency Security Remediation (P0)
- **Before**: 5 high-severity vulnerabilities (1 production, 4 dev):
  - `zod <4.6.6` (`GHSA-mrhx-c7xc-m3w5`, CWE-770, CVSS 7.5 — memory exhaustion validating oversized constrained collections)
  - `prisma 6.13.0-dev.1 - 7.10.0` via `@prisma/config` → `deepmerge-ts <8.0.0` (`GHSA-ggr8-5vv4-36mx`) and `effect <=3.22.0` (`GHSA-7589-6fvf-x4pw`)
- **Remediation**:
  - Upgraded `zod` to `^4.6.7` in `apps/api/package.json`.
  - Pinned `prisma` to `~6.12.0` in `packages/database/package.json`.
  - Pinned Node.js 22 Active LTS in `.nvmrc` and CI.
  - Added `npm audit --omit=dev --audit-level=high` and `npm audit --audit-level=high` gates to `.github/workflows/ci.yml`.
- **After**: **0 vulnerabilities** in both `npm audit --omit=dev` and `npm audit`.

## 2. Architecture & Security Findings Fixed (P0 / P1)
1. **Readiness Endpoint HTTP Status (P0)**: `GET /v1/health/ready` previously returned HTTP 200 when unconfigured. Updated to return **HTTP 503** when auth/DB are unconfigured or DB ping fails, keeping `GET /v1/health` (HTTP 200) strictly for process liveness.
2. **Audit & Operator Table RLS + Immutability (P1)**: Enabled and forced RLS on `sv_control.operator` and `sv_control.audit` in `001_foundation.sql`, and explicitly revoked `UPDATE, DELETE, TRUNCATE` on `sv_control.audit` from `PUBLIC`, `sv_tenant_api`, and `sv_platform_api`.
3. **UUID Validation on Tenant Scope GUC (P1)**: Added strict UUID validation to `withTenantScope()` in `@sv/database` before setting `sv.user_id` and `sv.tenant_id`.
4. **JWT Structure & `nbf` Validation (P1)**: Enforced 3-segment JWT format before contacting Supabase `/auth/v1/user` and validated `nbf` claim in `AuthService`.
5. **Global Error Sanitization (P1)**: Added `AllExceptionsFilter` in `apps/api` so unexpected internal errors return `{ statusCode: 500, message: 'Internal server error' }` without stack/SQL leakage.
6. **Tenant Admin MFA Helper (P1)**: Added `canTenantAdmin()` in `@sv/authorization` enforcing `aal2` MFA for `OWNER`/`ADMIN` administrative actions.

## 3. Branding & Local Development Standardization
- Centralized branding in `@sv/shared-types` (`DEFAULT_BRANDING` / `resolveBranding()`).
- Standardized API port to `3100`, Client Portal to `5173`, Platform Admin to `5174`, and added `npm run dev:all`.

## 4. Remaining Blockers
- Live Supabase Auth/MFA (`aal2`) and live PostgreSQL RLS integration tests remain **blocked** until a dev Supabase project and restricted DB roles are provisioned.
