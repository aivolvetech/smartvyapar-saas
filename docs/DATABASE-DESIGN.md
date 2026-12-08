# Database Design — Smart Vyapar RDMS (M02)

## Schema Architecture
- **`sv_control`**: Platform governance & multi-tenant control plane (`tenant`, `tenant_settings`, `tenant_domain`, `tenant_status_history`, `subscription_plan`, `subscription`, `license`, `license_assignment`, `feature_catalog`, `plan_feature`, `entitlement`, `permission`, `operator`, `membership`, `audit`).
- **`sv_auth`**: Vendor-neutral identity store (`user`, `user_identity`, `user_invitation`), compatible with Better Auth, Supabase, and OIDC.
- **`sv_data`**: Tenant-owned organization, authorization, system, and future business data (`user_preference`, `organization`, `branch`, `department`, `warehouse`, `financial_year`, `organization_settings`, `user_branch_assignment`, `user_warehouse_assignment`, `role`, `role_hierarchy`, `profile`, `profile_permission`, `permission_set`, `permission_set_assignment`, `record_sharing_rule`, `system_settings`, `number_sequence`, `idempotency_record`, `integration_configuration`).

## Core Invariants
1. Every tenant-owned table in `sv_data` has `tenant_id uuid NOT NULL`.
2. Foreign keys between tenant records are composite `(tenant_id, ref_id)`.
3. Monetary values use exact decimal/numeric types or minor-unit `bigint` (`monthly_price_minor`), never `float`/`double`.
4. `integration_configuration.secret_ref` stores only vault/KMS/env references (`vault://...`, `kms://...`, `env://...`, `sm://...`), never plaintext credentials.
