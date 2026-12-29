'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { app, Menu, session, shell } = require('electron')

const { coldBackup } = require('./backup')
const config = require('./config')
const { decideStartup } = require('./guard')
const { createLogger } = require('./logger')
const messages = require('./messages')
const { checkListenPort } = require('./port')
const { stopPostgresFromPidFile } = require('./processes')
const { removeElectronShortcut } = require('./startMenu')
const { readState, writeState } = require('./state')
const { ApiSupervisor } = require('./supervisor')
const { createUpdater } = require('./updater')
const { withFreshWebCache } = require('./webCache')
const windows = require('./windows')

// The Chromium profile (IndexedDB, service worker, cookies) lives in
// %APPDATA%\Finora. The name and the path are set explicitly, before ready, so
// a dev run and the installed app share the same profile.
app.setName('Finora')
app.setAppUserModelId('br.com.finora.desktop') // the appId of electron-builder.yml, as on the Start menu shortcut
app.setPath('userData', path.join(app.getPath('appData'), 'Finora'))
// The window keeps the fixed origin, but connects to the port the API listens on. Must be set before ready.
app.commandLine.appendSwitch('host-resolver-rules', config.HOST_RESOLVER_RULES)

const paths = config.paths()
const log = createLogger(paths.shellLog, config.LOG_MAX_BYTES)

let supervisor = null
let shuttingDown = false
let shutdownDone = false
let updater = null

function stopApi() {
  return supervisor ? supervisor.stop() : Promise.resolve()
}

function killLeftovers() {
  if (supervisor) supervisor.killLeftoversSync()
}

/** The API stops (gracefully) before any quit goes through. */
function onBeforeQuit(event) {
  if (shutdownDone) return windows.closeProgress() // the API is gone: nothing may hold a window open
  event.preventDefault()
  if (shuttingDown) return
  if (windows.refuseWhileBusy()) return
  shuttingDown = true
  windows.hideAll()
  stopApi().finally(() => {
    shutdownDone = true
    app.quit()
  })
}

/** Used by the updater: stop the API now, so the installer finds no running files. */
async function stopApiForInstall() {
  shuttingDown = true
  windows.hideAll()
  await stopApi()
  shutdownDone = true
}

function apiImageDir() {
  if (app.isPackaged) return path.join(process.resourcesPath, 'api', 'FinoraApi')
  return process.env.FINORA_API_IMAGE_DIR || path.resolve(__dirname, '..', '..', 'sidecar', 'build', 'out', 'FinoraApi')
}

/** Only our own origin may ask for notifications; nothing else is granted. */
function restrictPermissions() {
  const own = (url) => {
    try {
      return new URL(url).origin === config.ORIGIN
    } catch {
      return false
    }
  }
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback, details) =>
    callback(permission === 'notifications' && own(details.requestingUrl)),
  )
  session.defaultSession.setPermissionCheckHandler(
    (_contents, permission, origin) => permission === 'notifications' && own(origin),
  )
}

function buildMenu() {
  const version = app.getVersion()
  return Menu.buildFromTemplate([
    { label: messages.menu.file, submenu: [{ label: messages.menu.quit, click: () => app.quit() }] },
    {
      label: messages.menu.help,
      submenu: [
        { label: messages.menu.checkUpdates, click: () => updater.check(true) },
        { label: messages.menu.openLogs, click: () => shell.openPath(paths.logsDir) },
        { type: 'separator' },
        { label: messages.menu.version(version), enabled: false },
      ],
    },
  ])
}

/** Shows the error window and records why. The API is not running in these cases. */
function refuse(logLine, text) {
  log(logLine)
  windows.showError(text)
}

async function start() {
  const started = Date.now()
  const version = app.getVersion()
  log(`SHELL START version=${version} packaged=${app.isPackaged} pid=${process.pid} data=${paths.dataDir}`)
  if (app.isPackaged) {
    removeElectronShortcut({ appData: app.getPath('appData'), execPath: process.execPath, shell, log })
  }

  restrictPermissions()
  updater = createUpdater({ log, getWindow: windows.getMain, beforeInstall: stopApiForInstall })
  Menu.setApplicationMenu(buildMenu())
  windows.showLoading()

  // 1. Downgrade guard: an older build must not open data a newer one has migrated.
  let state
  try {
    state = readState(paths.stateFile)
  } catch (error) {
    // Which version ran last is not known: nothing of the data folder is touched.
    return refuse(`STATE NOT READ ${error.message}`, messages.startFailed(paths.logsDir))
  }
  const verdict = decideStartup(state.lastRunVersion, version)
  log(`STARTUP verdict=${verdict} lastRunVersion=${state.lastRunVersion ?? 'none'}`)
  if (verdict === 'downgrade') {
    return refuse(
      `DOWNGRADE REFUSED running=${version} lastRunVersion=${state.lastRunVersion}`,
      messages.downgrade(version, state.lastRunVersion),
    )
  }

  // 2. The fixed listen port: not bindable means an error, never another port.
  const portFailure = await checkListenPort(config.LISTEN_PORT)
  if (portFailure) {
    return refuse(`PORT UNAVAILABLE ${config.LISTEN_PORT} code=${portFailure.code}`, portFailure.message)
  }

  // 3. No screen cached by another version may meet the new API (see webCache.js).
  await withFreshWebCache(
    {
      verdict,
      pgdata: paths.pgdata,
      logsDir: paths.logsDir,
      origin: config.ORIGIN,
      clearStorageData: (options) => session.defaultSession.clearStorageData(options),
      log,
      refuse,
    },
    () => startData({ version, verdict, lastRunVersion: state.lastRunVersion, started }),
  )
}

/** The rest of the start: everything that touches the data, then the window. */
async function startData({ version, verdict, lastRunVersion, started }) {
  // Nobody else's data: stop here while another Finora holds the folder. A PostgreSQL left
  // behind by a force-closed Finora is stopped now, or the API could not start over it.
  const postgres = stopPostgresFromPidFile(paths.pgdata, log)
  if (postgres.state === 'in-use' || postgres.state === 'failed') {
    return refuse(`DATA IN USE pid=${postgres.pid ?? 'none'} postgres=${postgres.state}`, messages.dataInUse)
  }
  if (postgres.state === 'killed') log(`ORPHAN POSTGRES STOPPED pid=${postgres.pid}`)

  // 4. An update over existing data: cold copy first (the API is not running yet).
  if (verdict === 'upgrade' && fs.existsSync(paths.pgdata)) {
    try {
      await coldBackup({
        pgdata: paths.pgdata,
        backupsDir: paths.backupsDir,
        oldVersion: lastRunVersion,
        keep: config.BACKUPS_KEPT,
        log,
      })
    } catch (error) {
      const text = error.code === 'DATA_IN_USE' ? messages.dataInUse : messages.backupFailed(paths.logsDir)
      return refuse(`BACKUP FAILED ${error.message}`, text)
    }
  }

  // 5. The API (and, inside it, PostgreSQL). Not if the user already closed the app.
  if (shuttingDown) return
  supervisor = new ApiSupervisor({
    imageDir: apiImageDir(),
    paths,
    token: crypto.randomBytes(32).toString('hex'),
    log,
  })
  try {
    supervisor.start()
    await supervisor.waitHealthy()
  } catch (error) {
    if (shuttingDown) return
    log(`API START FAILED ${error.message}`)
    windows.showError(supervisor.refusedByDataLock() ? messages.dataInUse : messages.startFailed(paths.logsDir))
    return stopApi()
  }
  if (shuttingDown) return

  writeState(paths.stateFile, { lastRunVersion: version }) // only after a healthy start
  log(`API HEALTHY version=${version} ms=${Date.now() - started}`)

  supervisor.onUnexpectedExit = () => {
    killLeftovers()
    refuse('API CRASHED while the app was open', messages.crashed(paths.logsDir))
  }
  if (supervisor.exited) return supervisor.onUnexpectedExit()

  openMain(started)
}

/** The app window: at the end of the start, and again for a flow that closed it (windows.closeMain). */
function openMain(started = Date.now()) {
  const version = app.getVersion()
  windows.showMain({
    onShown: () => {
      log(`MAIN WINDOW OPEN version=${version} ms=${Date.now() - started}`)
      updater.init()
      updater.scheduleAutoCheck()
    },
    onLoadFailed: (error) => {
      log(`MAIN WINDOW LOAD FAILED ${error.message}`)
      windows.showError(messages.loadFailed(paths.logsDir))
    },
  })
}

function fatal(error) {
  log(`FATAL ${error && error.stack ? error.stack : error}`)
  killLeftovers()
  app.exit(1)
}

function run() {
  app.on('second-instance', () => windows.focusAny())
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', onBeforeQuit)
  app.on('will-quit', killLeftovers)
  process.on('exit', killLeftovers)
  process.on('uncaughtException', fatal)
  process.on('unhandledRejection', (reason) => log(`UNHANDLED REJECTION ${reason && reason.stack ? reason.stack : reason}`))
  app.whenReady().then(start).catch(fatal)
}

if (app.requestSingleInstanceLock()) {
  run()
} else {
  app.exit(0) // a second launch ends at once; the first window is focused by 'second-instance'
}

module.exports = { openMain }
