/**
 * 02_Logger.gs
 * Writes structured operational logs to the System_Logs sheet and Apps Script Logger.
 */

function logInfo(runId, moduleName, message, contextObj) {
  writeSystemLog(runId, moduleName, 'INFO', message, contextObj);
}

function logWarn(runId, moduleName, message, contextObj) {
  writeSystemLog(runId, moduleName, 'WARN', message, contextObj);
}

function logError(runId, moduleName, message, contextObj) {
  writeSystemLog(runId, moduleName, 'ERROR', message, contextObj);
}

/**
 * Appends a log entry to System_Logs without interrupting the main workflow if the sheet is missing.
 * Sanitizes text fields to prevent Google Sheets formula injection.
 */
function writeSystemLog(runId, moduleName, level, message, contextObj) {
  var timestamp = new Date();
  var contextStr = contextObj ? JSON.stringify(contextObj) : '';
  Logger.log('[' + level + '][' + runId + '][' + moduleName + '] ' + message + ' ' + contextStr);

  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sheet = ss.getSheetByName(SHEET_NAMES.SYSTEM_LOGS);
    if (!sheet) {
      return;
    }
    sheet.appendRow([
      timestamp,
      sanitizeSheetText(runId || ''),
      sanitizeSheetText(moduleName || ''),
      sanitizeSheetText(level || 'INFO'),
      sanitizeSheetText(message || ''),
      sanitizeSheetText(contextStr)
    ]);
  } catch (err) {
    Logger.log('Failed to write to System_Logs sheet: ' + err.message);
  }
}
