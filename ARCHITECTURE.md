# ARCHITECTURE.md — System Architecture (Version 1 MVP)

## 1. High-Level Data Flow

```text
[Gmail (Label: INVOICE_TEST / Configurable)]
        │
        ▼ (Module 01: Email Ingestion + LockService + Pagination + Time-Budget Guard)
[Filter Valid Formats: PDF, JPG, JPEG, PNG] ──► (Exclude inline cid: images)
        │
        ▼ (Layer-1 Dedup: Message ID + Attachment Key + SHA-256)
[Archive Original Immediately in Drive: <Root_Folder_ID>/YYYY-MM/<Processing_ID>_<filename>]
        │
        ▼
[Record/Update State in Processing_Queue] ──► Apply Gmail Label: INVOICE_INGESTED
        │
        ▼ (Module 02: OpenAI API Extraction & Required Fields Check)
[Extract JSON: Supplier Name, Tax ID, Invoice Number, Date, Amount, Currency]
        │
        ├──► Missing fields / blurry image ──► [Sheet: Exceptions]
        │
        ▼ (Module 03: Supplier Lookup & Layer-2 Dedup: Supplier ID + Invoice Number)
        ├──► Unregistered supplier ──► [Sheet: Exceptions]
        ├──► Same key & identical content ──► [Log DUPLICATE_CONTENT]
        ├──► Same key & different content ──► [Sheet: Invoice_Versions]
        └──► Valid & unique ──► [Sheet: Invoices]
```

---

## 2. Core Architectural Decision Records (ADRs)

### ADR-01: Google Apps Script as the Execution Runtime
- **Rationale**: Runs natively inside Google Workspace with zero external server or hosting costs, making handoff simple for SMB clients.
- **Constraint**: Apps Script enforces a hard **6-minute** execution limit.
- **Mitigation**: `LockService.getScriptLock()` prevents concurrent runs (manual or triggered), while a **Time-Budget Guard (4.5 minutes)** checks elapsed time before each page, thread, message, and **attachment** so the script stops cleanly and resumes on the next run.

### ADR-02: Queue-Driven State Instead of Read/Unread Status
- **Rationale**: Users may open emails before automation runs, or a run may stop mid-thread.
- **Solution**:
  - Never alter email `read/unread` status.
  - `Processing_Queue` is the single source of truth keyed by `(Gmail Message ID, Attachment Key)`.
  - `INVOICE_INGESTED` is applied to a thread **only** when all in-scope attachments in that thread have been safely archived and recorded.
  - Every `GmailMessage` inside a thread is inspected (never skipping a thread solely because it has `INVOICE_INGESTED`), ensuring new replies in existing threads are always processed.
  - Gmail search uses pagination (`GMAIL_PAGE_SIZE`) and a date cutoff (`PROD_START_DATE` or `LOOKBACK_DAYS`) to avoid unbounded history scans.

### ADR-03: Immutable Drive Storage & Deterministic Recovery
- **Folder Selection**: Uses `DRIVE_ROOT_FOLDER_ID` (`DriveApp.getFolderById()`) from `Settings`—never selects folders by name.
- **Folder Structure**: `<Root_Folder>/YYYY-MM/` based on email receipt month.
- **Naming Convention**: `<Processing_ID>_<original_filename>` where `Processing_ID` is deterministically derived from `SHA-256(Message ID + "::" + Attachment Key)` (`PROC-<16-HEX>`).
- **Crash Recovery**: If a file is saved to Drive but the script fails before updating `Processing_Queue`, the next run computes the exact same `Processing_ID`, locates `<Processing_ID>_<safeFilename>` in the monthly folder, verifies its `SHA-256`, and reuses the existing `Drive File ID` without creating duplicates.
- **Immutability**: Original files are never renamed, moved, overwritten, or deleted.

### ADR-04: Two-Layer Deduplication & In-Place Error Retry
- **Layer 1 (File-level — Module 01)**:
  - Computes file `SHA-256` via `Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, bytes)`.
  - Ignores `ERROR` rows and rows without a valid `Drive File ID` as dedup sources.
  - If an attachment previously failed with `ERROR`, retrying updates the existing row in place (`upsertQueueRecord`) and increments `Retry Count` on subsequent failures rather than appending duplicate rows. Once `Retry Count` reaches `MAX_RETRIES` (default `3`), the row automatically escalates to `Exceptions` (`MAX_RETRIES_EXCEEDED`) to prevent infinite retry loops under unattended triggers.
  - Matching `SHA-256` against a valid canonical record logs `DUPLICATE_FILE` (referencing `Duplicate Of`) and skips Drive upload and AI extraction.
- **Layer 2 (Business-level — Module 03)**:
  - Business key: `Supplier ID + Invoice Number` (normalized). Amount and date are excluded from the key.
  - Identical content is logged without duplication; differing content is saved to `Invoice_Versions` for review without overwriting `Invoices`.

### ADR-05: Security & Spreadsheet Data Integrity
- `OPENAI_API_KEY` is stored in `PropertiesService.getScriptProperties()`, never in source code or `Settings`.
- `Settings` is validated at startup (`validateSettings()`) to fail fast on missing `DRIVE_ROOT_FOLDER_ID` or invalid parameters.
- Identifier and text columns are formatted as Plain Text (`@`), and untrusted email fields (`Sender`, `Subject`, `Original Filename`, `Error Message`, log context) are sanitized via `sanitizeSheetText()` to prevent Google Sheets formula injection.

---

## 3. Google Sheets Schema
1. `Settings`: Operational parameters (`ENVIRONMENT`, `DEV_GMAIL_LABEL`, `PROD_GMAIL_LABEL`, `PROD_START_DATE`, `LOOKBACK_DAYS`, `GMAIL_PAGE_SIZE`, `INGESTED_GMAIL_LABEL`, `DRIVE_ROOT_FOLDER_ID`, `TIME_BUDGET_MINUTES`, `TRIGGER_INTERVAL_MINUTES`, `MAX_RETRIES`, `OPENAI_MODEL`).
2. `Processing_Queue`: Attachment lifecycle state (`Processing ID`, `Message ID`, `Thread ID`, `Attachment Key`, `Email Date`, `Sender`, `Subject`, `Original Filename`, `MIME Type`, `File Size Bytes`, `SHA-256`, `Drive File ID`, `Drive Path`, `Drive URL`, `Status`, `Duplicate Of`, `Retry Count`, `Error Message`, `Created At`, `Updated At`).
3. `Suppliers`: Approved vendor master (`Supplier ID`, `Supplier Name`, `Tax ID`, `Aliases`, `Status`).
4. `Invoices`: Primary extracted invoice ledger (6 core business fields + internal IDs).
5. `Invoice_Versions`: Versioned records when content changes for an existing `Supplier ID + Invoice Number`.
6. `Exceptions`: Human-in-the-loop queue for incomplete, unreadable, or unregistered-supplier invoices.
7. `System_Logs`: Execution audit trail (`Timestamp`, `Run ID`, `Module`, `Level`, `Message`, `Context`).
