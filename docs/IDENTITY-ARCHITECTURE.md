# Identity Architecture — Smart Vyapar RDMS (M03)

## Principles
1. **Application-Owned Internal UUIDs**: All business and membership records reference `sv_auth.user(id)` UUIDs, never raw external provider IDs.
2. **Explicit Identity Linking**: `sv_auth.user_identity` maps `(provider, provider_subject)` → `user_id`. Identities are NEVER auto-linked solely by matching email addresses.
3. **10-Step Context Resolution**: Every tenant request resolves external identity → internal user → active user status → active membership → active tenant → valid license → branch/warehouse scope → effective permissions.
