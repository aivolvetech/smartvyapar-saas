# 05. User Roles, Profiles & Permission Sets

## Setup Navigation for Access Control
In **Setup**, administrators manage:
- **Users:** Invite team members, activate/deactivate accounts, assign Organization/Branch/Warehouse scope, assign Licenses, and revoke active sessions.
- **Roles & Hierarchy:** Visual expandable reporting tree (`OWNER` -> `ADMIN` / `MANAGER` -> `STAFF`) with circular-hierarchy prevention.
- **Profiles & Permission Sets:** Grant module-level and object/field-level permissions (`sales.*`, `purchase.*`, `inventory.*`, `accounting.*`, `distribution.*`, `admin.*`).
- **Effective Access Summary:** Inspect exact combined permissions, branch/warehouse scope, and license type for any user.

## Security Guardrails
- The last active **OWNER** cannot be deactivated accidentally.
- Tenant administrators cannot assign license types not allocated to their tenant by Platform Admin.
- Role hierarchy never bypasses object permissions, field-level security (FLS), or warehouse scope.

![Client Invitations](screenshots/05-invitation-sent.png)
