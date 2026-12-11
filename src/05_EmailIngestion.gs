/**
 * 05_EmailIngestion.gs
 * Module 01: Ingests emails from Gmail (with pagination & date-range cutoff),
 * filters valid invoice attachments (excluding inline images), archives originals to Google Drive
 * by Folder ID, performs Layer-1 deduplication, records/retries in Processing_Queue,
 * and enforces LockService + per-attachment Time-Budget Guard.
 */

/**
 * Manual entry point triggered from the Google Sheets menu (displays summary dialog).
 */
function runEmailIngestionManual() {
  var ui = SpreadsheetApp.getUi();
  try {
    var result = runEmailIngestion();
    if (result.skippedDueToLock) {
      ui.alert('Another run is currently in progress. Please try again in 1-2 minutes.');
      return;
    }
    ui.alert(
      'Module 01 Complete!\n\n' +
      '- Run ID: ' + result.runId + '\n' +
      '- Messages Checked: ' + result.messagesChecked + '\n' +
      '- New Files Saved (Drive & Queue): ' + result.ingestedCount + '\n' +
      '- Layer-1 Duplicates (SHA-256): ' + result.duplicateCount + '\n' +
      '- Errors (Recorded in Queue): ' + result.errorCount + '\n' +
      '- Stopped by Time-Budget Guard: ' + (result.stoppedByTimeBudget ? 'Yes' : 'No')
    );
  } catch (err) {
    ui.alert('Configuration or System Error:\n\n' + err.message);
  }
}

/**
 * Main entry point for Module 01 (supports both manual runs and Time-driven Triggers).
 * @return {Object} Execution statistics
 */
function runEmailIngestion() {
  var runId = generateRunId('RUN');
  var startTimeMs = Date.now();
  var stats = {
    runId: runId,
    skippedDueToLock: false,
    messagesChecked: 0,
    ingestedCount: 0,
    duplicateCount: 0,
    errorCount: 0,
    stoppedByTimeBudget: false
  };

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    logWarn(runId, 'Module01', 'Skipped run because LockService is held by another execution.', null);
    stats.skippedDueToLock = true;
    return stats;
  }

  try {
    var settings = getAppSettings();
    validateSettings(settings);

    // Fail fast if the configured root Drive folder is inaccessible
    getRootInvoiceFolder(settings.DRIVE_ROOT_FOLDER_ID);

    var timeBudgetMs = parseFloat(settings.TIME_BUDGET_MINUTES) * 60 * 1000;
    var pageSize = parseInt(settings.GMAIL_PAGE_SIZE, 10);
    var targetLabelName = getTargetGmailLabel(settings);
    var ingestedLabelName = settings.INGESTED_GMAIL_LABEL;
    var cutoffDate = resolveCutoffDate(settings);
    var searchQuery = buildGmailSearchQuery(targetLabelName, cutoffDate);

    logInfo(runId, 'Module01', 'Starting Gmail ingestion scan.', {
      environment: settings.ENVIRONMENT,
      targetLabel: targetLabelName,
      query: searchQuery,
      pageSize: pageSize,
      timeBudgetMinutes: settings.TIME_BUDGET_MINUTES
    });

    var queueIndex = loadQueueIndex();
    var ingestedLabel = getOrCreateGmailLabel(ingestedLabelName);
    var startOffset = 0;

    while (true) {
      if (isTimeBudgetExceeded(startTimeMs, timeBudgetMs)) {
        stats.stoppedByTimeBudget = true;
        logWarn(runId, 'Module01', 'Time-Budget Guard reached before fetching next Gmail page.', stats);
        break;
      }

      var threads = GmailApp.search(searchQuery, startOffset, pageSize);
      if (!threads || threads.length === 0) {
        if (startOffset === 0) {
          logInfo(runId, 'Module01', 'No matching emails found. Exiting immediately.', { query: searchQuery });
        }
        break;
      }

      for (var t = 0; t < threads.length; t++) {
        if (isTimeBudgetExceeded(startTimeMs, timeBudgetMs)) {
          stats.stoppedByTimeBudget = true;
          logWarn(runId, 'Module01', 'Time-Budget Guard reached before processing thread.', stats);
          break;
        }

        var thread = threads[t];
        var messages = thread.getMessages();
        var allMessagesInThreadSucceeded = true;

        for (var m = 0; m < messages.length; m++) {
          if (isTimeBudgetExceeded(startTimeMs, timeBudgetMs)) {
            stats.stoppedByTimeBudget = true;
            allMessagesInThreadSucceeded = false;
            logWarn(runId, 'Module01', 'Time-Budget Guard reached before processing message.', stats);
            break;
          }

          var message = messages[m];
          if (!isMessageWithinScope(message.getDate(), cutoffDate)) {
            continue;
          }

          stats.messagesChecked++;

          var msgResult = processSingleMessage(
            runId, message, thread.getId(), settings, queueIndex, startTimeMs, timeBudgetMs
          );
          stats.ingestedCount += msgResult.ingestedCount;
          stats.duplicateCount += msgResult.duplicateCount;
          stats.errorCount += msgResult.errorCount;

          if (msgResult.stoppedByTimeBudget) {
            stats.stoppedByTimeBudget = true;
            allMessagesInThreadSucceeded = false;
            break;
          }
          if (!msgResult.allSucceeded) {
            allMessagesInThreadSucceeded = false;
          }
        }

        // Apply INVOICE_INGESTED only when all in-scope attachments in the thread are safely ingested.
        // Never alters email read/unread status.
        if (allMessagesInThreadSucceeded && !stats.stoppedByTimeBudget) {
          thread.addLabel(ingestedLabel);
        }

        if (stats.stoppedByTimeBudget) {
          break;
        }
      }

      if (stats.stoppedByTimeBudget || threads.length < pageSize) {
        break;
      }
      startOffset += pageSize;
    }

    logInfo(runId, 'Module01', 'Completed Module 01 run.', stats);
    return stats;

  } catch (err) {
    stats.errorCount++;
    logError(runId, 'Module01', 'Critical error in Module 01: ' + err.message, { stack: err.stack });
    throw err;
  } finally {
    lock.releaseLock();
  }
}

/**
 * Processes all valid attachments in a single GmailMessage.
 * Enforces Time-Budget Guard before EACH attachment.
 */
function processSingleMessage(runId, message, threadId, settings, queueIndex, startTimeMs, timeBudgetMs) {
  var result = {
    ingestedCount: 0,
    duplicateCount: 0,
    errorCount: 0,
    allSucceeded: true,
    stoppedByTimeBudget: false
  };

  var messageId = message.getId();
  // Retrieve real attachments only; exclude inline cid: images (e.g., email signatures/banners)
  var attachments = message.getAttachments({
    includeInlineImages: false,
    includeAttachments: true
  });

  if (!attachments || attachments.length === 0) {
    return result;
  }

  var emailDate = message.getDate();
  var sender = message.getFrom();
  var subject = message.getSubject();

  for (var a = 0; a < attachments.length; a++) {
    // Check Time-Budget Guard before processing each attachment
    if (isTimeBudgetExceeded(startTimeMs, timeBudgetMs)) {
      result.stoppedByTimeBudget = true;
      result.allSucceeded = false;
      logWarn(runId, 'Module01', 'Time-Budget Guard reached before processing attachment.', {
        messageId: messageId,
        attachmentIndex: a
      });
      break;
    }

    var attachment = attachments[a];
    var filename = attachment.getName() || ('attachment_' + a);

    if (!isValidInvoiceAttachment(attachment, filename)) {
      logInfo(runId, 'Module01', 'Skipped unsupported attachment format (only PDF/JPG/JPEG/PNG accepted).', {
        messageId: messageId,
        filename: filename,
        mimeType: attachment.getContentType()
      });
      continue;
    }

    var attachmentKey = 'ATT-' + a + '-' + sanitizeFilename(filename);
    var existingRecord = getAttachmentQueueRecord(queueIndex, messageId, attachmentKey);

    var maxRetries = parseInt(settings.MAX_RETRIES || DEFAULT_SETTINGS.MAX_RETRIES, 10);

    // Skip if already processed successfully (status is not ERROR) or retry budget is exhausted
    if (existingRecord && (existingRecord.status !== QUEUE_STATUS.ERROR || existingRecord.retryCount >= maxRetries)) {
      continue;
    }

    var processingId = existingRecord && existingRecord.processingId
      ? existingRecord.processingId
      : generateDeterministicProcessingId(messageId, attachmentKey);

    var sha256 = '';
    var fileSizeBytes = 0;

    try {
      var bytes = attachment.getBytes();
      fileSizeBytes = bytes.length;
      sha256 = computeSha256Hex(bytes);

      // Layer-1 deduplication: check against valid canonical records with a Drive File ID
      var existingBySha = findExistingBySha256(queueIndex, sha256);
      if (existingBySha) {
        upsertQueueRecord(queueIndex, {
          processingId: processingId,
          messageId: messageId,
          threadId: threadId,
          attachmentKey: attachmentKey,
          emailDate: emailDate,
          sender: sender,
          subject: subject,
          originalFilename: filename,
          mimeType: attachment.getContentType(),
          fileSizeBytes: fileSizeBytes,
          sha256: sha256,
          driveFileId: existingBySha.driveFileId,
          drivePath: existingBySha.drivePath,
          driveUrl: existingBySha.driveUrl,
          status: QUEUE_STATUS.DUPLICATE_FILE,
          duplicateOf: existingBySha.processingId,
          retryCount: existingRecord ? existingRecord.retryCount : 0,
          errorMessage: ''
        }, existingRecord);

        result.duplicateCount++;
        logInfo(runId, 'Module01', 'Detected Layer-1 duplicate file (SHA-256). Skipped Drive upload.', {
          processingId: processingId,
          duplicateOf: existingBySha.processingId,
          filename: filename
        });
        continue;
      }

      // Immediately archive original file to Google Drive or recover existing file via deterministic Processing ID
      var driveResult = saveInvoiceFileToDrive(
        attachment,
        processingId,
        filename,
        settings.DRIVE_ROOT_FOLDER_ID,
        emailDate,
        sha256
      );

      upsertQueueRecord(queueIndex, {
        processingId: processingId,
        messageId: messageId,
        threadId: threadId,
        attachmentKey: attachmentKey,
        emailDate: emailDate,
        sender: sender,
        subject: subject,
        originalFilename: filename,
        mimeType: attachment.getContentType(),
        fileSizeBytes: fileSizeBytes,
        sha256: sha256,
        driveFileId: driveResult.fileId,
        drivePath: driveResult.drivePath,
        driveUrl: driveResult.fileUrl,
        status: QUEUE_STATUS.INGESTED,
        duplicateOf: '',
        retryCount: existingRecord ? existingRecord.retryCount : 0,
        errorMessage: ''
      }, existingRecord);

      result.ingestedCount++;
      logInfo(runId, 'Module01', driveResult.recovered ? 'Recovered Drive file and recorded in Queue.' : 'Saved original file to Drive and recorded in Queue.', {
        processingId: processingId,
        driveFileId: driveResult.fileId,
        drivePath: driveResult.drivePath,
        retriedFromError: !!existingRecord
      });

    } catch (err) {
      result.errorCount++;
      result.allSucceeded = false;

      var nextRetryCount = (existingRecord ? existingRecord.retryCount : 0) + 1;
      var exceededRetries = nextRetryCount >= maxRetries;
      var nextStatus = exceededRetries ? QUEUE_STATUS.EXCEPTION : QUEUE_STATUS.ERROR;
      var taggedErr = '[Module01] ' + err.message;
      try {
        upsertQueueRecord(queueIndex, {
          processingId: processingId,
          messageId: messageId,
          threadId: threadId,
          attachmentKey: attachmentKey,
          emailDate: emailDate,
          sender: sender,
          subject: subject,
          originalFilename: filename,
          mimeType: attachment.getContentType(),
          fileSizeBytes: fileSizeBytes,
          sha256: sha256,
          driveFileId: existingRecord ? existingRecord.driveFileId : '',
          drivePath: existingRecord ? existingRecord.drivePath : '',
          driveUrl: existingRecord ? existingRecord.driveUrl : '',
          status: nextStatus,
          duplicateOf: '',
          retryCount: nextRetryCount,
          errorMessage: taggedErr
        }, existingRecord);

        if (exceededRetries) {
          var exceptionsSheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_NAMES.EXCEPTIONS);
          if (exceptionsSheet) {
            appendExceptionRecord(exceptionsSheet, {
              processingId: processingId,
              messageId: messageId,
              originalFilename: filename,
              driveUrl: existingRecord ? existingRecord.driveUrl : '',
              reasonCode: 'MAX_RETRIES_EXCEEDED',
              reasonDetail: 'Module 01 failed ' + nextRetryCount + '/' + maxRetries + ' times: ' + err.message,
              extractedJson: ''
            });
          }
        }
      } catch (queueErr) {
        logError(runId, 'Module01', 'Failed to record ERROR status in Queue: ' + queueErr.message, {
          processingId: processingId
        });
      }

      logError(runId, 'Module01', exceededRetries
        ? 'Attachment exceeded MAX_RETRIES and was routed to Exceptions: ' + err.message
        : 'Error processing attachment (recorded ERROR in Queue): ' + err.message, {
        processingId: processingId,
        messageId: messageId,
        filename: filename,
        retryCount: nextRetryCount,
        maxRetries: maxRetries
      });
    }
  }

  return result;
}

/**
 * Validates allowed invoice file formats (PDF, JPG, JPEG, PNG).
 * Does not filter out images by file size; inline images are excluded via getAttachments().
 */
function isValidInvoiceAttachment(attachment, filename) {
  var mimeType = String(attachment.getContentType() || '').toLowerCase().split(';')[0].trim();
  var ext = '';
  var dotIdx = filename.lastIndexOf('.');
  if (dotIdx !== -1) {
    ext = filename.substring(dotIdx + 1).toLowerCase();
  }
  return !!ALLOWED_MIME_TYPES[mimeType] || ALLOWED_EXTENSIONS.indexOf(ext) !== -1;
}

/**
 * Resolves the scan cutoff date (PROD_START_DATE or LOOKBACK_DAYS ago).
 * @return {Date}
 */
function resolveCutoffDate(settings) {
  var env = String(settings.ENVIRONMENT || 'DEV').toUpperCase();
  if (env === 'PROD' && settings.PROD_START_DATE) {
    var parts = settings.PROD_START_DATE.split('-');
    return new Date(parseInt(parts[0], 10), parseInt(parts[1], 10) - 1, parseInt(parts[2], 10), 0, 0, 0);
  }
  var lookbackDays = parseInt(settings.LOOKBACK_DAYS || '30', 10);
  var cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - lookbackDays);
  cutoff.setHours(0, 0, 0, 0);
  return cutoff;
}

/**
 * Checks whether a single message's date falls within the allowed cutoff window.
 */
function isMessageWithinScope(messageDate, cutoffDate) {
  if (!cutoffDate) {
    return true;
  }
  return messageDate.getTime() >= cutoffDate.getTime();
}

/**
 * Builds the Gmail search query with a date cutoff (after:YYYY/MM/DD) to prevent unbounded history scans.
 * Note: Does NOT filter by is:unread so opened emails are still processed reliably.
 */
function buildGmailSearchQuery(targetLabelName, cutoffDate) {
  var parts = ['label:"' + targetLabelName + '"', 'has:attachment'];
  if (cutoffDate) {
    var formattedDate = Utilities.formatDate(cutoffDate, Session.getScriptTimeZone(), 'yyyy/MM/dd');
    parts.push('after:' + formattedDate);
  }
  return parts.join(' ');
}

/**
 * Gets or creates a Gmail label by name.
 */
function getOrCreateGmailLabel(labelName) {
  var label = GmailApp.getUserLabelByName(labelName);
  if (!label) {
    label = GmailApp.createLabel(labelName);
  }
  return label;
}

/**
 * Checks whether the elapsed execution time has reached the Time-Budget Guard threshold.
 */
function isTimeBudgetExceeded(startTimeMs, timeBudgetMs) {
  return (Date.now() - startTimeMs) >= timeBudgetMs;
}
