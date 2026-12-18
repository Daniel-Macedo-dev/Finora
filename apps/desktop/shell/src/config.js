'use strict'

// Everything the shell and the test scripts must agree on, in one place.
// No Electron import: scripts/lib.mjs loads this file too.

const os = require('node:os')
const path = require('node:path')

// The origin is the key of the offline vault (IndexedDB) and of the service
// worker. It never changes: a busy port is an error, not a reason to pick another.
const PORT = 57431
const ORIGIN = `http://127.0.0.1:${PORT}`
const HEALTH_URL = `${ORIGIN}/api/auth/csrf` // 204 when the API is up
const SHUTDOWN_URL = `${ORIGIN}/desktop/shutdown`

const HEALTH_POLL_MS = 500
const HEALTH_TIMEOUT_MS = 120_000
const STOP_TIMEOUT_MS = 20_000
const LOG_MAX_BYTES = 5 * 1024 * 1024
const BACKUPS_KEPT = 3

function localAppData() {
  return process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
}

/**
 * Database dir: %LOCALAPPDATA%\Finora. FINORA_DESKTOP_DATA_DIR overrides it for
 * dev and test runs only; the installed app is never started with it set.
 */
function dataDir() {
  const override = process.env.FINORA_DESKTOP_DATA_DIR
  return override ? path.resolve(override) : path.join(localAppData(), 'Finora')
}

function paths() {
  const base = dataDir()
  return {
    dataDir: base,
    pgdata: path.join(base, 'pgdata'),
    logsDir: path.join(base, 'logs'),
    shellLog: path.join(base, 'logs', 'shell.log'),
    apiLog: path.join(base, 'logs', 'api.log'),
    stateFile: path.join(base, 'shell-state.json'),
    backupsDir: path.join(base, 'backups'),
  }
}

module.exports = {
  PORT,
  ORIGIN,
  HEALTH_URL,
  SHUTDOWN_URL,
  HEALTH_POLL_MS,
  HEALTH_TIMEOUT_MS,
  STOP_TIMEOUT_MS,
  LOG_MAX_BYTES,
  BACKUPS_KEPT,
  localAppData,
  dataDir,
  paths,
}
