/**
 * 06_OpenAIExtraction.gs
 * Module 02: Reads INGESTED rows from Processing_Queue, loads archived files from Google Drive,
 * extracts structured invoice data via the OpenAI Responses API (PDF, scanned PDF, JPG, PNG),
 * validates required fields, and routes incomplete/unreadable/non-invoice files to Exceptions.
 */

var OPENAI_RESPONSES_URL = 'https://api.openai.com/v1/responses';

/**
 * Manual entry point triggered from the Google Sheets menu (displays summary dialog).
 */
function runOpenAiExtractionManual() {
  var ui = SpreadsheetApp.getUi();
  try {
    var result = runOpenAiExtraction();
    if (result.skippedDueToLock) {
      ui.alert('Another run is currently in progress. Please try again in 1-2 minutes.');
      return;
    }
    ui.alert(
      'Module 02 Complete!\n\n' +
      '- Run ID: ' + result.runId + '\n' +
      '- Queue Rows Checked (INGESTED): ' + result.checkedCount + '\n' +
      '- Extracted (Ready for Module 03): ' + result.extractedCount + '\n' +
      '- Routed to Exceptions: ' + result.exceptionCount + '\n' +
      '- Technical Errors (Recorded in Queue): ' + result.errorCount + '\n' +
      '- Stopped by Time-Budget Guard: ' + (result.stoppedByTimeBudget ? 'Yes' : 'No')
    );
  } catch (err) {
    ui.alert('Configuration or System Error:\n\n' + err.message);
  }
}

/**
 * Main entry point for Module 02 (supports both manual runs and Time-driven Triggers).
 * @return {Object} Execution statistics
 */
function runOpenAiExtraction() {
  var runId = generateRunId('M2');
  var startTimeMs = Date.now();
  var stats = {
    runId: runId,
    skippedDueToLock: false,
    checkedCount: 0,
    extractedCount: 0,
    exceptionCount: 0,
    errorCount: 0,
    stoppedByTimeBudget: false
  };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    logWarn(runId, 'Module02', 'Skipped run because LockService is held by another execution.', null);
    stats.skippedDueToLock = true;
    return stats;
  }

  try {
    var settings = getAppSettings();
    validateSettings(settings);
    var apiKey = getOpenAiApiKey();
    var model = settings.OPENAI_MODEL || DEFAULT_SETTINGS.OPENAI_MODEL;
    var timeBudgetMs = parseFloat(settings.TIME_BUDGET_MINUTES) * 60 * 1000;
    var maxRetries = parseInt(settings.MAX_RETRIES || DEFAULT_SETTINGS.MAX_RETRIES, 10);

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var queueSheet = ss.getSheetByName(SHEET_NAMES.PROCESSING_QUEUE);
    var exceptionsSheet = ss.getSheetByName(SHEET_NAMES.EXCEPTIONS);
    if (!queueSheet || !exceptionsSheet) {
      throw new Error('Required sheets not found. Please run Setup Sheets & Sample Suppliers first.');
    }

    ensureQueueExtractedJsonColumn(queueSheet);

    logInfo(runId, 'Module02', 'Starting OpenAI invoice extraction.', {
      model: model,
      timeBudgetMinutes: settings.TIME_BUDGET_MINUTES
    });

    var lastRow = queueSheet.getLastRow();
    if (lastRow <= 1) {
      logInfo(runId, 'Module02', 'Processing_Queue is empty. Nothing to extract.', null);
      return stats;
    }

    var data = queueSheet.getRange(2, 1, lastRow - 1, 21).getValues();
    for (var i = 0; i < data.length; i++) {
      if ((Date.now() - startTimeMs) >= timeBudgetMs) {
        stats.stoppedByTimeBudget = true;
        logWarn(runId, 'Module02', 'Time-Budget Guard reached during extraction loop.', stats);
        break;
      }

      var row = data[i];
      var rowNumber = i + 2;
      var processingId = String(row[0] || '');
      var messageId = String(row[1] || '');
      var originalFilename = String(row[7] || '');
      var mimeType = String(row[8] || '');
      var driveFileId = String(row[11] || '');
      var driveUrl = String(row[13] || '');
      var status = String(row[14] || '');
      var retryCount = parseInt(row[16] || '0', 10) || 0;
      var errorMessage = String(row[17] || '');

      var isIngested = status === QUEUE_STATUS.INGESTED;
      var isRetryableModule2Error = status === QUEUE_STATUS.ERROR &&
        driveFileId !== '' &&
        retryCount < maxRetries &&
        errorMessage.indexOf('[Module02]') === 0;

      if (!isIngested && !isRetryableModule2Error) {
        continue;
      }

      stats.checkedCount++;

      try {
        if (!driveFileId) {
          throw new Error('Missing Drive File ID for Processing ID ' + processingId);
        }

        var file = DriveApp.getFileById(driveFileId);
        var blob = file.getBlob();
        var effectiveMime = mimeType || blob.getContentType();

        var extracted = callOpenAiInvoiceExtraction(blob, originalFilename, effectiveMime, apiKey, model);
        var extractedJsonStr = JSON.stringify(extracted);
        var validation = validateExtractedInvoice(extracted);

        if (!validation.valid) {
          appendExceptionRecord(exceptionsSheet, {
            processingId: processingId,
            messageId: messageId,
            originalFilename: originalFilename,
            driveUrl: driveUrl,
            reasonCode: validation.reasonCode,
            reasonDetail: validation.reasonDetail,
            extractedJson: extractedJsonStr
          });

          updateQueueExtractionStatus(
            queueSheet,
            rowNumber,
            QUEUE_STATUS.EXCEPTION,
            retryCount,
            '',
            extractedJsonStr
          );
          stats.exceptionCount++;

          logWarn(runId, 'Module02', 'Invoice routed to Exceptions.', {
            processingId: processingId,
            reasonCode: validation.reasonCode,
            reasonDetail: validation.reasonDetail
          });
        } else {
          updateQueueExtractionStatus(
            queueSheet,
            rowNumber,
            QUEUE_STATUS.EXTRACTED,
            retryCount,
            '',
            extractedJsonStr
          );
          stats.extractedCount++;

          logInfo(runId, 'Module02', 'Invoice extracted successfully.', {
            processingId: processingId,
            supplierName: extracted.supplier_name,
            invoiceNumber: extracted.invoice_number,
            totalAmount: extracted.total_amount,
            currency: extracted.currency
          });
        }
      } catch (err) {
        stats.errorCount++;
        var nextRetry = retryCount + 1;
        var exceededRetries = nextRetry >= maxRetries;
        var taggedError = '[Module02] ' + err.message;

        if (exceededRetries) {
          appendExceptionRecord(exceptionsSheet, {
            processingId: processingId,
            messageId: messageId,
            originalFilename: originalFilename,
            driveUrl: driveUrl,
            reasonCode: 'MAX_RETRIES_EXCEEDED',
            reasonDetail: 'Module 02 failed ' + nextRetry + '/' + maxRetries + ' times: ' + err.message,
            extractedJson: ''
          });
          stats.exceptionCount++;
        }

        updateQueueExtractionStatus(
          queueSheet,
          rowNumber,
          exceededRetries ? QUEUE_STATUS.EXCEPTION : QUEUE_STATUS.ERROR,
          nextRetry,
          taggedError,
          ''
        );

        logError(runId, 'Module02', exceededRetries
          ? 'Extraction exceeded MAX_RETRIES; routed to Exceptions.'
          : 'Extraction failed for queue row.', {
          processingId: processingId,
          rowNumber: rowNumber,
          retryCount: nextRetry,
          maxRetries: maxRetries,
          error: err.message
        });
      }
    }

    logInfo(runId, 'Module02', 'Completed Module 02 run.', stats);
    return stats;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Ensures Processing_Queue has column U (21): 'Extracted JSON' formatted as Plain Text.
 * Allows seamless upgrade from Module 01 sheets without recreating the spreadsheet.
 * @param {GoogleAppsScript.Spreadsheet.Sheet} queueSheet
 */
function ensureQueueExtractedJsonColumn(queueSheet) {
  var currentHeader = String(queueSheet.getRange(1, 21).getValue() || '').trim();
  if (!currentHeader) {
    var headerCell = queueSheet.getRange(1, 21);
    headerCell.setValue('Extracted JSON');
    headerCell.setFontWeight('bold');
    headerCell.setBackground('#e8eef7');
    queueSheet.getRange('U2:U').setNumberFormat('@');
  }
}

/**
 * Updates Status (O), Retry Count (Q), Error Message (R), Updated At (T), and Extracted JSON (U).
 */
function updateQueueExtractionStatus(queueSheet, rowNumber, status, retryCount, errorMessage, extractedJson) {
  queueSheet.getRange(rowNumber, 15).setValue(String(status));
  queueSheet.getRange(rowNumber, 17).setValue(retryCount);
  queueSheet.getRange(rowNumber, 18).setNumberFormat('@').setValue(sanitizeSheetText(errorMessage || ''));
  queueSheet.getRange(rowNumber, 20).setValue(new Date());
  if (extractedJson !== undefined && extractedJson !== null && extractedJson !== '') {
    queueSheet.getRange(rowNumber, 21).setNumberFormat('@').setValue(String(extractedJson));
  }
}

/**
 * Appends a row to the Exceptions sheet (12 columns matching 01_SheetSetup.gs).
 */
function appendExceptionRecord(exceptionsSheet, item) {
  var now = new Date();
  var exceptionId = 'EXC-' + Utilities.getUuid().substring(0, 8).toUpperCase();
  var targetRow = exceptionsSheet.getLastRow() + 1;

  exceptionsSheet.getRange(targetRow, 1, 1, 4).setNumberFormat('@');
  exceptionsSheet.getRange(targetRow, 6, 1, 5).setNumberFormat('@');

  exceptionsSheet.getRange(targetRow, 1, 1, 12).setValues([[
    exceptionId,
    String(item.processingId || ''),
    String(item.messageId || ''),
    sanitizeSheetText(item.originalFilename),
    String(item.driveUrl || ''),
    String(item.reasonCode || ''),
    sanitizeSheetText(item.reasonDetail),
    String(item.extractedJson || ''),
    'OPEN',
    '',
    now,
    now
  ]]);
}

/**
 * Calls the OpenAI Responses API with Structured Outputs (json_schema) to extract invoice fields
 * from either PDF (input_file) or image attachments (input_image).
 * @return {Object} Parsed JSON object matching the schema
 */
function callOpenAiInvoiceExtraction(blob, filename, mimeType, apiKey, model) {
  var base64Data = Utilities.base64Encode(blob.getBytes());
  var normalizedMime = String(mimeType || '').toLowerCase();

  var filePart;
  if (normalizedMime === 'application/pdf' || /\.pdf$/i.test(filename || '')) {
    filePart = {
      type: 'input_file',
      filename: filename || 'invoice.pdf',
      file_data: 'data:application/pdf;base64,' + base64Data
    };
  } else {
    var imgMime = normalizedMime.indexOf('image/') === 0 ? normalizedMime : 'image/jpeg';
    filePart = {
      type: 'input_image',
      image_url: 'data:' + imgMime + ';base64,' + base64Data
    };
  }

  var promptText =
    'You are an accurate accounts-payable invoice extraction assistant. ' +
    'Inspect the attached document and extract the invoice fields according to the JSON schema.\n' +
    'Rules:\n' +
    '1. If the image/document is NOT an invoice or receipt (e.g., email signature icon, logo, random photo), set is_invoice = false.\n' +
    '2. If the document is too blurry, cropped, or illegible to reliably read core fields, set is_readable = false.\n' +
    '3. Normalize invoice_date to YYYY-MM-DD format when present; otherwise null.\n' +
    '4. total_amount must be a plain number (e.g., 1500.00) without currency symbols; otherwise null.\n' +
    '5. currency must be a 3-letter uppercase ISO code (e.g., USD, EUR, VND) if visible; otherwise null.\n' +
    '6. Never guess or fabricate missing fields; return null when a field is absent or unreadable.';

  var payload = {
    model: model,
    input: [
      {
        role: 'user',
        content: [
          { type: 'input_text', text: promptText },
          filePart
        ]
      }
    ],
    text: {
      format: {
        type: 'json_schema',
        name: 'invoice_extraction',
        strict: true,
        schema: {
          type: 'object',
          additionalProperties: false,
          properties: {
            is_invoice: { type: 'boolean' },
            is_readable: { type: 'boolean' },
            supplier_name: { type: ['string', 'null'] },
            tax_id: { type: ['string', 'null'] },
            invoice_number: { type: ['string', 'null'] },
            invoice_date: { type: ['string', 'null'] },
            total_amount: { type: ['number', 'null'] },
            currency: { type: ['string', 'null'] },
            notes: { type: ['string', 'null'] }
          },
          required: [
            'is_invoice',
            'is_readable',
            'supplier_name',
            'tax_id',
            'invoice_number',
            'invoice_date',
            'total_amount',
            'currency',
            'notes'
          ]
        }
      }
    }
  };

  var response = UrlFetchApp.fetch(OPENAI_RESPONSES_URL, {
    method: 'post',
    contentType: 'application/json',
    headers: {
      Authorization: 'Bearer ' + apiKey
    },
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });

  var statusCode = response.getResponseCode();
  var responseText = response.getContentText();
  if (statusCode < 200 || statusCode >= 300) {
    throw new Error('OpenAI API HTTP ' + statusCode + ': ' + responseText.substring(0, 300));
  }

  var parsedBody = JSON.parse(responseText);
  var outputText = extractOutputTextFromOpenAiResponse(parsedBody);
  if (!outputText) {
    throw new Error('OpenAI API returned empty output_text.');
  }

  return JSON.parse(outputText);
}

/**
 * Extracts text payload from OpenAI Responses API structure.
 * @param {Object} parsedBody
 * @return {string}
 */
function extractOutputTextFromOpenAiResponse(parsedBody) {
  if (parsedBody && typeof parsedBody.output_text === 'string' && parsedBody.output_text.trim()) {
    return parsedBody.output_text;
  }
  if (parsedBody && Array.isArray(parsedBody.output)) {
    for (var i = 0; i < parsedBody.output.length; i++) {
      var item = parsedBody.output[i];
      if (item && Array.isArray(item.content)) {
        for (var j = 0; j < item.content.length; j++) {
          var contentItem = item.content[j];
          if (contentItem && contentItem.type === 'output_text' && contentItem.text) {
            return contentItem.text;
          }
        }
      }
    }
  }
  return '';
}

/**
 * Validates extracted invoice fields against V1 MVP mandatory rules.
 * @param {Object} data
 * @return {{valid: boolean, reasonCode: string, reasonDetail: string}}
 */
function validateExtractedInvoice(data) {
  if (!data || typeof data !== 'object') {
    return { valid: false, reasonCode: 'INVALID_AI_RESPONSE', reasonDetail: 'AI response was not a valid JSON object.' };
  }

  if (data.is_invoice === false) {
    return {
      valid: false,
      reasonCode: 'NOT_AN_INVOICE',
      reasonDetail: data.notes || 'Document is not an invoice (e.g., signature icon or unrelated image).'
    };
  }

  if (data.is_readable === false) {
    return {
      valid: false,
      reasonCode: 'UNREADABLE_OR_BLURRY',
      reasonDetail: data.notes || 'Document is too blurry or illegible for reliable extraction.'
    };
  }

  var missing = [];
  if (!data.supplier_name || !String(data.supplier_name).trim()) {
    missing.push('Supplier Name');
  }
  if (!data.invoice_number || !String(data.invoice_number).trim()) {
    missing.push('Invoice Number');
  }
  if (!data.invoice_date || !/^\d{4}-\d{2}-\d{2}$/.test(String(data.invoice_date).trim())) {
    missing.push('Invoice Date (YYYY-MM-DD)');
  }
  if (data.total_amount === null || data.total_amount === undefined || isNaN(Number(data.total_amount)) || Number(data.total_amount) <= 0) {
    missing.push('Total Amount (> 0)');
  }
  if (!data.currency || !/^[A-Z]{3}$/.test(String(data.currency).trim().toUpperCase())) {
    missing.push('Currency (3-letter ISO)');
  }

  if (missing.length > 0) {
    return {
      valid: false,
      reasonCode: 'MISSING_REQUIRED_FIELDS',
      reasonDetail: 'Missing or invalid required fields: ' + missing.join(', ')
    };
  }

  return { valid: true, reasonCode: '', reasonDetail: '' };
}
