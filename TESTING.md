# TESTING.md — Testing Guide & Expected Results

## 1. Fictional Mock Suppliers
Automatically seeded into the `Suppliers` sheet when you run **Setup Sheets & Sample Suppliers**:

| Supplier ID | Supplier Name | Tax ID | Aliases | Status |
| :--- | :--- | :--- | :--- | :--- |
| `SUP-001` | Northstar Cloud Technologies Inc. | `US-94-1100001` | `Northstar Cloud; Northstar Tech` | `ACTIVE` |
| `SUP-002` | BlueHarbor Freight & Logistics LLC | `US-94-2200002` | `BlueHarbor Logistics; BlueHarbor Freight` | `ACTIVE` |
| `SUP-003` | Apex Office Solutions Ltd. | `US-94-3300003` | `Apex Office; Apex Solutions` | `ACTIVE` |

*(Scenario 11 uses **Sunbeam Creative Studio Inc.**, `US-94-9900099`, which is intentionally omitted from `Suppliers`.)*

---

## 2. Twelve End-to-End Test Scenarios
All mock files are located in `mock_data/files/`, use **USD**, and are marked **`SAMPLE – FOR TESTING ONLY`**.

| # | Scenario | Test File (`mock_data/files/`) | Module 01 Expected Result | Full V1 Expected Result (Modules 01–03) |
| :-: | :--- | :--- | :--- | :--- |
| 1 | Standard PDF invoice | `01_northstar_inv_2026_001.pdf` | Saved to Drive, `Processing_Queue = INGESTED`, labeled `INVOICE_INGESTED` | New row in `Invoices` (`SUP-001`, `NS-2026-001`, `1,500.00 USD`) |
| 2 | JPG image invoice | `02_blueharbor_inv_2026_010.jpg` | Saved to Drive, `Processing_Queue = INGESTED` | New row in `Invoices` (`SUP-002`, `BH-2026-010`, `850.00 USD`) |
| 3 | Scanned PDF invoice | `03_apex_inv_scan_2026_105.pdf` | Saved to Drive, `Processing_Queue = INGESTED` | OpenAI OCR → new row in `Invoices` (`SUP-003`, `AX-2026-105`, `1,250.00 USD`) |
| 4 | Resend of processed file | Re-attach `01_northstar_inv_2026_001.pdf` | `SHA-256` match → `DUPLICATE_FILE`, no new Drive file | Skipped by AI; no duplicate in `Invoices` |
| 5 | Identical file renamed | `05_northstar_inv_2026_001_renamed.pdf` | `SHA-256` match → `DUPLICATE_FILE`, no new Drive file | Skipped by AI; no duplicate in `Invoices` |
| 6 | Same invoice re-scanned | `06_northstar_inv_2026_001_rescan.pdf` | New `SHA-256` → saved to Drive, `INGESTED` | Layer-2 `SUP-001 + NS-2026-001` identical content → `DUPLICATE_CONTENT` log |
| 7 | Same supplier & invoice no, changed amount | `07_northstar_inv_2026_001_amount_changed.pdf` | New `SHA-256` → saved to Drive, `INGESTED` | Original preserved in `Invoices`; new version (`1,850.00 USD`) in `Invoice_Versions` |
| 8 | Two suppliers with same invoice number | `08_blueharbor_same_inv_no_NS_2026_001.pdf` | Saved to Drive, `INGESTED` | Distinct key `SUP-002 + NS-2026-001` → new row in `Invoices` (`920.00 USD`) |
| 9 | Missing Total Amount | `09_apex_missing_amount.pdf` | Saved to Drive, `INGESTED` | Routed to `Exceptions` |
| 10 | Blurry / unreadable image | `10_blurry_unreadable.jpg` | Saved to Drive, `INGESTED` | Routed to `Exceptions` |
| 11 | Unregistered supplier | `11_unregistered_supplier_sunbeam.pdf` | Saved to Drive, `INGESTED` | Routed to `Exceptions` |
| 12 | Multiple attachments in one email | `12a_blueharbor_multi_1.pdf` + `12b_apex_multi_2.jpg` (+ optional `12c_signature_icon_small.png` or inline signature image) | Regular attachments (`12a`, `12b`, and `12c` if attached normally) are saved (`INGESTED`); inline `cid:` images are excluded | `12a` (`640.00 USD`) and `12b` (`480.00 USD`) in `Invoices`; non-invoice regular image in `Exceptions` |

---

## 3. Step-by-Step Manual Testing Guide for Module 01

### Step 1: Create the Gmail Label
1. Open Gmail.
2. In the left sidebar, click **Create new label** and name it `INVOICE_TEST`.

### Step 2: Set Up Google Sheets & Apps Script
1. Create a new Google Sheet (e.g., `Invoice Automation V1`).
2. Go to **Extensions → Apps Script**.
3. Add the 6 `.gs` files from `src/` (`00_Config`, `01_SheetSetup`, `02_Logger`, `03_DriveStorage`, `04_QueueRepository`, `05_EmailIngestion`) and save (`Ctrl+S` / `Cmd+S`).
4. Return to the Google Sheet and reload the page (`F5`).
5. Click **Invoice Automation → Setup Sheets & Sample Suppliers** and authorize the script when prompted.
6. In Google Drive, create or open your root archive folder (e.g., `Invoices`), copy its Folder ID from the URL (after `folders/`), and paste it into `DRIVE_ROOT_FOLDER_ID` in the `Settings` sheet.

### Step 3: Send Test Emails
Send 3 emails to yourself and apply the `INVOICE_TEST` label to all three:
- **Email 1**: Attach `01_northstar_inv_2026_001.pdf` (Scenario 1).
- **Email 2**: Attach `05_northstar_inv_2026_001_renamed.pdf` (Scenario 5 — identical bytes, different filename).
- **Email 3**: Attach `12a_blueharbor_multi_1.pdf` and `12b_apex_multi_2.jpg` (Scenario 12).

### Step 4: Run & Verify
1. Click **Invoice Automation → Run Module 01 (Email Ingestion)**.
2. **Drive**: `<Root Folder>/YYYY-MM/` contains 3 archived files prefixed with `PROC-...`. Email 2 is not duplicated.
3. **`Processing_Queue`**: Contains 4 rows (`3 INGESTED`, `1 DUPLICATE_FILE` referencing Email 1's `Processing ID`).
4. **Gmail**: All 3 threads have the `INVOICE_INGESTED` label; read/unread status is unchanged.

---

## 4. Module 01 Regression Test Cases (Review Fixes)

| Test ID | Verification Target | How to Test | Expected Result |
| :-: | :--- | :--- | :--- |
| **M1-01** | Deterministic `Processing ID` crash recovery | Keep an archived file `<PROC-ID>_<filename>` in Drive `/YYYY-MM/`, delete its row in `Processing_Queue`, and re-run Module 01 | Existing Drive file is recovered; no duplicate file is created; `Processing ID` matches across Drive and `Processing_Queue` |
| **M1-02** | Per-attachment Time-Budget Guard | Temporarily set `TIME_BUDGET_MINUTES` to `0.01` on a multi-attachment email, run Module 01, then restore `4.5` and run again | First run stops cleanly mid-message without applying `INVOICE_INGESTED`; second run finishes remaining attachments and then applies `INVOICE_INGESTED` |
| **M1-03** | Small regular image vs. inline image | Send an email with `12c_signature_icon_small.png` (~1.7 KB) as a regular attachment plus an inline image pasted into the email body | `12c_signature_icon_small.png` is ingested; the inline body image is excluded |
| **M1-04** | `ERROR` recording & in-place retry | Force an `ERROR` row (e.g., temporarily set an invalid `DRIVE_ROOT_FOLDER_ID`), then restore the valid ID and re-run | The existing `ERROR` row is updated **in place** to `INGESTED` (no duplicate row); `Error Message` is cleared; `ERROR` rows are never used for `SHA-256` dedup |
| **M1-05** | Strict `DRIVE_ROOT_FOLDER_ID` validation | Leave `DRIVE_ROOT_FOLDER_ID` blank or enter an invalid ID and run Module 01 | Fails fast with a clear configuration/Drive error; never picks a folder by name |
| **M1-06** | New replies in old threads & date cutoff | Reply to an already-labeled `INVOICE_INGESTED` thread with a new invoice attachment; check `System_Logs` for the Gmail search query | The new reply's attachment is ingested normally; query includes `after:YYYY/MM/DD` from `LOOKBACK_DAYS` or `PROD_START_DATE` |
| **M1-07** | `Settings` validation & formula-injection protection | (a) Set `TIME_BUDGET_MINUTES = 9`; (b) Send an email with subject `=1+1` | (a) Fails fast with validation error; (b) `Subject` is stored literally as `'=1+1` (not evaluated to `2`); ID columns remain Plain Text (`@`) |
