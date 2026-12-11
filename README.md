# AI Invoice Processing Automation (Google Apps Script — Version 1 MVP)

A serverless invoice automation pipeline built natively on **Google Workspace** (Gmail, Google Drive, Google Sheets, Google Apps Script) and the **OpenAI API** (`gpt-4o-mini`). It ingests `PDF`, scanned `PDF`, `JPG`, `JPEG`, and `PNG` invoices from Gmail, archives originals immutably to Google Drive, extracts structured fields via AI, and prevents duplicates with a two-layer deduplication engine.

---

## Project Structure

```text
Invoice automation portfolio/
├── README.md                 # Setup, configuration, operation, and troubleshooting
├── REQUIREMENTS.md           # Business requirements & V1 MVP scope
├── ARCHITECTURE.md           # System architecture & technical decision records
├── TASKS.md                  # Module roadmap & implementation progress
├── TESTING.md                # 12 test scenarios, regression tests, and manual test guide
├── mock_data/
│   ├── EXPECTED_RESULTS.md   # Expected results for all 12 mock scenarios
│   └── files/                # Fictional USD sample invoices (SAMPLE – FOR TESTING ONLY)
└── src/                      # Google Apps Script source files (Modules 01–04)
    ├── 00_Config.gs
    ├── 01_SheetSetup.gs
    ├── 02_Logger.gs
    ├── 03_DriveStorage.gs
    ├── 04_QueueRepository.gs
    ├── 05_EmailIngestion.gs
    ├── 06_OpenAIExtraction.gs
    ├── 07_InvoiceProcessing.gs
    └── 08_PipelineOrchestrator.gs
```

---

## Quick Start Guide

### 1. Create the Google Sheet & Apps Script Project
1. Create a new spreadsheet in [Google Sheets](https://sheets.google.com).
2. Open **Extensions → Apps Script**.
3. Delete or rename the default `Code.gs` file.
4. For each `.gs` file in `src/`, click **`+` → Script**, name it identically (without the `.gs` extension: `00_Config` through `08_PipelineOrchestrator`), and paste its contents.
5. In Apps Script **Project Settings → Script Properties**, add `OPENAI_API_KEY` with your OpenAI API key.
6. Click **Save** (`Ctrl+S` / `Cmd+S`).

### 2. Initialize Sheets & Sample Data
1. Return to the Google Sheet and reload (`F5`).
2. From the top menu, click **Invoice Automation → Setup Sheets & Sample Suppliers**.
3. Grant Gmail, Drive, and Sheets permissions when prompted (*Advanced → Go to project (unsafe) → Allow*).
4. Verify that 7 sheets are created: `Settings`, `Processing_Queue`, `Suppliers`, `Invoices`, `Invoice_Versions`, `Exceptions`, and `System_Logs`.
5. **Required**: Open Google Drive, create or open your root archive folder (e.g., `Invoices`), copy its Folder ID from the URL (the string after `folders/`), and paste it into `DRIVE_ROOT_FOLDER_ID` in the `Settings` sheet.

### 3. Configuration Reference (`Settings` Sheet)
| Key | Default Value | Description |
| :--- | :--- | :--- |
| `ENVIRONMENT` | `DEV` | `DEV` uses `DEV_GMAIL_LABEL`; `PROD` uses `PROD_GMAIL_LABEL` |
| `DEV_GMAIL_LABEL` | `INVOICE_TEST` | Gmail label scanned during development/testing |
| `PROD_GMAIL_LABEL` | `Invoices` | Gmail label scanned in production |
| `PROD_START_DATE` | *(empty)* | Optional `YYYY-MM-DD` cutoff in `PROD` (overrides `LOOKBACK_DAYS`) |
| `LOOKBACK_DAYS` | `30` | Maximum lookback window in days to avoid unbounded history scans |
| `GMAIL_PAGE_SIZE` | `50` | Threads per page for `GmailApp.search` (`1–100`) |
| `INGESTED_GMAIL_LABEL` | `INVOICE_INGESTED` | Label applied after all valid attachments in a thread are ingested |
| `DRIVE_ROOT_FOLDER_ID` | *(required)* | Exact Google Drive Folder ID for `/YYYY-MM/` archiving |
| `TIME_BUDGET_MINUTES` | `4.5` | Safe stop threshold (`0.5–5.5`) before the 6-minute Apps Script limit |
| `TRIGGER_INTERVAL_MINUTES` | `5` | Trigger interval in minutes (used in Module 04) |
| `MAX_RETRIES` | `3` | Maximum automatic retries (`1–10`) for `ERROR` rows before routing to `Exceptions` |
| `OPENAI_MODEL` | `gpt-4o-mini` | OpenAI model used in Module 02 (`gpt-4o-mini`, `gpt-4o`, etc.) |

---

## Operation & Troubleshooting

### Manual Execution
- Open the Google Sheet and select **Invoice Automation → Run Full Pipeline (01 → 02 → 03)**, or run individual modules (`Module 01`, `Module 02`, `Module 03`) and toggle **Enable / Disable Auto-Run Trigger**.

### Common Issues
1. **`Invoice Automation` menu does not appear**:
   - Wait 5–10 seconds after reloading the sheet, or run `onOpen` once from the Apps Script editor.
2. **Error: `Missing DRIVE_ROOT_FOLDER_ID` or `Invalid Settings configuration`**:
   - Open `Settings` and verify `DRIVE_ROOT_FOLDER_ID` is populated and numeric fields (`TIME_BUDGET_MINUTES`, `GMAIL_PAGE_SIZE`, `LOOKBACK_DAYS`) are within valid ranges.
3. **Warning: `Another run is currently in progress` (`LockService`)**:
   - Wait 1–2 minutes for the active execution to finish and try again.
4. **Attachment skipped**:
   - Only `.pdf`, `.jpg`, `.jpeg`, and `.png` attachments are accepted.
   - Inline images embedded inside the email body (`cid:`) are intentionally excluded.
5. **Inspecting execution details**:
   - Open `System_Logs` to view timestamps, `Run ID`s, log levels, and JSON context.
