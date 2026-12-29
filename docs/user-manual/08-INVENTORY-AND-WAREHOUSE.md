# 08. Multi-Warehouse Inventory & Stock Ledger

## Authoritative Stock Ledger
In Smart Vyapar RDMS, the **Stock Ledger** is the single source of truth for all stock movements (`OPENING_STOCK`, `PURCHASE_RECEIPT`, `SALES_ISSUE`, `TRANSFER_OUT`, `TRANSFER_IN`, `ADJUSTMENT`, `RETURN`). Balances are transactionally maintained projections and can never be edited directly.

## Key Inventory Operations
- **Stock Overview:** Check on-hand, reserved, and available quantities by warehouse and storage bin/location.
- **Stock Transfers:** Move goods between branches/warehouses (e.g., *Mumbai Main Depot* -> *Pune Main Depot*) with dispatch and receipt tracking.
- **Stock Reservations:** Reserve stock against approved sales orders before invoicing.
- **Physical Stock Count:** Record cycle counts and post approved variance adjustments.

![Inventory Stock Overview](screenshots/14-inventory-stock.png)
