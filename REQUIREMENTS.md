# REQUIREMENTS.md — AI Invoice Processing Automation (Version 1 MVP)

## 1. Project Overview
Build an automated invoice ingestion, archiving, extraction, and deduplication workflow from Gmail to Google Drive and Google Sheets using **Google Apps Script (GAS)** and the **OpenAI API**, following **KISS (Keep It Simple, Stupid)** and **MVP (Minimum Viable Product)** principles.

- **Platform**: Google Workspace (Gmail, Google Drive, Google Sheets, Google Apps Script) + OpenAI API (`gpt-4o-mini`).
- **Target Audience**: Small and medium-sized businesses (SMBs) / accounting teams seeking reliable invoice automation without external server hosting or infrastructure costs.

---

## 2. Version 1 (MVP) Scope

### 2.1. Six Core Business Fields (in the `Invoices` sheet)
1. `Supplier Name` — Vendor / supplier legal name.
2. `Invoice Number` — Vendor invoice number.
3. `Invoice Date` — Issue date (`YYYY-MM-DD`).
4. `Total Amount` — Total payable amount.
5. `Currency` — Currency code (`USD`, `EUR`, `VND`, etc.; `USD` used in demo).
6. `Invoice File Link` — Direct Google Drive URL to the archived original file.

*(Accompanied by internal identifiers and operational fields such as `Processing ID`, `Supplier ID`, `Tax ID` when present to assist supplier matching, `Drive File ID`, `Gmail Message ID`, `Created At`, and `Updated At`.)*

### 2.2. Mandatory V1 Mechanisms
1. **Multi-Attachment Email Ingestion**: Supports `PDF`, scanned `PDF`, `JPG`, `JPEG`, and `PNG`; excludes inline embedded images (e.g., email signatures/banners).
2. **Immediate Immutable Drive Archiving**: Saves original files immediately upon reading the email into `<Root Folder>/YYYY-MM/` without renaming, moving, overwriting, or deleting afterward.
3. **OpenAI API Data Extraction**: Extracts structured fields from native PDFs, scanned PDFs, and images via strict JSON Schema *(Module 02)*.
4. **Required Field Validation**: Flags missing mandatory fields or unreadable/blurry scans *(Module 02)*.
5. **Two-Layer Deduplication**:
   - **Layer 1 (File-level)**: `SHA-256` + `Gmail Message ID` + `Attachment Key` + `Processing_Queue`.
   - **Layer 2 (Business-level)**: `Supplier ID + Invoice Number` *(Module 03)*.
6. **Supplier Master Management**: `Suppliers` sheet — only pre-registered active suppliers are accepted; unknown suppliers are routed to `Exceptions` *(Module 03)*.
7. **Invoice Versioning**: When `Supplier ID + Invoice Number` matches an existing invoice but business content differs (e.g., updated amount), the original record is preserved and the new version is logged to `Invoice_Versions` for accountant review *(Module 03)*.
8. **Human-in-the-Loop via `Exceptions`**: Routes incomplete, unreadable, or unregistered-supplier invoices to the `Exceptions` sheet for manual resolution *(Modules 02–03)*.
9. **`Processing_Queue`**: Central state table tracking every attachment's lifecycle.
10. **Logging & Error Handling**: Writes structured logs to `System_Logs` and records `ERROR`, `Retry Count`, and `Error Message` in `Processing_Queue`.
11. **Recovery & Bounded Retry**: Recovers Drive files saved prior to queue-write failures using deterministic `Processing ID`s and retries `ERROR` rows in place up to `MAX_RETRIES` (default `3`), after which persistently failing rows escalate to `Exceptions` (`MAX_RETRIES_EXCEEDED`).
12. **Security & Credential Management**: Stores `OPENAI_API_KEY` in `PropertiesService.getScriptProperties()` (never hardcoded) and protects Google Sheets from formula injection and auto-type-conversion.
13. **Time-driven Trigger & `LockService`**: Prevents concurrent runs and enforces a 4.5-minute Time-Budget Guard ahead of the 6-minute Apps Script execution limit.

---

## 3. Out of Scope for V1 (Planned for Version 2)
The following features are intentionally deferred to Version 2 to keep V1 lean and maintainable:
- Tax / VAT calculation and verification.
- `Subtotal` extraction.
- Approval workflow for invoices exceeding $5,000 USD.
- `Due Date` and payment terms extraction.
- `Purchase Order Number` (PO) matching.
- Telegram Bot notifications (V1 uses `Exceptions` and `Invoice_Versions` sheets).
- Fuzzy matching on invoice numbers or supplier names.
