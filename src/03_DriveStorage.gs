/**
 * 03_DriveStorage.gs
 * Stores original invoice files in Google Drive by DRIVE_ROOT_FOLDER_ID (/YYYY-MM/)
 * and recovers existing Drive files consistently using the deterministic Processing ID and SHA-256.
 */

/**
 * Retrieves the exact root Drive folder by Folder ID from Settings.
 * Never looks up folders by name to avoid saving into the wrong directory.
 * @param {string} rootFolderId
 * @return {GoogleAppsScript.Drive.Folder}
 */
function getRootInvoiceFolder(rootFolderId) {
  if (!rootFolderId) {
    throw new Error('Missing DRIVE_ROOT_FOLDER_ID in Settings.');
  }
  try {
    return DriveApp.getFolderById(rootFolderId);
  } catch (err) {
    throw new Error('Unable to access Google Drive folder with ID "' + rootFolderId + '": ' + err.message);
  }
}

/**
 * Gets or creates a subfolder inside parentFolder.
 * @param {GoogleAppsScript.Drive.Folder} parentFolder
 * @param {string} folderName
 * @return {GoogleAppsScript.Drive.Folder}
 */
function getOrCreateSubFolder(parentFolder, folderName) {
  var iterator = parentFolder.getFoldersByName(folderName);
  if (iterator.hasNext()) {
    return iterator.next();
  }
  return parentFolder.createFolder(folderName);
}

/**
 * Gets or creates the monthly YYYY-MM subfolder inside the root archive folder based on email date.
 * @param {string} rootFolderId
 * @param {Date} emailDate
 * @return {{folder: GoogleAppsScript.Drive.Folder, path: string}}
 */
function getOrCreateMonthlyInvoiceFolder(rootFolderId, emailDate) {
  var rootFolder = getRootInvoiceFolder(rootFolderId);
  var monthName = Utilities.formatDate(emailDate, Session.getScriptTimeZone(), 'yyyy-MM');
  var monthFolder = getOrCreateSubFolder(rootFolder, monthName);
  return {
    folder: monthFolder,
    path: '/' + rootFolder.getName() + '/' + monthName
  };
}

/**
 * Replaces characters that are invalid in filenames.
 * @param {string} filename
 * @return {string}
 */
function sanitizeFilename(filename) {
  var name = String(filename || 'invoice_file').trim();
  return name.replace(/[\\/:*?"<>|]/g, '_');
}

/**
 * Recovers an existing Drive file if a previous run saved the file before writing to Processing_Queue.
 * Matches exact filename <processingId>_<safeFilename> inside monthFolder and verifies SHA-256.
 * @return {GoogleAppsScript.Drive.File|null}
 */
function findExistingDriveFileForRecovery(monthFolder, processingId, safeFilename, expectedSha256) {
  var targetName = processingId + '_' + safeFilename;
  var files = monthFolder.getFilesByName(targetName);
  while (files.hasNext()) {
    var file = files.next();
    if (file.isTrashed()) {
      continue;
    }
    try {
      var existingSha = computeSha256Hex(file.getBlob().getBytes());
      if (existingSha === expectedSha256) {
        return file;
      }
    } catch (err) {
      // Skip unreadable file and continue checking
    }
  }
  return null;
}

/**
 * Saves the original invoice file to <rootFolder>/YYYY-MM/<Processing_ID>_<original_filename>.
 * Reuses an existing Drive file if found during crash recovery.
 * @return {{fileId: string, fileUrl: string, drivePath: string, recovered: boolean}}
 */
function saveInvoiceFileToDrive(blob, processingId, originalFilename, rootFolderId, emailDate, sha256) {
  var monthly = getOrCreateMonthlyInvoiceFolder(rootFolderId, emailDate);
  var safeFilename = sanitizeFilename(originalFilename);

  var recoveredFile = findExistingDriveFileForRecovery(monthly.folder, processingId, safeFilename, sha256);
  if (recoveredFile) {
    return {
      fileId: recoveredFile.getId(),
      fileUrl: recoveredFile.getUrl(),
      drivePath: monthly.path + '/' + recoveredFile.getName(),
      recovered: true
    };
  }

  var targetName = processingId + '_' + safeFilename;
  var copyBlob = blob.copyBlob().setName(targetName);
  var savedFile = monthly.folder.createFile(copyBlob);

  return {
    fileId: savedFile.getId(),
    fileUrl: savedFile.getUrl(),
    drivePath: monthly.path + '/' + targetName,
    recovered: false
  };
}
