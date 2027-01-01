# M11 + Premium Enterprise V3 — Release Integration & Merge Handoff

## Recommended Single Merge Route (After Product Owner Approval)
1. Merge **Draft Integration PR** (`integration/m11-premium-enterprise-v3` -> `feature/enterprise-saas-foundation`) as a single reviewed integration commit/PR, avoiding duplicate commits or repeat merges of stacked PRs #26, #27, and #28.
2. Close superseded stacked PRs (#26, #27, #28) once `integration/m11-premium-enterprise-v3` is merged, and rebase PR #25 (`qa/full-e2e-validation-user-manual`) if still desired separately for `docs/deliverables/` PDFs/DOCX/XLSX.

## Coordinated Deployment Checklist (Not Executed Here)
1. Snapshot Neon PostgreSQL 18 via PITR branch before migration.
2. Apply `052_m11_intelligent_onboarding_ai_guide.sql` as `sv_migrator`; verify `000`–`051` checksums untouched.
3. Deploy Render `@sv/api`; verify `/v1/health/ready` (`200`).
4. Deploy Vercel `@sv/client-web` and `@sv/platform-admin`.
