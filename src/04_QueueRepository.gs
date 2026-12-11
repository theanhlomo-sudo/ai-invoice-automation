/**
 * 04_QueueRepository.gs
 * Manages Processing_Queue reads/writes/updates and Layer-1 (file-level) deduplication.
 */

/**
 * Loads Processing_Queue into an in-memory index for fast O(1) lookups during a single run.
 * @return {Object} Repository index
 */
function loadQueueIndex() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAMES.PROCESSING_QUEUE);
  if (!sheet) {
    throw new Error('Processing_Queue sheet not found. Please run Setup Sheets first.');
  }

  var index = {
    sheet: sheet,
    byAttachmentCompositeKey: {}, // "<messageId>::<attachmentKey>" -> rowSummary (includes ERROR rows for in-place retry)
    bySha256: {}                    // "<sha256>" -> canonical valid rowSummary (has driveFileId, not ERROR/DUPLICATE_FILE)
  };

  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return index;
  }

  var data = sheet.getRange(2, 1, lastRow - 1, 20).getValues();
  for (var i = 0; i < data.length; i++) {
    var row = data[i];
    var summary = {
      rowNumber: i + 2,
      processingId: String(row[0] || ''),
      messageId: String(row[1] || ''),
      threadId: String(row[2] || ''),
      attachmentKey: String(row[3] || ''),
      sha256: String(row[10] || ''),
      driveFileId: String(row[11] || ''),
      drivePath: String(row[12] || ''),
      driveUrl: String(row[13] || ''),
      status: String(row[14] || ''),
      retryCount: parseInt(row[16] || '0', 10) || 0,
      createdAt: row[18] || new Date()
    };

    if (summary.messageId && summary.attachmentKey) {
      index.byAttachmentCompositeKey[summary.messageId + '::' + summary.attachmentKey] = summary;
    }

    // Only index valid canonical records (non-ERROR, non-DUPLICATE_FILE, with Drive File ID) for Layer-1 SHA-256 dedup
    if (
      summary.sha256 &&
      summary.driveFileId &&
      summary.status !== QUEUE_STATUS.ERROR &&
      summary.status !== QUEUE_STATUS.DUPLICATE_FILE &&
      !index.bySha256[summary.sha256]
    ) {
      index.bySha256[summary.sha256] = summary;
    }
  }

  return index;
}

/**
 * Returns the existing queue record for a (Message ID, Attachment Key) pair, or null if not recorded.
 */
function getAttachmentQueueRecord(queueIndex, messageId, attachmentKey) {
  return queueIndex.byAttachmentCompositeKey[messageId + '::' + attachmentKey] || null;
}

/**
 * Finds a canonical record with the same SHA-256 (Layer-1 dedup across resends and renames).
 * Never returns ERROR records or records without a valid Drive File ID.
 */
function findExistingBySha256(queueIndex, sha256) {
  if (!sha256) {
    return null;
  }
  return queueIndex.bySha256[sha256] || null;
}

/**
 * Inserts a new row or updates an existing row in-place (when retrying from ERROR) in Processing_Queue.
 * Applies Plain Text formatting and formula-injection sanitization.
 * @param {Object} queueIndex
 * @param {Object} record
 * @param {Object|null} existingSummary Existing row summary when retrying in place
 * @return {Object} Updated summary
 */
function upsertQueueRecord(queueIndex, record, existingSummary) {
  var now = new Date();
  var createdAt = existingSummary && existingSummary.createdAt ? existingSummary.createdAt : now;
  var targetRowNumber = existingSummary ? existingSummary.rowNumber : (queueIndex.sheet.getLastRow() + 1);

  var rowValues = [
    String(record.processingId || ''),
    String(record.messageId || ''),
    String(record.threadId || ''),
    String(record.attachmentKey || ''),
    record.emailDate || '',
    sanitizeSheetText(record.sender),
    sanitizeSheetText(record.subject),
    sanitizeSheetText(record.originalFilename),
    sanitizeSheetText(record.mimeType),
    record.fileSizeBytes || 0,
    String(record.sha256 || ''),
    String(record.driveFileId || ''),
    sanitizeSheetText(record.drivePath),
    String(record.driveUrl || ''),
    String(record.status || ''),
    String(record.duplicateOf || ''),
    record.retryCount || 0,
    sanitizeSheetText(record.errorMessage),
    createdAt,
    now
  ];

  var range = queueIndex.sheet.getRange(targetRowNumber, 1, 1, 20);
  // Protect identifier and text columns from auto-type-conversion
  queueIndex.sheet.getRange(targetRowNumber, 1, 1, 4).setNumberFormat('@');
  queueIndex.sheet.getRange(targetRowNumber, 6, 1, 4).setNumberFormat('@');
  queueIndex.sheet.getRange(targetRowNumber, 11, 1, 6).setNumberFormat('@');
  queueIndex.sheet.getRange(targetRowNumber, 18, 1, 1).setNumberFormat('@');

  range.setValues([rowValues]);

  var summary = {
    rowNumber: targetRowNumber,
    processingId: String(record.processingId || ''),
    messageId: String(record.messageId || ''),
    threadId: String(record.threadId || ''),
    attachmentKey: String(record.attachmentKey || ''),
    sha256: String(record.sha256 || ''),
    driveFileId: String(record.driveFileId || ''),
    drivePath: String(record.drivePath || ''),
    driveUrl: String(record.driveUrl || ''),
    status: String(record.status || ''),
    retryCount: record.retryCount || 0,
    createdAt: createdAt
  };

  queueIndex.byAttachmentCompositeKey[summary.messageId + '::' + summary.attachmentKey] = summary;
  if (
    summary.sha256 &&
    summary.driveFileId &&
    summary.status !== QUEUE_STATUS.ERROR &&
    summary.status !== QUEUE_STATUS.DUPLICATE_FILE &&
    !queueIndex.bySha256[summary.sha256]
  ) {
    queueIndex.bySha256[summary.sha256] = summary;
  }

  return summary;
}
