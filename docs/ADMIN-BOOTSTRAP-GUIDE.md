# Administrator Account Bootstrap Guide

## Platform Super Admin Bootstrap
1. Provision a user in Better Auth (or configured external provider) and enroll TOTP MFA (`aal2`).
2. As `sv_migrator` (or privileged DB admin), insert the user's UUID into `sv_control.operator(user_id, active)`:
   ```sql
   INSERT INTO sv_control.operator (user_id, active) VALUES ('<OPERATOR_UUID>', true);
   ```
3. Sign in at the Platform Admin Portal (`http://127.0.0.1:5174`), complete TOTP MFA verification, and load the tenant directory.

## First Tenant Owner Bootstrap
1. Create the tenant in `sv_control.tenant`, license in `sv_control.license`, and initial `OWNER` membership in `sv_control.membership` + `sv_control.license_assignment`.
2. Sign in at the Client Portal (`http://127.0.0.1:5173`), enroll MFA (`aal2`), and invite additional `ADMIN` / `OPERATOR` users via the Administration Console.
