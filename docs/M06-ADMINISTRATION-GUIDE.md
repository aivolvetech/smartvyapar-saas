# Smart Vyapar RDMS — M06 Client Setup & Administration Guide

**Product:** Smart Vyapar RDMS (`v0.1.0`)
**Company:** AIVOLVE Tech
**Audience:** Tenant Owners (`OWNER`) and Client Administrators (`ADMIN`)

---

## 1. Accessing Client Setup Workspace

1. Sign in to the Client Web Portal (`http://127.0.0.1:5173`).
2. Complete **TOTP MFA (`aal2`)** verification from the topbar profile card (**Verify / Set Up MFA**). Client Setup administrative write and security inspection actions fail closed with `403` unless the session is MFA-verified (`aal2`).
3. Select **Administration → Client Setup & Security** from the left navigation rail.
4. Daily business module navigation remains separated from the Setup rail. Use **Quick Find** inside Setup to filter configuration pages, and return via **← Setup Home** where **Recently Visited Settings** and **Frequently Used Settings** are tracked per workspace.

---

## 2. User Management & Access Controls

Navigate to **Identity & Access → User Management**:
- **Invite Users**: Enter a work email and initial role (`OPERATOR` or `ADMIN`). Copy the one-time invitation token from the confirmation banner and share it securely. Invited recipients must register via the invitation token (`POST /v1/invitations/register`) and accept it after authentication (`POST /v1/invitations/accept`).
- **Activate / Deactivate / Remove Memberships**: Suspending or removing a user immediately revokes their active license seat (`active_users` quota released atomically) and logs an immutable audit event. The last active tenant `OWNER` cannot be deactivated, removed, or demoted.
- **Role Updates**: Only a tenant `OWNER` may promote a user to `OWNER` or modify an existing `OWNER`. Self-role changes are blocked.
- **Profile, Hierarchy & Location Assignments**: Assign the user's **Profile**, **Reporting Hierarchy Role**, **Authorized Branches**, and **Authorized Warehouses**.
- **Permission Sets**: Attach or remove additive permission sets directly from the user panel.
- **License Seat Management**: Assign available allocated license types, transfer seats between active tenant members, or revoke seats with an audit reason.

---

## 3. Roles & Organizational Hierarchy

Navigate to **Identity & Access → Roles & Hierarchy**:
- View the interactive expandable tree of reporting roles and assigned user counts.
- Create new roles, edit role descriptions, or reassign a role's parent via **Move Role**.
- **Circular Hierarchy Prevention**: Moving an ancestor role beneath any subordinate node is rejected (`400 Circular role hierarchy detected`) using server-side cycle detection.
- **Deletion Protection**: System roles, roles with child nodes, and roles still assigned to users cannot be deleted.

---

## 4. Profiles & Field-Level Security

Navigate to **Identity & Access → Profiles**:
- Create new profiles or **Clone** an existing profile (cloning copies object permissions, allowed modules, and field-level security rules into an editable custom profile).
- Configure the **Object & System Permission Matrix**, **Module Visibility**, and **Field-Level Security (FLS)** (`canRead`, `canEdit` per object/field).
- **License & Delegation Guardrails**: Admins without `OWNER` role cannot grant permissions they do not hold (`canDelegate`), and active user license `max_permissions` limits are enforced on save.
- System profiles and profiles assigned to users cannot be deleted.

---

## 5. Permission Sets

Navigate to **Identity & Access → Permission Sets**:
- Create, edit, and clone additive permission sets.
- Assign or remove users directly from a permission set.
- **License Compatibility**: Permission sets containing write/admin grants cannot be assigned to users on a `READ_ONLY` license type (`read_only_user`), and bounded delegation prevents privilege escalation.

---

## 6. Effective Access Inspector

Navigate to **Identity & Access → Effective Access Inspector** (or click **Inspect Effective Access** from any User Management record):
- Select any tenant user and click **Re-Evaluate Access**.
- Displays server-computed evaluation of: Account status, Membership status/role, Tenant lifecycle, Subscription validity, Assigned license & expiration, Read-Only flag, Profile, Role Hierarchy, Permission Sets, Enabled Tenant Features, Effective Permissions with Source Attribution (`MEMBERSHIP_GRANT`, `PROFILE`, `PERMISSION_SET`), Field-Level Security overrides, Organization/Branch/Warehouse scope, and explicit **Access Denial Reasons**.

---

## 7. Company & Organization Settings

Navigate to **Company & Structure → Company & Organization Settings**:
- **Company Legal & GSTIN**: Maintain legal entity name, trade/display name, GSTIN, PAN/Tax ID, HTTPS logo URL preview, contact info, billing address, and dispatch address.
- **Timezone, Currency & Formats**: Configure timezone, ISO 3-letter currency, date format (`DD/MM/YYYY`, `YYYY-MM-DD`, `MM/DD/YYYY`), time format (`12h`/`24h`), number/locale formatting (`en-IN`, `en-US`), idle timeout (15–1440 minutes), and tenant-wide MFA policy.
- **Orgs, Branches, Warehouses & FY**: Create or activate/deactivate structures under atomic quota enforcement (`organizations`, `branches`, `warehouses`), manage departments, and define financial years.
- **Document Numbering**: Configure organization + branch document numbering prefixes (`INV-`, `PO-`, etc.) and zero-padding without manual counter corruption.

---

## 8. Security Center & M07 Extensibility Readiness

Navigate to **Security & Licensing → Security Center & Audit**:
- **Active Sessions & MFA**: Inspect active tenant user sessions (`aal1` vs `aal2`, MFA enrollment status, IP, user agent, expiration) without exposing tokens, secrets, passwords, or backup codes. Click **Revoke Session** to invalidate a user session immediately (`401` on next request).
- **Login & Failed Auth History**: Monitor `LOGIN_SUCCESS`, `LOGIN_FAILED`, `MFA_VERIFIED`, `MFA_ENROLLED`, and `SESSION_REVOKED` events scoped strictly to your tenant's users and invitees.
- **Admin & Permission Audit**: Filter immutable audit records across all tenant actions or specifically permission/profile/role/membership changes.
- **License Change History**: Review append-only seat assignment, transfer, and revocation logs.
- **M07 Schema Readiness**: Inspect prepared M07 TypeScript metadata contracts (`CustomObjectMetadata`, `CustomFieldMetadata`, `PageLayoutMetadata`, `RecordTypeMetadata`, `ListViewMetadata`, `ValidationRuleMetadata`). Runtime custom objects remain disabled until M07.
