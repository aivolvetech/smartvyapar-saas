# M11 — Smart Vyapar RDMS Mobile API Contracts (Verified Backend Endpoints)

All paths are relative to `API_BASE_URL` (staging: `https://staging-api.aivolvetech.in`).  
Every `/v1/tenants/*` request MUST include:
- `Authorization: Bearer <better-auth-session-token>`
- `X-SV-Client-Channel: MOBILE`
- `Content-Type: application/json`

---

## 1. Authentication & TOTP MFA (Better Auth)

| Flow | Method & Path | Payload / Headers | Response |
| --- | --- | --- | --- |
| Sign In | `POST /api/auth/sign-in/email` | `{ email, password }` | Session + `set-auth-token` header (or `{ twoFactorRedirect: true }`) |
| Verify TOTP Login | `POST /api/auth/two-factor/verify-totp` | `{ code }` + `Authorization: Bearer <token>` | Elevates session to `aal2` + `set-auth-token` |
| Enroll TOTP MFA | `POST /api/auth/two-factor/enable` | `{ password }` | `{ totpURI, backupCodes }` |
| Get Session | `GET /api/auth/get-session` | `Authorization: Bearer <token>` | `{ user, session }` |
| Sign Out | `POST /api/auth/sign-out` | `Authorization: Bearer <token>` | Revokes current session |
| Invitation Preview | `GET /v1/invitations/preview?token=...` | Public (rate-limited) | `{ valid, status, companyName, email, role, accountExists }` |

---

## 2. Tenant, Organization, Branch & Warehouse Selection

| Capability | Method & Path | Permission | Notes |
| --- | --- | --- | --- |
| List My Tenants | `GET /v1/tenants` | Authenticated user | Returns authorized tenant summaries |
| Tenant Context & Scope | `GET /v1/tenants/:id/context` | `core.context.read` | Returns role, `grants`, `effectivePermissions`, `allowedOrganizations`, `allowedBranches`, `allowedWarehouses`, `mobileAccess` |
| Organizations | `GET /v1/tenants/:id/organizations` | `core.context.read` | Scoped to user's allowed orgs |
| Branches | `GET /v1/tenants/:id/branches` | `core.context.read` | Scoped to user's allowed branches |
| Warehouses | `GET /v1/tenants/:id/warehouses` | `core.context.read` | Scoped to user's allowed warehouses |

---

## 3. Products, Customers & Server-Authoritative Pricing

| Capability | Method & Path | Permission | Notes |
| --- | --- | --- | --- |
| List / Search Products | `GET /v1/tenants/:id/master-data/products` | `products.read` | Supports barcode/SKU/name filtering |
| List / Search Customers | `GET /v1/tenants/:id/master-data/customers` | `customers.read` | Scoped by org/branch |
| Resolve Price | `POST /v1/tenants/:id/master-data/pricing/resolve` | `pricing.read` | Server-authoritative price book + GST resolution |

---

## 4. Inventory Availability

| Capability | Method & Path | Permission | Notes |
| --- | --- | --- | --- |
| Stock Balances | `GET /v1/tenants/:id/inventory/balances` | `inventory.read` | Filterable by warehouse/product; scoped to allowed warehouses |
| Product Stock | `GET /v1/tenants/:id/inventory/balances/product/:productId` | `inventory.read` | Real-time warehouse breakdown |
| FEFO Batch Pick | `GET /v1/tenants/:id/inventory/fefo-pick` | `inventory.read` | Expiry-ordered batch suggestion |

---

## 5. Sales Order Booking, Invoicing & Returns

| Capability | Method & Path | Permission | Idempotency |
| --- | --- | --- | --- |
| List Sales Docs | `GET /v1/tenants/:tenantId/sales/documents` | `sales.read` | Supports `limit` & `offset` (`hasMore` pagination) |
| Get Doc Detail | `GET /v1/tenants/:tenantId/sales/documents/:id` | `sales.read` | Includes lines, taxes, allocations |
| Create Quote / Order | `POST /v1/tenants/:tenantId/sales/documents` | `sales.create` | **Required `idempotencyKey`**; server computes GST & totals |
| Post Invoice / Delivery | `POST /v1/tenants/:tenantId/sales/documents/:id/post` | `sales.post` | **Required `idempotencyKey`**; enforces stock & credit limit |
| Sales Return | `POST /v1/tenants/:tenantId/sales/documents/:id/return` | `sales.return` | Preserves original issue cost & partial credit remainder |

---

## 6. Distribution: Beat Plans, Visits, Schemes & Collections

| Capability | Method & Path | Permission | Notes |
| --- | --- | --- | --- |
| Beat Plans | `GET /v1/tenants/:tenantId/distribution/beat-plans` | `distribution.read` | Field rep daily beat schedule |
| Beat Visits | `GET /v1/tenants/:tenantId/distribution/beat-plans/:id/visits` | `distribution.read` | Outlet visit list |
| Check-In / Check-Out | `POST /v1/tenants/:tenantId/distribution/outlet-visits/:id/transition` | `distribution.visit` | Records visit state & geo coordinates |
| Distribution Orders | `POST /v1/tenants/:tenantId/distribution/orders` | `distribution.order` | Server-authoritative scheme & pricing calculation |
| Preview Order Schemes | `POST /v1/tenants/:tenantId/distribution/orders/preview` | `distribution.read` | Dry-run scheme/discount calculation |
| Record Collection | `POST /v1/tenants/:tenantId/distribution/collections` | `distribution.collect` | Immutable collection receipt (reversal via explicit action) |

---

## 7. Missing Mobile-Specific Backend Capabilities (Planned Phase 2)

1. **Device Push Registration:** `POST /v1/me/devices` & `DELETE /v1/me/devices/:id` for FCM/APNs tokens (not yet implemented).
2. **Delta Sync Endpoints:** `updatedAfter` cursor parameter across master-data/customers/products/beat-plans for efficient mobile delta sync (currently offset/limit or list).
3. **Signed Invoice PDF / Share Link:** Dedicated server-generated PDF stream endpoint for WhatsApp/system-share sheet on mobile (web currently uses print/HTML view).
4. **CORS / Native Origin:** Native React Native requests omit browser `Origin` headers (already allowed by `apps/api/src/main.ts` CORS middleware); if an embedded WebView uses a custom origin, add explicit allowlisting.
