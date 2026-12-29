# 01. Quick Start Guide

## Choose Your Workspace Mode
Smart Vyapar RDMS supports two client workspace modes, switchable from the top header:
- **Modern Mode:** Card-based layout with multi-tab workspace, visual dashboards, and side navigation.
- **Classic Mode:** Tally-inspired high-contrast, keyboard-first interface designed for fast voucher entry and POS billing.

![Client Portal Modern Workspace](screenshots/10-client-workspace-modern.png)
![Client Portal Classic Workspace](screenshots/11-client-workspace-classic.png)

## Day-1 Launch Checklist (15 Minutes)
1. **Activate Account & Enroll MFA:** Open your invitation link, set a strong password, and pair Google Authenticator / Microsoft Authenticator (`aal2`).
2. **Verify Company & Branches:** Click the **Setup** gear icon -> **Company Information** -> confirm Organization, Branches, and Warehouses.
3. **Run Operational Bootstrap:** Open **Setup** -> **Go-Live Readiness** -> click **Run Operational Bootstrap** to seed default UOMs, GST tax rates, price book, and accounting book.
4. **Import CSV Masters:** Import `products.csv`, `customers.csv`, and `suppliers.csv` using **Validate (Dry-Run)** before **Commit**.
5. **Post Opening Stock:** Upload `opening-stock.csv` for each warehouse and verify the Stock Overview.

![Go-Live Readiness](screenshots/09-onboarding-readiness.png)
