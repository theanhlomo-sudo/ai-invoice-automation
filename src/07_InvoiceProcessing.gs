/**
 * 07_InvoiceProcessing.gs
 * Module 03: Resolves EXTRACTED rows from Processing_Queue against the Suppliers master sheet,
 * performs Layer-2 business deduplication (Supplier ID + Invoice Number),
 * and routes records to Invoices, Invoice_Versions, DUPLICATE_CONTENT, or Exceptions.
 */

/**
 * Manual entry point triggered from the Google Sheets menu (displays summary dialog).
 */
function runInvoiceProcessingManual() {
  var ui = SpreadsheetApp.getUi();
  try {
    var result = runInvoiceProcessing();
    if (result.skippedDueToLock) {
      ui.alert('Another run is currently in progress. Please try again in 1-2 minutes.');
      return;
    }
    ui.alert(
      'Module 03 Complete!\n\n' +
      '- Run ID: ' + result.runId + '\n' +
      '- Queue Rows Checked (EXTRACTED): ' + result.checkedCount + '\n' +
      '- New Invoices Recorded: ' + result.invoiceCount + '\n' +
      '- New Invoice Versions Logged: ' + result.versionCount + '\n' +
      '- Layer-2 Content Duplicates: ' + result.duplicateContentCount + '\n' +
      '- Routed to Exceptions (Unregistered Supplier): ' + result.exceptionCount + '\n' +
      '- Technical Errors: ' + result.errorCount + '\n' +
      '- Stopped by Time-Budget Guard: ' + (result.stoppedByTimeBudget ? 'Yes' : 'No')
    );
  } catch (err) {
    ui.alert('Configuration or System Error:\n\n' + err.message);
  }
}

/**
 * Main entry point for Module 03 (supports both manual runs and Time-driven Triggers).
 * @return {Object} Execution statistics
 */
function runInvoiceProcessing() {
  var runId = generateRunId('M3');
  var startTimeMs = Date.now();
  var stats = {
    runId: runId,
    skippedDueToLock: false,
    checkedCount: 0,
    invoiceCount: 0,
    versionCount: 0,
    duplicateContentCount: 0,
    exceptionCount: 0,
    errorCount: 0,
    stoppedByTimeBudget: false
  };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    logWarn(runId, 'Module03', 'Skipped run because LockService is held by another execution.', null);
    stats.skippedDueToLock = true;
    return stats;
  }

  try {
    var settings = getAppSettings();
    validateSettings(settings);
    var timeBudgetMs = parseFloat(settings.TIME_BUDGET_MINUTES) * 60 * 1000;
    var maxRetries = parseInt(settings.MAX_RETRIES || DEFAULT_SETTINGS.MAX_RETRIES, 10);

    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var queueSheet = ss.getSheetByName(SHEET_NAMES.PROCESSING_QUEUE);
    var suppliersSheet = ss.getSheetByName(SHEET_NAMES.SUPPLIERS);
    var invoicesSheet = ss.getSheetByName(SHEET_NAMES.INVOICES);
    var versionsSheet = ss.getSheetByName(SHEET_NAMES.INVOICE_VERSIONS);
    var exceptionsSheet = ss.getSheetByName(SHEET_NAMES.EXCEPTIONS);

    if (!queueSheet || !suppliersSheet || !invoicesSheet || !versionsSheet || !exceptionsSheet) {
      throw new Error('Required sheets not found. Please run Setup Sheets & Sample Suppliers first.');
    }

    var supplierIndex = loadActiveSupplierIndex(suppliersSheet);
    var invoiceIndex = loadExistingInvoiceIndex(invoicesSheet);

    logInfo(runId, 'Module03', 'Starting Supplier Lookup & Layer-2 Deduplication.', {
      activeSuppliers: supplierIndex.list.length,
      existingInvoices: Object.keys(invoiceIndex).length
    });

    var lastRow = queueSheet.getLastRow();
    if (lastRow <= 1) {
      logInfo(runId, 'Module03', 'Processing_Queue is empty. Nothing to process.', null);
      return stats;
    }

    var data = queueSheet.getRange(2, 1, lastRow - 1, 21).getValues();
    for (var i = 0; i < data.length; i++) {
      if ((Date.now() - startTimeMs) >= timeBudgetMs) {
        stats.stoppedByTimeBudget = true;
        logWarn(runId, 'Module03', 'Time-Budget Guard reached during Module 03 loop.', stats);
        break;
      }

      var row = data[i];
      var rowNumber = i + 2;
      var processingId = String(row[0] || '');
      var messageId = String(row[1] || '');
      var originalFilename = String(row[7] || '');
      var driveFileId = String(row[11] || '');
      var driveUrl = String(row[13] || '');
      var status = String(row[14] || '');
      var retryCount = parseInt(row[16] || '0', 10) || 0;
      var errorMessage = String(row[17] || '');
      var extractedJsonStr = String(row[20] || '');

      var isExtracted = status === QUEUE_STATUS.EXTRACTED;
      var isRetryableModule3Error = status === QUEUE_STATUS.ERROR &&
        extractedJsonStr !== '' &&
        retryCount < maxRetries &&
        errorMessage.indexOf('[Module03]') === 0;

      if (!isExtracted && !isRetryableModule3Error) {
        continue;
      }

      stats.checkedCount++;

      try {
        if (!extractedJsonStr) {
          throw new Error('Missing Extracted JSON for Processing ID ' + processingId);
        }

        var extracted = JSON.parse(extractedJsonStr);
        var supplier = resolveActiveSupplier(supplierIndex, extracted);

        if (!supplier) {
          appendExceptionRecord(exceptionsSheet, {
            processingId: processingId,
            messageId: messageId,
            originalFilename: originalFilename,
            driveUrl: driveUrl,
            reasonCode: 'UNREGISTERED_SUPPLIER',
            reasonDetail: 'Supplier "' + (extracted.supplier_name || 'Unknown') +
              '" (Tax ID: "' + (extracted.tax_id || 'N/A') + '") is not an ACTIVE supplier in the Suppliers sheet.',
            extractedJson: extractedJsonStr
          });

          updateQueueModule3Status(queueSheet, rowNumber, QUEUE_STATUS.EXCEPTION, '', retryCount, '');
          stats.exceptionCount++;

          logWarn(runId, 'Module03', 'Unregistered supplier routed to Exceptions.', {
            processingId: processingId,
            supplierName: extracted.supplier_name,
            taxId: extracted.tax_id
          });
          continue;
        }

        var normalizedInvNo = normalizeInvoiceNumber(extracted.invoice_number);
        var invoiceKey = supplier.supplierId + '::' + normalizedInvNo;
        var existingInvoice = invoiceIndex[invoiceKey];

        if (!existingInvoice) {
          var newInvoiceRecord = {
            invoiceKey: invoiceKey,
            processingId: processingId,
            supplierId: supplier.supplierId,
            supplierName: supplier.supplierName,
            taxId: extracted.tax_id || supplier.taxId || '',
            invoiceNumber: String(extracted.invoice_number || '').trim(),
            invoiceDate: String(extracted.invoice_date || '').trim(),
            totalAmount: Number(extracted.total_amount),
            currency: String(extracted.currency || '').trim().toUpperCase(),
            driveUrl: driveUrl,
            driveFileId: driveFileId,
            messageId: messageId
          };

          appendInvoiceRecord(invoicesSheet, newInvoiceRecord);
          invoiceIndex[invoiceKey] = newInvoiceRecord;

          updateQueueModule3Status(queueSheet, rowNumber, QUEUE_STATUS.COMPLETED, '', retryCount, '');
          stats.invoiceCount++;

          logInfo(runId, 'Module03', 'Recorded new invoice in Invoices.', {
            invoiceKey: invoiceKey,
            processingId: processingId,
            totalAmount: newInvoiceRecord.totalAmount,
            currency: newInvoiceRecord.currency
          });
        } else {
          var diffNotes = compareInvoiceContent(existingInvoice, extracted);
          if (diffNotes.length === 0) {
            updateQueueModule3Status(
              queueSheet,
              rowNumber,
              QUEUE_STATUS.DUPLICATE_CONTENT,
              existingInvoice.processingId,
              retryCount,
              ''
            );
            stats.duplicateContentCount++;

            logInfo(runId, 'Module03', 'DUPLICATE_CONTENT detected (Layer-2). Skipped duplicate write.', {
              invoiceKey: invoiceKey,
              processingId: processingId,
              duplicateOf: existingInvoice.processingId
            });
          } else {
            appendInvoiceVersionRecord(versionsSheet, {
              invoiceKey: invoiceKey,
              processingId: processingId,
              supplierId: supplier.supplierId,
              supplierName: supplier.supplierName,
              invoiceNumber: String(extracted.invoice_number || '').trim(),
              invoiceDate: String(extracted.invoice_date || '').trim(),
              totalAmount: Number(extracted.total_amount),
              currency: String(extracted.currency || '').trim().toUpperCase(),
              driveUrl: driveUrl,
              driveFileId: driveFileId,
              notes: diffNotes.join('; ')
            });

            updateQueueModule3Status(queueSheet, rowNumber, QUEUE_STATUS.COMPLETED, '', retryCount, '');
            stats.versionCount++;

            logWarn(runId, 'Module03', 'Invoice content changed; logged new version in Invoice_Versions.', {
              invoiceKey: invoiceKey,
              processingId: processingId,
              changes: diffNotes
            });
          }
        }
      } catch (err) {
        stats.errorCount++;
        var nextRetry = retryCount + 1;
        var exceededRetries = nextRetry >= maxRetries;
        var taggedError = '[Module03] ' + err.message;

        if (exceededRetries) {
          appendExceptionRecord(exceptionsSheet, {
            processingId: processingId,
            messageId: messageId,
            originalFilename: originalFilename,
            driveUrl: driveUrl,
            reasonCode: 'MAX_RETRIES_EXCEEDED',
            reasonDetail: 'Module 03 failed ' + nextRetry + '/' + maxRetries + ' times: ' + err.message,
            extractedJson: extractedJsonStr
          });
          stats.exceptionCount++;
        }

        updateQueueModule3Status(
          queueSheet,
          rowNumber,
          exceededRetries ? QUEUE_STATUS.EXCEPTION : QUEUE_STATUS.ERROR,
          '',
          nextRetry,
          taggedError
        );

        logError(runId, 'Module03', exceededRetries
          ? 'Processing exceeded MAX_RETRIES; routed to Exceptions.'
          : 'Failed processing extracted row.', {
          processingId: processingId,
          rowNumber: rowNumber,
          retryCount: nextRetry,
          maxRetries: maxRetries,
          error: err.message
        });
      }
    }

    logInfo(runId, 'Module03', 'Completed Module 03 run.', stats);
    return stats;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Loads all ACTIVE suppliers into lookup maps by Tax ID and normalized Name/Aliases.
 */
function loadActiveSupplierIndex(suppliersSheet) {
  var index = {
    list: [],
    byTaxId: {},
    byName: {}
  };

  var lastRow = suppliersSheet.getLastRow();
  if (lastRow <= 1) {
    return index;
  }

  var data = suppliersSheet.getRange(2, 1, lastRow - 1, 5).getValues();
  for (var i = 0; i < data.length; i++) {
    var row = data[i];
    var status = String(row[4] || '').trim().toUpperCase();
    if (status !== 'ACTIVE') {
      continue;
    }

    var supplier = {
      supplierId: String(row[0] || '').trim(),
      supplierName: String(row[1] || '').trim(),
      taxId: String(row[2] || '').trim(),
      aliases: String(row[3] || '').trim()
    };
    if (!supplier.supplierId || !supplier.supplierName) {
      continue;
    }

    index.list.push(supplier);

    var normTax = normalizeTaxId(supplier.taxId);
    if (normTax) {
      index.byTaxId[normTax] = supplier;
    }

    var normName = normalizeSupplierName(supplier.supplierName);
    if (normName) {
      index.byName[normName] = supplier;
    }

    if (supplier.aliases) {
      var aliasParts = supplier.aliases.split(/[;,]/);
      for (var a = 0; a < aliasParts.length; a++) {
        var normAlias = normalizeSupplierName(aliasParts[a]);
        if (normAlias && !index.byName[normAlias]) {
          index.byName[normAlias] = supplier;
        }
      }
    }
  }

  return index;
}

/**
 * Resolves an extracted invoice against active suppliers (Tax ID first, then Name/Aliases).
 * @return {Object|null}
 */
function resolveActiveSupplier(supplierIndex, extracted) {
  var normTax = normalizeTaxId(extracted.tax_id);
  if (normTax && supplierIndex.byTaxId[normTax]) {
    return supplierIndex.byTaxId[normTax];
  }

  var normName = normalizeSupplierName(extracted.supplier_name);
  if (normName && supplierIndex.byName[normName]) {
    return supplierIndex.byName[normName];
  }

  return null;
}

/**
 * Loads existing Invoices into an in-memory map keyed by Invoice Key (<Supplier ID>::<Invoice No>).
 */
function loadExistingInvoiceIndex(invoicesSheet) {
  var index = {};
  var lastRow = invoicesSheet.getLastRow();
  if (lastRow <= 1) {
    return index;
  }

  var data = invoicesSheet.getRange(2, 1, lastRow - 1, 14).getValues();
  for (var i = 0; i < data.length; i++) {
    var row = data[i];
    var invoiceKey = String(row[0] || '').trim();
    if (!invoiceKey) {
      continue;
    }
    index[invoiceKey] = {
      invoiceKey: invoiceKey,
      processingId: String(row[1] || '').trim(),
      supplierId: String(row[2] || '').trim(),
      supplierName: String(row[3] || '').trim(),
      taxId: String(row[4] || '').trim(),
      invoiceNumber: String(row[5] || '').trim(),
      invoiceDate: formatDateCellValue(row[6]),
      totalAmount: Number(row[7]),
      currency: String(row[8] || '').trim().toUpperCase()
    };
  }
  return index;
}

/**
 * Compares business content (Total Amount, Currency, Invoice Date) between existing and incoming invoice.
 * @return {string[]} List of human-readable differences (empty if identical)
 */
function compareInvoiceContent(existing, extracted) {
  var diffs = [];

  var existingAmt = Number(existing.totalAmount);
  var newAmt = Number(extracted.total_amount);
  if (isNaN(existingAmt) || isNaN(newAmt) || Math.abs(existingAmt - newAmt) >= 0.01) {
    diffs.push('Total Amount changed: ' + existingAmt + ' -> ' + newAmt);
  }

  var existingCur = String(existing.currency || '').trim().toUpperCase();
  var newCur = String(extracted.currency || '').trim().toUpperCase();
  if (existingCur !== newCur) {
    diffs.push('Currency changed: ' + existingCur + ' -> ' + newCur);
  }

  var existingDate = formatDateCellValue(existing.invoiceDate);
  var newDate = String(extracted.invoice_date || '').trim();
  if (existingDate !== newDate) {
    diffs.push('Invoice Date changed: ' + existingDate + ' -> ' + newDate);
  }

  return diffs;
}

/**
 * Appends a canonical invoice row to the Invoices sheet (14 columns matching 01_SheetSetup.gs).
 */
function appendInvoiceRecord(invoicesSheet, item) {
  var now = new Date();
  var targetRow = invoicesSheet.getLastRow() + 1;

  invoicesSheet.getRange(targetRow, 1, 1, 7).setNumberFormat('@');
  invoicesSheet.getRange(targetRow, 9, 1, 4).setNumberFormat('@');

  invoicesSheet.getRange(targetRow, 1, 1, 14).setValues([[
    String(item.invoiceKey),
    String(item.processingId),
    String(item.supplierId),
    sanitizeSheetText(item.supplierName),
    sanitizeSheetText(item.taxId),
    sanitizeSheetText(item.invoiceNumber),
    String(item.invoiceDate),
    item.totalAmount,
    String(item.currency),
    String(item.driveUrl),
    String(item.driveFileId),
    String(item.messageId),
    now,
    now
  ]]);
}

/**
 * Appends a versioned invoice row to Invoice_Versions (14 columns matching 01_SheetSetup.gs).
 */
function appendInvoiceVersionRecord(versionsSheet, item) {
  var now = new Date();
  var versionId = 'VER-' + Utilities.getUuid().substring(0, 8).toUpperCase();
  var targetRow = versionsSheet.getLastRow() + 1;

  versionsSheet.getRange(targetRow, 1, 1, 7).setNumberFormat('@');
  versionsSheet.getRange(targetRow, 9, 1, 5).setNumberFormat('@');

  versionsSheet.getRange(targetRow, 1, 1, 14).setValues([[
    versionId,
    String(item.invoiceKey),
    String(item.processingId),
    String(item.supplierId),
    sanitizeSheetText(item.supplierName),
    sanitizeSheetText(item.invoiceNumber),
    String(item.invoiceDate),
    item.totalAmount,
    String(item.currency),
    String(item.driveUrl),
    String(item.driveFileId),
    'PENDING_REVIEW',
    sanitizeSheetText(item.notes),
    now
  ]]);
}

/**
 * Updates Status (O), Duplicate Of (P), Retry Count (Q), Error Message (R), and Updated At (T) in Processing_Queue.
 */
function updateQueueModule3Status(queueSheet, rowNumber, status, duplicateOf, retryCount, errorMessage) {
  queueSheet.getRange(rowNumber, 15).setNumberFormat('@').setValue(String(status));
  queueSheet.getRange(rowNumber, 16).setNumberFormat('@').setValue(String(duplicateOf || ''));
  queueSheet.getRange(rowNumber, 17).setValue(retryCount);
  queueSheet.getRange(rowNumber, 18).setNumberFormat('@').setValue(sanitizeSheetText(errorMessage || ''));
  queueSheet.getRange(rowNumber, 20).setValue(new Date());
}

function normalizeTaxId(taxId) {
  if (!taxId) {
    return '';
  }
  return String(taxId).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function normalizeSupplierName(name) {
  if (!name) {
    return '';
  }
  return String(name).toLowerCase().replace(/\s+/g, ' ').trim();
}

function normalizeInvoiceNumber(invNo) {
  if (!invNo) {
    return '';
  }
  return String(invNo).toUpperCase().replace(/\s+/g, '').trim();
}

function formatDateCellValue(val) {
  if (!val) {
    return '';
  }
  if (val instanceof Date) {
    return Utilities.formatDate(val, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  }
  return String(val).trim();
}
