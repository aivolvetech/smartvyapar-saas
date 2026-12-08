# Data Dictionary — Smart Vyapar RDMS (M02)

## `sv_control` (Platform & Control Plane)
- `tenant`: Organization root (`id`, `name`, `slug`, `status`).
- `tenant_settings`: Regional defaults (`timezone`, `currency_code`, `locale`, `fiscal_start_month`).
- `tenant_domain`: Custom domains (`domain`, `verified`, `is_primary`).
- `tenant_status_history`: Lifecycle state transitions (`previous_status`, `new_status`, `reason`, `changed_by`).
- `subscription_plan` / `subscription`: Commercial plan definitions and tenant subscriptions.
- `license` / `license_assignment`: Seat limits, expiry, status, and unique active user seat assignments.
- `feature_catalog` / `plan_feature` / `entitlement`: Feature flags per plan and tenant.
- `permission`: Global permission catalog (`code`, `object_name`, `action`).
- `operator`: Platform super-admin registry.
- `membership`: User-to-tenant role and grant mapping.
- `audit`: Append-only audit log (`UPDATE`/`DELETE`/`TRUNCATE` revoked from runtime roles).

## `sv_auth` (Identity Foundation)
- `user`: Core user record (`id`, `email`, `display_name`, `status`, `mfa_enabled`).
- `user_identity`: External provider linkage (`better_auth`, `supabase`, `oidc`).
- `user_invitation`: Tenant invite tokens (`token_hash`, `role`, `status`, `expires_at`).

## `sv_data` (Tenant-Owned Data Plane)
- `organization`, `branch`, `department`, `warehouse`, `financial_year`, `organization_settings`
- `user_branch_assignment`, `user_warehouse_assignment`, `user_preference`
- `role`, `role_hierarchy`, `profile`, `profile_permission`, `permission_set`, `permission_set_assignment`, `record_sharing_rule`
- `system_settings`, `number_sequence`, `idempotency_record`, `integration_configuration`
