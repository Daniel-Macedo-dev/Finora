'use strict'

// The web app's service worker keeps serving the pages it precached, so after an
// update the old interface would talk to the new API. Before the API starts, the
// shell drops the service worker and its Cache Storage; the window then loads the
// new pages and registers a new worker.
// No Electron import: clearStorageData is injected.

const fs = require('node:fs')

const messages = require('./messages')

// Only these two. IndexedDB (the offline copy and the queued changes),
// localStorage and cookies must survive an update.
const STORAGES = ['serviceworkers', 'cachestorage']

/** An update, or no usable record of a version although there is a database already. */
function isDue(verdict, pgdata) {
  return verdict === 'upgrade' || (verdict === 'first-run' && fs.existsSync(pgdata))
}

/**
 * Runs `proceed` (the rest of the start) with no web cache left from another version.
 * When clearing fails the start stops there: nothing is migrated, backed up or
 * recorded, so the next start tries again. Call it before the API creates `pgdata`.
 */
async function withFreshWebCache({ verdict, pgdata, logsDir, origin, clearStorageData, log, refuse }, proceed) {
  if (isDue(verdict, pgdata)) {
    try {
      await clearStorageData({ origin, storages: [...STORAGES] })
    } catch (error) {
      return refuse(`WEB CACHE CLEAR FAILED ${error.message}`, messages.webCacheFailed(logsDir))
    }
    log(`WEB CACHE CLEARED verdict=${verdict} origin=${origin}`)
  }
  return proceed()
}

module.exports = { withFreshWebCache }
