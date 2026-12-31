# MFA and P0 migration compatibility

The integrated branch feature/tenant-mfa-p0-integration uses this additive sequence:

| Migration | Responsibility | Compatibility |
| --- | --- | --- |
| 052_m11_intelligent_onboarding_ai_guide.sql | M11 guide/import foundation | Existing file unchanged |
| 053_m11_2_vyapar_ai_bi.sql | BI conversations and config | Existing file unchanged |
| 054_m11_3_vyapar_ai_action_agent.sql | AI action/workflow engine | Existing file unchanged |
| 055_tenant_mfa_policy.sql | Tenant MFA enum, legacy backfill, enrollment helper | Corrected before release: UUID-safe enrollment predicates |
| 056_p0_auth_portal_isolation.sql | Client/Platform session portal scope and operator lookup | Renumbered from the un-applied P0 branch file 053_p0_auth_portal_isolation.sql |

Migrations 000 through 054 were not edited or rechecksummed. Migration 055 was independently verified as not applied in the available authorized target evidence; it was repaired before release. The migration runner rejects duplicate prefixes and checksum changes. The P0 SQL is behaviorally unchanged after renumbering; only its filename and sequence comment were reconciled.

The CI failure root cause was `sv_auth.is_user_mfa_enrolled(uuid)` comparing the UUID columns `ba_user.id` and `ba_two_factor."userId"` to `p_user_id::text`. Both predicates now compare directly to `p_user_id`, preserving the function signature and behavior without a cast. Migration 056 was reviewed and its `operator.user_id = p_user_id` predicate is UUID-safe.

P0 platform endpoints require a PLATFORM-scoped session. Client sessions and bearer tokens cannot access Platform Admin MFA policy endpoints. Platform operator aal2 remains mandatory.

Typed contracts:

- TenantMfaPolicy = REQUIRED | OPTIONAL | DISABLED
- GET/PATCH /v1/platform/tenants/:id/mfa-policy
- GET/PATCH /v1/tenants/:id/system-settings with mfaPolicy
- GET /v1/tenants/:id/mfa/status
- POST /v1/tenants/:id/mfa/disable with currentPassword, optional totpCode and confirm true
- PersonalMfaStatusDto and DisablePersonalMfaResultDto

Local PostgreSQL/Docker is unavailable in this environment. The repaired chain must be verified by the PostgreSQL 18 service in the next GitHub CI run; no customer or shared staging database was migrated.
