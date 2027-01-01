# Master Data Lifecycle Checkpoint

## Implemented

The existing Master Data architecture already provided edit, clone, archive and restore for products, categories and brands. This checkpoint adds safe physical deletion only for unused Product Categories and Brands:

- `DELETE /v1/tenants/:id/master-data/categories/:catId`
- `DELETE /v1/tenants/:id/master-data/brands/:brandId`

Both routes use the existing commercial-module entitlement, tenant context, object permission and record-scope checks. The service locks the target record, checks child categories and all product references, and returns a clear conflict instead of deleting referenced history. The Client Portal Catalog Masters detail view exposes a confirmed `Delete unused` action for Categories and Brands.

Products continue to use archive/restore rather than physical deletion. Historical prices, tax snapshots, product references and inventory records are unchanged.

## Vyapar AI handoff

These APIs are reusable through the existing authorized service boundary. Future Business Action Registry adapters should require `products.delete`, resolve the tenant-scoped record, present the dependency conflict as a preview error, and require the existing confirmation/security policy. No AI registry, provider or UI component was modified.

## Verification

- Focused Master Data lifecycle tests: 2/2 passed.
- API and Client Portal typechecks: passed.
- Full build, security and live acceptance: pending this checkpoint; no customer data was modified.
