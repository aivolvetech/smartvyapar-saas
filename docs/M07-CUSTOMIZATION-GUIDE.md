# M07 Customization & Administration Guide

## 1. Creating a Custom Business Object
1. Open **Client Portal -> Client Setup & Security -> Customization (M07) -> Object Manager**.
2. Expand **+ Create New Custom Object**, enter a snake_case `apiName` (e.g., `service_request`), singular/plural labels, and choose `TEXT` or `AUTO_NUMBER` for Record Name.
3. Add fields under the **Fields** tab using any of the 16 supported types (`TEXT`, `LONG_TEXT`, `INTEGER`, `DECIMAL`, `CURRENCY`, `PERCENTAGE`, `CHECKBOX`, `DATE`, `DATETIME`, `EMAIL`, `PHONE`, `URL`, `PICKLIST`, `MULTI_PICKLIST`, `LOOKUP`, `AUTO_NUMBER`).
4. Click **Publish Object & Fields**. After publication, `apiName` becomes permanently immutable and an immutable version snapshot is stored.
5. Configure **Object Permissions** per Profile (`Read`, `Create`, `Update`, `Delete`) and configure **Field-Level Security (FLS)** under **Setup -> Profiles**.

## 2. Page Layouts, Record Types & Validation Rules
- **Page Layout Builder**: Organize fields into 1-column or 2-column sections, choose `ALL`/`CREATE`/`EDIT`/`DETAIL`, preview the form, assign to profiles, and **Publish Layout**. Note: layout UI flags never bypass server FLS.
- **Record Types & Rules**:
  - Define Record Types with `UPPER_SNAKE` developer names, assign default Page Layouts, restrict allowed `PICKLIST` / `MULTI_PICKLIST` values, and restrict availability by Profile.
  - Create **Declarative Validation Rules** using structured `AND`/`OR`/`NOT` conditions (`IS_BLANK`, `IS_NOT_BLANK`, `EQUALS_VALUE`, `NUMERIC_COMPARE`, `DATE_COMPARE`, `FIELD_COMPARE`). Arbitrary JavaScript (`eval`) and raw SQL are rejected at both API and evaluator levels.

## 3. Adding to RDMS Navigation & Managing Records
1. In **Object Manager -> Navigation Tab**, choose a label, approved icon (`layers`, `briefcase`, `clipboard`, `box`, `file`, `wrench`, `users`, `shield`, `tag`, `truck`), sort order, and permitted profiles.
2. Users see the tab under **Custom Modules** in `RdmsWorkspace` and via Global Search.
3. In the dynamic workspace, users can create **Personal** or **Shared** (Admin-only) List Views, create/edit records with automatic validation & optimistic concurrency protection, and inspect change history under **RecordDetail -> Activity**.
