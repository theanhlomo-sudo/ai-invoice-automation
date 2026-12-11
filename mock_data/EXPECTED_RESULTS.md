# Mock Data & Expected Results (12 Scenarios)

All documents in `mock_data/files/` use completely fictional company data, **USD** as the default currency, and are marked **`SAMPLE – FOR TESTING ONLY`**.

## 3 Fictional Mock Suppliers (`Suppliers` Sheet)
1. `SUP-001` — **Northstar Cloud Technologies Inc.** (`Tax ID: US-94-1100001`, Aliases: `Northstar Cloud; Northstar Tech`)
2. `SUP-002` — **BlueHarbor Freight & Logistics LLC** (`Tax ID: US-94-2200002`, Aliases: `BlueHarbor Logistics; BlueHarbor Freight`)
3. `SUP-003` — **Apex Office Solutions Ltd.** (`Tax ID: US-94-3300003`, Aliases: `Apex Office; Apex Solutions`)

*(Unregistered supplier for Scenario 11: **Sunbeam Creative Studio Inc.**, `Tax ID: US-94-9900099` — intentionally omitted from `Suppliers`.)*

---

## Expected Results Table

| # | Scenario | Test File (`files/`) | Module 01 Expected Result (Email Ingestion) | Full V1 System Expected Result (Modules 01–03) |
| :-: | :--- | :--- | :--- | :--- |
| 1 | Standard PDF invoice | `01_northstar_inv_2026_001.pdf` | Saved to Drive `/YYYY-MM/`, `Processing_Queue = INGESTED`, Gmail labeled `INVOICE_INGESTED` | New row in `Invoices` (`SUP-001`, `NS-2026-001`, `1,500.00 USD`) |
| 2 | JPG image invoice | `02_blueharbor_inv_2026_010.jpg` | Saved to Drive, `Processing_Queue = INGESTED` | New row in `Invoices` (`SUP-002`, `BH-2026-010`, `850.00 USD`) |
| 3 | Scanned PDF invoice | `03_apex_inv_scan_2026_105.pdf` | Saved to Drive, `Processing_Queue = INGESTED` | OpenAI OCR extracts scanned PDF → new row in `Invoices` (`SUP-003`, `AX-2026-105`, `1,250.00 USD`) |
| 4 | Resend of already processed file | Re-attach `01_northstar_inv_2026_001.pdf` in a new email | Layer-1 `SHA-256` match → `Processing_Queue = DUPLICATE_FILE` (references #1), no duplicate Drive upload | AI extraction skipped; no duplicate row in `Invoices` |
| 5 | Identical file with a different filename | `05_northstar_inv_2026_001_renamed.pdf` | Byte-for-byte identical `SHA-256` to #1 → `DUPLICATE_FILE`, no duplicate Drive upload | AI extraction skipped; no duplicate row in `Invoices` |
| 6 | Same invoice re-scanned | `06_northstar_inv_2026_001_rescan.pdf` | Different `SHA-256` → saved to Drive, `Processing_Queue = INGESTED` | Layer-2 detects matching `SUP-001 + NS-2026-001` & identical content → logs `DUPLICATE_CONTENT`, no duplicate in `Invoices` |
| 7 | Same supplier & invoice number, changed amount | `07_northstar_inv_2026_001_amount_changed.pdf` | Different `SHA-256` → saved to Drive, `Processing_Queue = INGESTED` | Layer-2 detects key match with different amount (`1,850.00 USD`) → keeps original in `Invoices`, logs new version in `Invoice_Versions` |
| 8 | Two different suppliers using the same invoice number | `08_blueharbor_same_inv_no_NS_2026_001.pdf` | Saved to Drive, `Processing_Queue = INGESTED` | Business key `SUP-002 + NS-2026-001` is distinct from `SUP-001 + NS-2026-001` → new row in `Invoices` (`920.00 USD`) |
| 9 | Invoice missing Total Amount | `09_apex_missing_amount.pdf` | Saved to Drive, `Processing_Queue = INGESTED` | Missing required `Total Amount` → routed to `Exceptions` |
| 10 | Blurry / unreadable invoice | `10_blurry_unreadable.jpg` | Saved to Drive, `Processing_Queue = INGESTED` | Required fields unreadable → routed to `Exceptions` |
| 11 | Invoice from unregistered supplier | `11_unregistered_supplier_sunbeam.pdf` | Saved to Drive, `Processing_Queue = INGESTED` | `Sunbeam Creative Studio Inc.` not found in `Suppliers` → routed to `Exceptions` |
| 12 | Single email with multiple attachments | `12a_blueharbor_multi_1.pdf` + `12b_apex_multi_2.jpg` (+ optional `12c_signature_icon_small.png` or inline signature image) | Regular attachments (`12a`, `12b`, and `12c` if attached normally—no size-based filtering) are saved (`INGESTED`); inline `cid:` images embedded in email body are excluded; `INVOICE_INGESTED` applied | `12a` (`640.00 USD`) and `12b` (`480.00 USD`) written to `Invoices`; non-invoice regular image (if `12c` attached) routed to `Exceptions` |
