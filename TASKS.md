# TASKS.md — Module Roadmap & Implementation Progress

## Version 1 (MVP) Status Overview

| Module | Name | Status | Scope |
| :--- | :--- | :--- | :--- |
| **Setup & Docs** | Documentation & Mock Data (12 scenarios) | ✅ Complete | `REQUIREMENTS.md`, `ARCHITECTURE.md`, `TASKS.md`, `TESTING.md`, `README.md`, 3 fictional English-speaking suppliers (USD) & 12 mock test files |
| **Module 01** | Email Ingestion & File Storage | ✅ Verified (Core Flows) | Gmail ingestion (`INVOICE_TEST`), PDF/JPG/PNG filtering (inline images excluded), Drive archiving by `DRIVE_ROOT_FOLDER_ID` (`/YYYY-MM/`), deterministic `Processing ID`, Layer-1 dedup (`SHA-256`), `ERROR` & in-place retry in `Processing_Queue`, `System_Logs`, `LockService`, per-attachment Time-Budget Guard, formula-injection protection |
| **Module 02** | OpenAI Extraction & Validation | ✅ Verified (Core Flows) | OpenAI Responses API (`OPENAI_API_KEY` in Script Properties) to extract the 6 core fields + `Tax ID`, required-field validation, routing blurry/incomplete/non-invoice files to `Exceptions` |
| **Module 03** | Supplier Lookup, Layer-2 Dedup & Versioning | ✅ Verified (Core Flows) | `Suppliers` resolution, `Supplier ID + Invoice Number` dedup, routing to `Invoices`, `Invoice_Versions`, `DUPLICATE_CONTENT`, or `Exceptions` |
| **Module 04** | Trigger, Retry & Production Readiness | ✅ Verified | Unified `runFullPipeline()` (01 → 02 → 03), 5-minute Time-driven Trigger menu controls (`Enable` / `Disable`), `LockService`, `MAX_RETRIES = 3`, & Time-Budget Guard |

---

## Module 01 Checklist (Current Scope)
- [x] `src/00_Config.gs`: Constants, `Processing_Queue` statuses, `Settings` loader & validator, deterministic `Processing ID`, formula-injection sanitizer.
- [x] `src/01_SheetSetup.gs`: Custom menu (`Invoice Automation`), 7-sheet initializer, Plain Text (`@`) column formatting, 3 fictional sample suppliers.
- [x] `src/02_Logger.gs`: Structured logging to `System_Logs` with formula-injection protection.
- [x] `src/03_DriveStorage.gs`: Exact `DRIVE_ROOT_FOLDER_ID` resolution, `/YYYY-MM/` folder creation, `<Processing_ID>_<filename>` archiving, deterministic crash recovery.
- [x] `src/04_QueueRepository.gs`: In-memory index, `upsertQueueRecord()` for in-place `ERROR` retries, strict Layer-1 `SHA-256` dedup excluding `ERROR` / `DUPLICATE_FILE` rows.
- [x] `src/05_EmailIngestion.gs`: `runEmailIngestion()` with `LockService`, Gmail search pagination & date cutoff, per-attachment Time-Budget Guard, `INVOICE_INGESTED` thread labeling.
- [x] English localization of all source files, mock data, and documentation.
- [x] **Manual Verification in Google Apps Script**: Core Module 01 flows (`TEST-001`, `TEST-002`, `TEST-003`, `TEST-004A`, `M1-01`) verified by user.

## Module 02 Checklist (Current Scope)
- [x] `src/00_Config.gs`: Added `OPENAI_MODEL` (`gpt-4o-mini`) and `getOpenAiApiKey()` reading `OPENAI_API_KEY` from `PropertiesService.getScriptProperties()`.
- [x] `src/01_SheetSetup.gs`: Added `Run Module 02 (OpenAI Extraction)` menu item and `Extracted JSON` column (`U`) in `Processing_Queue`.
- [x] `src/06_OpenAIExtraction.gs`: `runOpenAiExtraction()`, OpenAI Responses API integration (PDF `input_file` & image `input_image` with strict `json_schema`), required-field validation, `Exceptions` routing, `ERROR` retry support, `LockService` & Time-Budget Guard.
- [x] **Manual Verification in Google Apps Script**: User ran Module 02 on PDF, JPG, PNG, blurry, missing-amount, and non-invoice samples (`EXTRACTED` & `Exceptions` verified).

## Module 03 Checklist (Current Scope)
- [x] `src/00_Config.gs`: Added `DUPLICATE_CONTENT` status to `QUEUE_STATUS`.
- [x] `src/01_SheetSetup.gs`: Added `Run Module 03 (Supplier & Dedup)` menu item.
- [x] `src/07_InvoiceProcessing.gs`: `runInvoiceProcessing()`, active `Suppliers` lookup (Tax ID + Name/Aliases), Layer-2 dedup (`Supplier ID + Invoice Number`), `Invoices` / `Invoice_Versions` / `DUPLICATE_CONTENT` / `Exceptions` routing, `LockService` & Time-Budget Guard.
- [x] **Manual Verification in Google Apps Script**: User ran Module 03 on the 6 `EXTRACTED` rows and verified `Invoices` (4), `Invoice_Versions` (1), and `Exceptions` (`UNREGISTERED_SUPPLIER`).

## Module 04 Checklist (Current Scope)
- [x] `src/01_SheetSetup.gs`: Added `Run Full Pipeline (01 → 02 → 03)`, `Enable Auto-Run Trigger`, and `Disable Auto-Run Trigger` menu items.
- [x] `src/08_PipelineOrchestrator.gs`: Added `runFullPipeline()`, `installAutoTriggerManual()`, and `removeAutoTriggerManual()`.
- [x] **Bounded Retry Guardrail (`MAX_RETRIES = 3`)**: Added `MAX_RETRIES` setting & validation in `00_Config.gs`/`01_SheetSetup.gs` and automatic escalation to `Exceptions` (`MAX_RETRIES_EXCEEDED`) across Modules 01, 02, and 03; synced all docs (`README.md`, `REQUIREMENTS.md`, `ARCHITECTURE.md`, `TESTING.md`, `EXPECTED_RESULTS.md`) to OpenAI API.
- [x] **Manual Verification in Google Apps Script**: Pushed all 10 files via `clasp push` and verified `Run Full Pipeline (01 → 02 → 03)` cleanly (`PIPE-20261211-131418-D1F46A`).
