# MFA and P0 migration compatibility

The integrated branch feature/tenant-mfa-p0-integration uses this additive sequence:

| Migration | Responsibility | Compatibility |
| --- | --- | --- |
| 052_m11_intelligent_onboarding_ai_guide.sql | M11 guide/import foundation | Existing file unchanged |
| 053_m11_2_vyapar_ai_bi.sql | BI conversations and config | Existing file unchanged |
| 054_m11_3_vyapar_ai_action_agent.sql | AI action/workflow engine | Existing file unchanged |
| 055_tenant_mfa_policy.sql | Tenant MFA enum, legacy backfill, enrollment helper | Existing file unchanged |
| 056_p0_auth_portal_isolation.sql | Client/Platform session portal scope and operator lookup | Renumbered from the un-applied P0 branch file 053_p0_auth_portal_isolation.sql |

No migration from 000 through 055 was edited or rechecksummed. The migration runner rejects duplicate prefixes and checksum changes. The P0 SQL is behaviorally unchanged after renumbering; only its filename and sequence comment were reconciled.

P0 platform endpoints require a PLATFORM-scoped session. Client sessions and bearer tokens cannot access Platform Admin MFA policy endpoints. Platform operator aal2 remains mandatory.

Typed contracts:

- TenantMfaPolicy = REQUIRED | OPTIONAL | DISABLED
- GET/PATCH /v1/platform/tenants/:id/mfa-policy
- GET/PATCH /v1/tenants/:id/system-settings with mfaPolicy
- GET /v1/tenants/:id/mfa/status
- POST /v1/tenants/:id/mfa/disable with currentPassword, optional totpCode and confirm true
- PersonalMfaStatusDto and DisablePersonalMfaResultDto

No database was migrated in this environment. Live migration verification requires the authorized disposable PostgreSQL 18 configuration.
