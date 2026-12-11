/**
 * 08_PipelineOrchestrator.gs
 * Module 04: End-to-end pipeline orchestrator (Module 01 -> 02 -> 03)
 * and Time-driven Trigger management for unattended production runs.
 */

var VALID_TRIGGER_MINUTES = [1, 5, 10, 15, 30];

/**
 * Manual entry point for running the complete V1 pipeline from the Google Sheets menu.
 */
function runFullPipelineManual() {
  var ui = SpreadsheetApp.getUi();
  try {
    var summary = runFullPipeline();
    if (summary.skippedDueToLock) {
      ui.alert('Another run is currently in progress. Please try again in 1-2 minutes.');
      return;
    }

    ui.alert(
      'Full Pipeline Complete!\n\n' +
      'Pipeline Run ID: ' + summary.pipelineRunId + '\n\n' +
      '[Module 01 - Email Ingestion]\n' +
      '- New Files Saved: ' + summary.m1.ingestedCount + '\n' +
      '- Layer-1 Duplicates: ' + summary.m1.duplicateCount + '\n\n' +
      '[Module 02 - OpenAI Extraction]\n' +
      '- Extracted: ' + summary.m2.extractedCount + '\n' +
      '- Routed to Exceptions: ' + summary.m2.exceptionCount + '\n\n' +
      '[Module 03 - Supplier & Layer-2 Dedup]\n' +
      '- New Invoices: ' + summary.m3.invoiceCount + '\n' +
      '- Invoice Versions: ' + summary.m3.versionCount + '\n' +
      '- Layer-2 Content Duplicates: ' + summary.m3.duplicateContentCount + '\n' +
      '- Unregistered Exceptions: ' + summary.m3.exceptionCount + '\n\n' +
      'Stopped Early (Time-Budget): ' + (summary.stoppedByTimeBudget ? 'Yes' : 'No')
    );
  } catch (err) {
    ui.alert('Pipeline Error:\n\n' + err.message);
  }
}

/**
 * Runs Module 01 -> Module 02 -> Module 03 sequentially.
 * Designed for both manual runs and unattended Time-driven Triggers.
 * @return {Object} Combined pipeline summary
 */
function runFullPipeline() {
  var pipelineRunId = generateRunId('PIPE');
  var startTimeMs = Date.now();
  var settings = getAppSettings();
  validateSettings(settings);
  var timeBudgetMs = parseFloat(settings.TIME_BUDGET_MINUTES) * 60 * 1000;

  var emptyM2 = { checkedCount: 0, extractedCount: 0, exceptionCount: 0, errorCount: 0, stoppedByTimeBudget: false };
  var emptyM3 = { checkedCount: 0, invoiceCount: 0, versionCount: 0, duplicateContentCount: 0, exceptionCount: 0, errorCount: 0, stoppedByTimeBudget: false };

  logInfo(pipelineRunId, 'Module04', 'Starting full invoice automation pipeline (01 -> 02 -> 03).', {
    environment: settings.ENVIRONMENT
  });

  var m1 = runEmailIngestion();
  if (m1.skippedDueToLock) {
    return {
      pipelineRunId: pipelineRunId,
      skippedDueToLock: true,
      stoppedByTimeBudget: false,
      m1: m1,
      m2: emptyM2,
      m3: emptyM3
    };
  }

  if (m1.stoppedByTimeBudget || (Date.now() - startTimeMs) >= timeBudgetMs) {
    logWarn(pipelineRunId, 'Module04', 'Stopping pipeline after Module 01 due to Time-Budget Guard.', null);
    return {
      pipelineRunId: pipelineRunId,
      skippedDueToLock: false,
      stoppedByTimeBudget: true,
      m1: m1,
      m2: emptyM2,
      m3: emptyM3
    };
  }

  var m2 = runOpenAiExtraction();
  if (m2.skippedDueToLock) {
    return {
      pipelineRunId: pipelineRunId,
      skippedDueToLock: true,
      stoppedByTimeBudget: false,
      m1: m1,
      m2: m2,
      m3: emptyM3
    };
  }

  if (m2.stoppedByTimeBudget || (Date.now() - startTimeMs) >= timeBudgetMs) {
    logWarn(pipelineRunId, 'Module04', 'Stopping pipeline after Module 02 due to Time-Budget Guard.', null);
    return {
      pipelineRunId: pipelineRunId,
      skippedDueToLock: false,
      stoppedByTimeBudget: true,
      m1: m1,
      m2: m2,
      m3: emptyM3
    };
  }

  var m3 = runInvoiceProcessing();
  var summary = {
    pipelineRunId: pipelineRunId,
    skippedDueToLock: Boolean(m3.skippedDueToLock),
    stoppedByTimeBudget: Boolean(m3.stoppedByTimeBudget),
    m1: m1,
    m2: m2,
    m3: m3
  };

  logInfo(pipelineRunId, 'Module04', 'Completed full invoice automation pipeline.', summary);
  return summary;
}

/**
 * Installs (or replaces) the Time-driven Trigger for unattended execution.
 */
function installAutoTriggerManual() {
  var ui = SpreadsheetApp.getUi();
  try {
    var settings = getAppSettings();
    validateSettings(settings);
    getOpenAiApiKey();

    var interval = parseInt(settings.TRIGGER_INTERVAL_MINUTES || '5', 10);
    if (VALID_TRIGGER_MINUTES.indexOf(interval) === -1) {
      throw new Error(
        'TRIGGER_INTERVAL_MINUTES must be one of [1, 5, 10, 15, 30] (current: "' +
        settings.TRIGGER_INTERVAL_MINUTES + '").'
      );
    }

    var removedCount = deleteTriggersByHandler('runFullPipeline');
    ScriptApp.newTrigger('runFullPipeline')
      .timeBased()
      .everyMinutes(interval)
      .create();

    logInfo(generateRunId('TRG'), 'Module04', 'Installed Time-driven Trigger for runFullPipeline.', {
      intervalMinutes: interval,
      replacedExistingTriggers: removedCount
    });

    ui.alert(
      'Auto-Run Trigger Enabled!\n\n' +
      'The full pipeline (Modules 01 -> 02 -> 03) will now run automatically every ' + interval + ' minutes.\n' +
      'Environment: ' + settings.ENVIRONMENT
    );
  } catch (err) {
    ui.alert('Failed to Enable Trigger:\n\n' + err.message);
  }
}

/**
 * Removes all Time-driven Triggers pointing to runFullPipeline.
 */
function removeAutoTriggerManual() {
  var ui = SpreadsheetApp.getUi();
  try {
    var removedCount = deleteTriggersByHandler('runFullPipeline');
    logInfo(generateRunId('TRG'), 'Module04', 'Removed Time-driven Triggers for runFullPipeline.', {
      removedCount: removedCount
    });

    ui.alert(
      'Auto-Run Trigger Disabled!\n\n' +
      'Removed ' + removedCount + ' active trigger(s) for runFullPipeline.'
    );
  } catch (err) {
    ui.alert('Failed to Disable Trigger:\n\n' + err.message);
  }
}

/**
 * Deletes all project triggers whose handler function matches handlerName.
 * @param {string} handlerName
 * @return {number} Number of deleted triggers
 */
function deleteTriggersByHandler(handlerName) {
  var triggers = ScriptApp.getProjectTriggers();
  var count = 0;
  for (var i = 0; i < triggers.length; i++) {
    if (triggers[i].getHandlerFunction() === handlerName) {
      ScriptApp.deleteTrigger(triggers[i]);
      count++;
    }
  }
  return count;
}
