# Master Data Dependency Matrix (M11)

| Order | Step Key | Entity | Required Prerequisites | Optional? | Setup Route |
| :--- | :--- | :--- | :--- | :--- | :--- |
| 1 | `business_profile` | Company Profile | Tenant active | No | `setup-company` |
| 2 | `organization` | Organization | Business Profile | No | `setup-company` |
| 3 | `financial_year_accounting` | Financial Year & Book | Organization | No | `accounting-dashboard` |
| 4 | `branches` | Branch | Organization | No | `setup-company` |
| 5 | `warehouses` | Warehouse | Branch | No | `warehouse-management` |
| 6 | `units` | `UNIT_OF_MEASURE` | Organization | No | `units` |
| 7 | `categories` | `CATEGORY` | Organization | Yes | `categories` |
| 8 | `brands` | `BRAND` | Organization | Yes | `brands` |
| 9 | `tax_rates` | `TAX_RATE` | Organization | No | `tax` |
| 10 | `products` | `PRODUCT` | Units, Tax Rates | No | `products` |
| 11 | `customers` | `CUSTOMER` | Organization | No | `customers` |
| 12 | `suppliers` | `SUPPLIER` | Organization | No | `suppliers` |
| 13 | `price_books` | `PRICE_BOOK` | Products | Yes | `price-lists` |
| 14 | `opening_balances` | `OPENING_CUSTOMER_BALANCE` / `OPENING_SUPPLIER_BALANCE` | Accounting Book, Customers/Suppliers | Yes | `accounting-dashboard` |
| 15 | `opening_stock` | `OPENING_STOCK` | Warehouses, Products | Yes | `stock-overview` |
| 16 | `users_permissions` | Users & Roles | Branches, Warehouses | Yes | `setup-users` |
| 17 | `readiness_validation` | Go-Live Readiness | All Required Steps | No | `setup-onboarding` |
