# 16. Hinglish Quick-Start Guide (आसान गाइड)

**Smart Vyapar RDMS** mein aapka swagat hai! Yeh guide naye business owners, accountants, aur billing staff ke liye simple Hinglish mein banayi gayi hai.

## Step 1: Login aur MFA Setup (Suraksha Zaroori Hai)
1. Aapko email par **Account Activation Link** milega (email mein password kabhi nahi aata).
2. Link khol kar apna **strong password** set karein.
3. Login ke baad apne phone mein **Google Authenticator** ya **Microsoft Authenticator** app se QR code scan karke **6-digit TOTP code** daalein.
4. *Dhyan dein:* Read-only kaam normal login (`aal1`) par chalte hain, lekin **Setup / Admin** changes ke liye **MFA (`aal2`)** zaroori hai.

![First Login](screenshots/07-first-login.png)
![MFA Enrollment](screenshots/08-mfa-enrollment.png)

## Step 2: Company, Branch aur Warehouse Set Karein
1. Top bar mein **Setup** (gear icon) par click karein.
2. **Company Information** mein apna Legal Name aur GSTIN check karein.
3. Apni **Branches** (jaise *Mumbai HO*, *Pune Branch*) aur **Warehouses** (*Mumbai Main Depot*, *Pune Depot*) add karein.
4. **Go-Live Readiness** khol kar **Run Operational Bootstrap** dabayein — isse default UOMs (`PCS`, `BOX`, `KG`), GST rates, Price Book aur Accounting Book apne aap ready ho jaayenge.

![Go-Live Readiness](screenshots/09-onboarding-readiness.png)

## Step 3: Products, Customers, Suppliers aur Opening Stock Import Karein
1. *Note:* Abhi sirf **CSV (`.csv`)** file import hoti hai (Excel `.xlsx` ko pehle CSV UTF-8 mein save karein).
2. **Validate CSV (Dry-Run)** se pehle error check karein, phir **Commit Import** karein.
3. **Opening Stock** upload karte waqt sahi **Warehouse** aur **Effective Date** chunein.

## Step 4: Rozana Ka Kaam (Purchase, Billing, Payment, Distribution)
- **Classic vs Modern Mode:** Agar aapko Tally jaisa fast keyboard screen pasand hai toh **Classic Mode** chunein; visual cards ke liye **Modern Mode** chunein.
- **Purchase:** `PO -> GRN (Stock aaya) -> Purchase Invoice -> Supplier Payment`.
- **Sales & POS:** `Sales Order -> Invoice -> Customer Receipt -> Return / Credit Note`.
- **Distribution:** Field visits, Retailer orders, `10%` ya `Buy 2 Get 1` Schemes, aur Claims sab ek hi jagah track hote hain!

![Sales Order Classic](screenshots/16-sales-order-classic.png)
![Distribution Dashboard](screenshots/21-distribution-dashboard.png)
