'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { app, dialog, ipcMain, Menu, session, shell } = require('electron')

const { coldBackup } = require('./backup')
const { createBackupFlow } = require('./backupFlow')
const { EXTENSION } = require('./backupFormat')
const config = require('./config')
const { decideStartup } = require('./guard')
const { createLogger } = require('./logger')
const messages = require('./messages')
const { isOwnOrigin } = require('./navigation')
const { createOperationLock } = require('./operation')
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
app.setPath('userData', config.profileDir(app.getPath('appData')))
// The window keeps the fixed origin, but connects to the port the API listens on. Must be set before ready.
app.commandLine.appendSwitch('host-resolver-rules', config.HOST_RESOLVER_RULES)

const paths = config.paths()
const log = createLogger(paths.shellLog, config.LOG_MAX_BYTES)

let supervisor = null
let shuttingDown = false
let shutdownDone = false
let updater = null

// The one place that receives the backup copy and the restore, before `start` runs. Each is a
// function whose promise settles when its operation is over (its result closed, or cancelled);
// `restore` gets { startDir }. Nothing of them is offered until both are here.
const flows = { backup: null, restore: null }
flows.backup = createBackupFlow({
  paths,
  log,
  openMain,
  stop: stopApi,
  restart: restartApi,
  over: () => shuttingDown || errorShown,
  dataInUse: () => showError(messages.dataInUse),
})
const hasFlows = () => typeof flows.backup === 'function' && typeof flows.restore === 'function'
const operation = createOperationLock()
const PAGE_CHANNEL = 'finora:operation' // also in preload.js

/** Runs one of the flows, unless a copy, a restore or an update is under way. */
async function runFlow(name, options) {
  const release = operation.begin()
  if (!release) {
    const box = { type: 'info', title: 'Finora', message: messages.operationBusy }
    const win = windows.getMain()
    return win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box)
  }
  try {
    await flows[name](...(options ? [options] : []))
  } catch (error) {
    log(`${name.toUpperCase()} FLOW FAILED ${error?.message ?? error}`)
  } finally {
    release()
    rebuildMenu() // a restore may have left a safety copy
  }
}

let shownMain = null // the app window that was last shown
let errorShown = false // the error window replaced the others, until the app ends

/**
 * Windows puts the application menu on every open window, also on those that removed theirs: after
 * the start it is set only while the app window is the one up, with no progress window over it.
 */
function rebuildMenu() {
  const win = windows.getMain()
  if (errorShown || windows.hasProgress() || !win || win !== shownMain) return
  Menu.setApplicationMenu(buildMenu())
}

function showError(text) {
  errorShown = true // before the app window, which closes later, is gone
  windows.showError(text)
}

const startBackup = () => runFlow('backup')
const startRestore = (startDir) => runFlow('restore', { startDir })

/** A request of the page (preload.js): accepted only from the app's own page, in the app window. */
function onPageRequest(event, ...request) {
  const [name] = request
  const win = windows.getMain()
  const frame = event.senderFrame
  const accepted =
    win !== null &&
    event.sender === win.webContents &&
    Boolean(frame) &&
    frame.parent === null &&
    isOwnOrigin(frame.url) &&
    request.length === 1 &&
    (name === 'backup' || name === 'restore')
  if (!accepted) return log('PAGE REQUEST REFUSED')
  if (name === 'backup') startBackup()
  else startRestore()
}

/** Whether the safety folder holds a safety copy that "the data of before" could restore. */
function hasSafetyCopy() {
  try {
    const entries = fs.readdirSync(paths.safetyDir, { withFileTypes: true })
    return entries.some((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(EXTENSION))
  } catch (error) {
    if (error.code !== 'ENOENT') log(`SAFETY FOLDER NOT READ ${error.message}`)
    return false
  }
}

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

function fileMenu() {
  const quit = { label: messages.menu.quit, click: () => app.quit() }
  if (!hasFlows()) return [quit]
  const before = { label: messages.menu.restoreBefore, click: () => startRestore(paths.safetyDir) }
  return [
    { label: messages.menu.backup, click: () => startBackup() },
    { label: messages.menu.restore, click: () => startRestore() },
    ...(hasSafetyCopy() ? [before] : []),
    { type: 'separator' },
    quit,
  ]
}

function buildMenu() {
  const version = app.getVersion()
  return Menu.buildFromTemplate([
    { label: messages.menu.file, submenu: fileMenu() },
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
  showError(text)
}

async function start() {
  const started = Date.now()
  const version = app.getVersion()
  log(`SHELL START version=${version} packaged=${app.isPackaged} pid=${process.pid} data=${paths.dataDir}`)
  if (app.isPackaged) {
    removeElectronShortcut({ appData: app.getPath('appData'), execPath: process.execPath, shell, log })
  }

  restrictPermissions()
  updater = createUpdater({
    log,
    getWindow: windows.getMain,
    beforeInstall: stopApiForInstall,
    operation: hasFlows() ? operation : undefined,
  })
  if (hasFlows()) ipcMain.on(PAGE_CHANNEL, onPageRequest)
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
  const running = await startApi({
    // 4. An update over existing data: cold copy first (the API is not running yet).
    beforeSpawn: async () => {
      if (verdict !== 'upgrade' || !fs.existsSync(paths.pgdata)) return true
      try {
        await coldBackup({
          pgdata: paths.pgdata,
          backupsDir: paths.backupsDir,
          oldVersion: lastRunVersion,
          keep: config.BACKUPS_KEPT,
          log,
        })
        return true
      } catch (error) {
        const text = error.code === 'DATA_IN_USE' ? messages.dataInUse : messages.backupFailed(paths.logsDir)
        refuse(`BACKUP FAILED ${error.message}`, text)
        return false
      }
    },
    onHealthy: () => {
      writeState(paths.stateFile, { lastRunVersion: version }) // only after a healthy start
      log(`API HEALTHY version=${version} ms=${Date.now() - started}`)
    },
  })
  if (running) openMain(started)
}

/**
 * Starts the API over data that nobody else is using. `beforeSpawn` runs once that is known (false
 * stops there) and `onHealthy` once the API answers. False when it is not running for the app to
 * use: the reason is on screen, or the app is closing.
 */
async function startApi({ beforeSpawn = async () => true, onHealthy }) {
  // Nobody else's data: stop here while another Finora holds the folder. A PostgreSQL left
  // behind by a force-closed Finora is stopped now, or the API could not start over it.
  const postgres = stopPostgresFromPidFile(paths.pgdata, log)
  if (postgres.state === 'in-use' || postgres.state === 'failed') {
    refuse(`DATA IN USE pid=${postgres.pid ?? 'none'} postgres=${postgres.state}`, messages.dataInUse)
    return false
  }
  if (postgres.state === 'killed') log(`ORPHAN POSTGRES STOPPED pid=${postgres.pid}`)
  if (!(await beforeSpawn())) return false

  // 5. The API (and, inside it, PostgreSQL). Not if the user already closed the app.
  if (shuttingDown) return false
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
    if (shuttingDown) return false
    log(`API START FAILED ${error.message}`)
    showError(supervisor.refusedByDataLock() ? messages.dataInUse : messages.startFailed(paths.logsDir))
    await stopApi()
    return false
  }
  if (shuttingDown) return false
  onHealthy()

  supervisor.onUnexpectedExit = () => {
    killLeftovers()
    refuse('API CRASHED while the app was open', messages.crashed(paths.logsDir))
  }
  if (!supervisor.exited) return true
  supervisor.onUnexpectedExit()
  return false
}

/** The API again, for a flow that stopped it. Whatever goes wrong ends in a window. */
async function restartApi() {
  const started = Date.now()
  try {
    return await startApi({ onHealthy: () => log(`API HEALTHY again ms=${Date.now() - started}`) })
  } catch (error) {
    log(`API RESTART FAILED ${error.message}`)
    showError(messages.startFailed(paths.logsDir))
    return false
  }
}

/**
 * The app window: at the end of the start, and again for a flow that closed it (windows.closeMain).
 * Resolves to true once it is shown, false when it failed to load or was closed before that.
 */
function openMain(started = Date.now()) {
  const version = app.getVersion()
  let settle
  const shown = new Promise((resolve) => (settle = resolve))
  windows.showMain({
    preload: hasFlows() ? path.join(__dirname, 'preload.js') : undefined,
    onShown: () => {
      log(`MAIN WINDOW OPEN version=${version} ms=${Date.now() - started}`)
      shownMain = windows.getMain()
      if (hasFlows()) rebuildMenu() // a flow may have ended before there was a window for it
      updater.init()
      updater.scheduleAutoCheck()
      settle(true)
    },
    onLoadFailed: (error) => {
      log(`MAIN WINDOW LOAD FAILED ${error.message}`)
      showError(messages.loadFailed(paths.logsDir))
      settle(false)
    },
  })
  windows.getMain()?.once('closed', () => settle(false))
  return shown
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

module.exports = { flows, openMain }
