/**
 * 01_SheetSetup.gs
 * Creates the custom Google Sheets menu and initializes all 7 standard V1 MVP sheets.
 */

/**
 * Automatically runs when the spreadsheet is opened to add the custom menu.
 */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Invoice Automation')
    .addItem('Run Full Pipeline (01 → 02 → 03)', 'runFullPipelineManual')
    .addSeparator()
    .addItem('Run Module 01 (Email Ingestion)', 'runEmailIngestionManual')
    .addItem('Run Module 02 (OpenAI Extraction)', 'runOpenAiExtractionManual')
    .addItem('Run Module 03 (Supplier & Dedup)', 'runInvoiceProcessingManual')
    .addSeparator()
    .addItem('Enable Auto-Run Trigger', 'installAutoTriggerManual')
    .addItem('Disable Auto-Run Trigger', 'removeAutoTriggerManual')
    .addSeparator()
    .addItem('Setup Sheets & Sample Suppliers', 'setupWorkbook')
    .addToUi();
}

/**
 * Initializes all 7 sheets, headers, default Settings, and 3 fictional sample suppliers.
 * Idempotent: safe to run multiple times without overwriting existing data.
 */
function setupWorkbook() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();

  ensureSheetWithHeaders(ss, SHEET_NAMES.SETTINGS, [
    'Key', 'Value', 'Description'
  ]);
  seedDefaultSettings(ss);
  // Format Settings Value column as Plain Text to protect IDs and date strings
  ss.getSheetByName(SHEET_NAMES.SETTINGS).getRange('B2:B100').setNumberFormat('@');

  var queueSheet = ensureSheetWithHeaders(ss, SHEET_NAMES.PROCESSING_QUEUE, [
    'Processing ID', 'Message ID', 'Thread ID', 'Attachment Key',
    'Email Date', 'Sender', 'Subject', 'Original Filename',
    'MIME Type', 'File Size Bytes', 'SHA-256',
    'Drive File ID', 'Drive Path', 'Drive URL',
    'Status', 'Duplicate Of', 'Retry Count', 'Error Message',
    'Created At', 'Updated At', 'Extracted JSON'
  ]);
  // Protect identifier and text columns from Google Sheets auto-type-conversion
  queueSheet.getRange('A2:D').setNumberFormat('@');
  queueSheet.getRange('F2:I').setNumberFormat('@');
  queueSheet.getRange('K2:P').setNumberFormat('@');
  queueSheet.getRange('R2:R').setNumberFormat('@');
  queueSheet.getRange('U2:U').setNumberFormat('@');

  var suppliersSheet = ensureSheetWithHeaders(ss, SHEET_NAMES.SUPPLIERS, [
    'Supplier ID', 'Supplier Name', 'Tax ID', 'Aliases', 'Status'
  ]);
  suppliersSheet.getRange('A2:E').setNumberFormat('@');
  seedSampleSuppliers(ss);

  ensureSheetWithHeaders(ss, SHEET_NAMES.INVOICES, [
    'Invoice Key', 'Processing ID', 'Supplier ID',
    'Supplier Name', 'Tax ID', 'Invoice Number', 'Invoice Date',
    'Total Amount', 'Currency', 'Invoice File Link',
    'Drive File ID', 'Gmail Message ID', 'Created At', 'Updated At'
  ]);

  ensureSheetWithHeaders(ss, SHEET_NAMES.INVOICE_VERSIONS, [
    'Version ID', 'Invoice Key', 'Processing ID', 'Supplier ID',
    'Supplier Name', 'Invoice Number', 'Invoice Date',
    'Total Amount', 'Currency', 'Invoice File Link',
    'Drive File ID', 'Review Status', 'Notes', 'Created At'
  ]);

  ensureSheetWithHeaders(ss, SHEET_NAMES.EXCEPTIONS, [
    'Exception ID', 'Processing ID', 'Gmail Message ID',
    'Original Filename', 'Invoice File Link', 'Reason Code',
    'Reason Detail', 'Extracted JSON', 'Resolution Status',
    'Resolved By', 'Created At', 'Updated At'
  ]);

  var logSheet = ensureSheetWithHeaders(ss, SHEET_NAMES.SYSTEM_LOGS, [
    'Timestamp', 'Run ID', 'Module', 'Level', 'Message', 'Context'
  ]);
  logSheet.getRange('B2:F').setNumberFormat('@');

  SpreadsheetApp.getUi().alert(
    'Setup complete!\n\n' +
    'Next step: Open the Settings sheet and paste your Google Drive Folder ID into DRIVE_ROOT_FOLDER_ID before running Module 01.'
  );
}

/**
 * Creates a sheet if missing and formats its header row.
 */
function ensureSheetWithHeaders(ss, sheetName, headers) {
  var sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    var headerRange = sheet.getRange(1, 1, 1, headers.length);
    headerRange.setFontWeight('bold');
    headerRange.setBackground('#e8eef7');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

/**
 * Seeds default configuration rows into Settings if the sheet only has a header row.
 */
function seedDefaultSettings(ss) {
  var sheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  if (sheet.getLastRow() > 1) {
    return;
  }
  var rows = [
    ['ENVIRONMENT', 'DEV', 'DEV or PROD'],
    ['DEV_GMAIL_LABEL', 'INVOICE_TEST', 'Gmail label scanned in DEV mode'],
    ['PROD_GMAIL_LABEL', 'Invoices', 'Gmail label scanned in PROD mode'],
    ['PROD_START_DATE', '', 'Start date for PROD scanning (YYYY-MM-DD; overrides LOOKBACK_DAYS when set)'],
    ['LOOKBACK_DAYS', '30', 'Maximum days to look back to avoid unbounded history scans'],
    ['GMAIL_PAGE_SIZE', '50', 'Threads per page for GmailApp.search pagination (1-100)'],
    ['INGESTED_GMAIL_LABEL', 'INVOICE_INGESTED', 'Gmail label applied after all valid attachments are safely ingested'],
    ['DRIVE_ROOT_FOLDER_ID', '', 'REQUIRED: Google Drive Folder ID for the root invoice archive folder'],
    ['TIME_BUDGET_MINUTES', '4.5', 'Safe stop threshold (minutes) before the 6-minute Apps Script limit'],
    ['TRIGGER_INTERVAL_MINUTES', '5', 'Trigger interval (minutes) - used in Module 04'],
    ['MAX_RETRIES', '3', 'Maximum automatic retries for ERROR rows before routing to Exceptions (1-10)'],
    ['OPENAI_MODEL', 'gpt-4o-mini', 'OpenAI model used in Module 02 (e.g., gpt-4o-mini, gpt-4o)']
  ];
  sheet.getRange(2, 1, rows.length, 3).setValues(rows);
}

/**
 * Seeds 3 fictional English-speaking suppliers into Suppliers if empty.
 */
function seedSampleSuppliers(ss) {
  var sheet = ss.getSheetByName(SHEET_NAMES.SUPPLIERS);
  if (sheet.getLastRow() > 1) {
    return;
  }
  var rows = [
    ['SUP-001', 'Northstar Cloud Technologies Inc.', 'US-94-1100001', 'Northstar Cloud; Northstar Tech', 'ACTIVE'],
    ['SUP-002', 'BlueHarbor Freight & Logistics LLC', 'US-94-2200002', 'BlueHarbor Logistics; BlueHarbor Freight', 'ACTIVE'],
    ['SUP-003', 'Apex Office Solutions Ltd.', 'US-94-3300003', 'Apex Office; Apex Solutions', 'ACTIVE']
  ];
  sheet.getRange(2, 1, rows.length, 5).setValues(rows);
}
