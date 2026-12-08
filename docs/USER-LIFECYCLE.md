# User Lifecycle — Smart Vyapar RDMS (M03)

1. **Invitation (`POST /v1/tenants/:id/invitations`)**: `OWNER`/`ADMIN` with `aal2` MFA creates a 72-hour invitation under a tenant seat advisory lock (`pg_advisory_xact_lock`). Only SHA-256 `token_hash` is persisted.
2. **Acceptance (`POST /v1/invitations/accept`)**: Authenticated user presents the raw token; server verifies `PENDING` status, non-expiry, email match, and seat availability, then atomically creates `sv_auth.user`, `sv_control.membership`, and `sv_control.license_assignment`.
3. **Suspension / Reactivation (`PATCH /v1/tenants/:id/users/:userId/status`)**: Suspends membership and revokes active `license_assignment` seats; audited in `sv_control.audit`.
4. **Removal (`DELETE /v1/tenants/:id/users/:userId`)**: Deactivates membership and revokes active seat.
5. **Session Revocation**: Better Auth `revokeSessions()` invalidates all active sessions across devices.
