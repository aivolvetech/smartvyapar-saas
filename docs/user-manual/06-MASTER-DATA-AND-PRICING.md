# 06. Master Data & Pricing Management

## Standard Business Masters
Under **Master Data**, maintain:
- **Products:** SKU code, name, HSN/SAC code, category, brand, base & alternate UOMs, purchase price, selling price, MRP, and GST tax rate.
- **Categories & Brands:** Hierarchical categories and brand/manufacturer mappings.
- **Units of Measure (UOM):** Exact decimal precision settings (e.g., `PCS`, `BOX`, `KG`, `LTR`); incompatible fractional quantities are rejected rather than silently rounded.
- **Customers & Suppliers:** GSTIN, credit limit, credit days, payment terms, and assigned price book.
- **Price Books & Tax Rates:** Retail vs Wholesale price books scoped by organization, branch, and currency, plus GST (`CGST`, `SGST`, `IGST`) calculators.

![Product Master](screenshots/12-master-data-products.png)
