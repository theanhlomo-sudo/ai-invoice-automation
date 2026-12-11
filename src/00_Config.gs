/**
 * 00_Config.gs
 * System constants, sheet names, processing statuses, Settings loader/validator,
 * and helper utilities for deterministic IDs and Google Sheets formula-injection protection.
 */

var SHEET_NAMES = {
  SETTINGS: 'Settings',
  PROCESSING_QUEUE: 'Processing_Queue',
  SUPPLIERS: 'Suppliers',
  INVOICES: 'Invoices',
  INVOICE_VERSIONS: 'Invoice_Versions',
  EXCEPTIONS: 'Exceptions',
  SYSTEM_LOGS: 'System_Logs'
};

var QUEUE_STATUS = {
  INGESTED: 'INGESTED',             // Saved to Drive & recorded in Queue; awaiting Module 02 extraction
  DUPLICATE_FILE: 'DUPLICATE_FILE', // Layer-1 SHA-256 duplicate; skip AI extraction
  EXTRACTED: 'EXTRACTED',           // (Module 02) Data extracted via OpenAI API
  DUPLICATE_CONTENT: 'DUPLICATE_CONTENT', // (Module 03) Layer-2 business-key & content duplicate
  COMPLETED: 'COMPLETED',           // (Module 03) Written to Invoices or Invoice_Versions
  EXCEPTION: 'EXCEPTION',           // (Module 02/03) Routed for human-in-the-loop review
  ERROR: 'ERROR'                    // Technical error; eligible for retry on subsequent runs
};

var ALLOWED_MIME_TYPES = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png'
};

var ALLOWED_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png'];

var DEFAULT_SETTINGS = {
  ENVIRONMENT: 'DEV',
  DEV_GMAIL_LABEL: 'INVOICE_TEST',
  PROD_GMAIL_LABEL: 'Invoices',
  PROD_START_DATE: '',                  // YYYY-MM-DD (optional for PROD)
  LOOKBACK_DAYS: '30',                  // Limits lookback window to avoid unbounded history scans
  GMAIL_PAGE_SIZE: '50',                // Number of threads per page for GmailApp.search (1-100)
  INGESTED_GMAIL_LABEL: 'INVOICE_INGESTED',
  DRIVE_ROOT_FOLDER_ID: '',             // REQUIRED: Google Drive Folder ID of the root archive folder
  TIME_BUDGET_MINUTES: '4.5',           // Safe stop threshold before Apps Script 6-minute execution limit
  TRIGGER_INTERVAL_MINUTES: '5',
  MAX_RETRIES: '3',                     // Maximum automatic retries for ERROR rows before routing to Exceptions
  OPENAI_MODEL: 'gpt-4o-mini'           // OpenAI model for invoice extraction (e.g., gpt-4o-mini, gpt-4o)
};

/**
 * Reads configuration key-value pairs from the Settings sheet, falling back to DEFAULT_SETTINGS.
 * @return {Object} Configuration map (key -> value)
 */
function getAppSettings() {
  var config = {};
  for (var k in DEFAULT_SETTINGS) {
    config[k] = DEFAULT_SETTINGS[k];
  }

  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAMES.SETTINGS);
  if (!sheet) {
    return config;
  }

  var data = sheet.getDataRange().getValues();
  for (var i = 1; i < data.length; i++) {
    var key = String(data[i][0] || '').trim();
    var value = data[i][1];
    if (key) {
      config[key] = value !== '' && value !== null && value !== undefined ? String(value).trim() : '';
    }
  }
  return config;
}

/**
 * Validates all Settings values before starting the workflow (fail fast).
 * Throws a descriptive error if DRIVE_ROOT_FOLDER_ID is missing or any value is invalid.
 * @param {Object} settings
 */
function validateSettings(settings) {
  var errors = [];

  var env = String(settings.ENVIRONMENT || '').toUpperCase();
  if (env !== 'DEV' && env !== 'PROD') {
    errors.push('ENVIRONMENT must be DEV or PROD (current: "' + settings.ENVIRONMENT + '").');
  }

  if (!settings.DRIVE_ROOT_FOLDER_ID) {
    errors.push('DRIVE_ROOT_FOLDER_ID is empty. Please paste the target Google Drive Folder ID into the Settings sheet.');
  }

  var targetLabel = getTargetGmailLabel(settings);
  if (!targetLabel) {
    errors.push('Target Gmail label cannot be empty.');
  }

  if (!settings.INGESTED_GMAIL_LABEL) {
    errors.push('INGESTED_GMAIL_LABEL cannot be empty.');
  }

  var timeBudget = parseFloat(settings.TIME_BUDGET_MINUTES);
  if (isNaN(timeBudget) || timeBudget < 0.5 || timeBudget > 5.5) {
    errors.push('TIME_BUDGET_MINUTES must be a number between 0.5 and 5.5 (current: "' + settings.TIME_BUDGET_MINUTES + '").');
  }

  var pageSize = parseInt(settings.GMAIL_PAGE_SIZE, 10);
  if (isNaN(pageSize) || pageSize < 1 || pageSize > 100) {
    errors.push('GMAIL_PAGE_SIZE must be an integer between 1 and 100 (current: "' + settings.GMAIL_PAGE_SIZE + '").');
  }

  var lookbackDays = parseInt(settings.LOOKBACK_DAYS, 10);
  if (isNaN(lookbackDays) || lookbackDays < 1 || lookbackDays > 3650) {
    errors.push('LOOKBACK_DAYS must be an integer between 1 and 3650 (current: "' + settings.LOOKBACK_DAYS + '").');
  }

  var maxRetries = parseInt(settings.MAX_RETRIES || DEFAULT_SETTINGS.MAX_RETRIES, 10);
  if (isNaN(maxRetries) || maxRetries < 1 || maxRetries > 10) {
    errors.push('MAX_RETRIES must be an integer between 1 and 10 (current: "' + settings.MAX_RETRIES + '").');
  }

  if (settings.PROD_START_DATE && !/^\d{4}-\d{2}-\d{2}$/.test(settings.PROD_START_DATE)) {
    errors.push('PROD_START_DATE must use YYYY-MM-DD format (current: "' + settings.PROD_START_DATE + '").');
  }

  if (errors.length > 0) {
    throw new Error('Invalid Settings configuration:\n- ' + errors.join('\n- '));
  }
}

/**
 * Resolves the target Gmail label based on ENVIRONMENT (DEV or PROD).
 * @param {Object} settings
 * @return {string}
 */
function getTargetGmailLabel(settings) {
  var env = (settings.ENVIRONMENT || 'DEV').toUpperCase();
  if (env === 'PROD') {
    return settings.PROD_GMAIL_LABEL || 'Invoices';
  }
  return settings.DEV_GMAIL_LABEL || 'INVOICE_TEST';
}

/**
 * Computes a lowercase hex SHA-256 digest from a UTF-8 string or byte array.
 * @param {Byte[]|string} input
 * @return {string}
 */
function computeSha256Hex(input) {
  var digest = typeof input === 'string'
    ? Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, input, Utilities.Charset.UTF_8)
    : Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, input);

  var hex = [];
  for (var i = 0; i < digest.length; i++) {
    var val = (digest[i] + 256) % 256;
    var part = val.toString(16);
    if (part.length === 1) {
      part = '0' + part;
    }
    hex.push(part);
  }
  return hex.join('');
}

/**
 * Generates a deterministic Processing ID derived from Message ID and Attachment Key.
 * Ensures Drive filenames and Processing_Queue records remain consistent during crash recovery.
 * @param {string} messageId
 * @param {string} attachmentKey
 * @return {string}
 */
function generateDeterministicProcessingId(messageId, attachmentKey) {
  var hash = computeSha256Hex(String(messageId) + '::' + String(attachmentKey));
  return 'PROC-' + hash.substring(0, 16).toUpperCase();
}

/**
 * Generates a unique Run ID for each script execution.
 * @param {string} prefix
 * @return {string}
 */
function generateRunId(prefix) {
  var now = new Date();
  var datePart = Utilities.formatDate(now, Session.getScriptTimeZone(), 'yyyyMMdd-HHmmss');
  var randomPart = Utilities.getUuid().substring(0, 6).toUpperCase();
  return prefix + '-' + datePart + '-' + randomPart;
}

/**
 * Neutralizes leading formula characters (=, +, -, @, tab, CR) so untrusted email metadata
 * cannot be interpreted as a Google Sheets formula.
 * @param {*} value
 * @return {string}
 */
function sanitizeSheetText(value) {
  if (value === null || value === undefined) {
    return '';
  }
  var str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    return "'" + str;
  }
  return str;
}

/**
 * Retrieves OPENAI_API_KEY from Apps Script Script Properties (never hardcoded).
 * @return {string}
 */
function getOpenAiApiKey() {
  var key = PropertiesService.getScriptProperties().getProperty('OPENAI_API_KEY');
  if (!key || !String(key).trim()) {
    throw new Error(
      'Missing OPENAI_API_KEY in Apps Script Script Properties. ' +
      'Go to Project Settings -> Script Properties and add OPENAI_API_KEY.'
    );
  }
  return String(key).trim();
}
