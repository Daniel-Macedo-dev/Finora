'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { app, dialog, ipcMain, Menu, session, shell } = require('electron')

const { coldBackup } = require('./backup')
const { EXTENSION } = require('./backupFormat')
const config = require('./config')
const { decideStartup } = require('./guard')
const { createLogger } = require('./logger')
const messages = require('./messages')
const { isOwnOrigin } = require('./navigation')
const { createOperationLock } = require('./operation')
const { checkListenPort } = require('./port')
const { stopPostgresFromPidFile, waitForDataLock } = require('./processes')
const { createRestoreRun } = require('./restoreRun')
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
const profileDir = config.profileDir(app.getPath('appData'))
app.setPath('userData', profileDir)
// The window keeps the fixed origin, but connects to the port the API listens on. Must be set before ready.
app.commandLine.appendSwitch('host-resolver-rules', config.HOST_RESOLVER_RULES)

const paths = config.paths()
const log = createLogger(paths.shellLog, config.LOG_MAX_BYTES)

let supervisor = null
let shuttingDown = false
let shutdownDone = false
let updater = null
let restoreRun = null // the restore (restoreRun.js), there from the start on
let stopsAsked = 0 // a stop asked before the API is spawned cancels that start

// The one place that receives the backup copy and the restore, before `start` runs. Each is a
// function whose promise settles when its operation is over (its result closed, or cancelled);
// `restore` gets { startDir }. Nothing of them is offered until both are here.
const flows = { backup: null, restore: null }
const hasFlows = () => typeof flows.backup === 'function' && typeof flows.restore === 'function'
const operation = createOperationLock()
const PAGE_CHANNEL = 'finora:operation' // also in preload.js

/** Runs one of the flows, unless a copy, a restore or an update is under way. */
async function runFlow(name, options) {
  const release = operation.begin()
  if (!release) return showBox(messages.operationBusy)
  try {
    await flows[name](...(options ? [options] : []))
  } catch (error) {
    log(`${name.toUpperCase()} FLOW FAILED ${error?.message ?? error}`)
  } finally {
    release()
    rebuildMenu() // a restore may have left a safety copy
  }
}

/** A message over the app window, or by itself when there is none. */
function showBox(message) {
  const box = { type: 'info', title: 'Finora', message }
  const win = windows.getMain()
  return win ? dialog.showMessageBox(win, box) : dialog.showMessageBox(box)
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
  stopsAsked += 1
  return supervisor ? supervisor.stop() : Promise.resolve()
}

function killLeftovers(options) {
  if (supervisor) supervisor.killLeftoversSync(options)
}

const killLeftoversAtExit = () => killLeftovers({ atExit: true })

/** The one place that creates the API's supervisor and waits until it is healthy. */
async function spawnApi({ restored = false } = {}) {
  const api = new ApiSupervisor({
    imageDir: apiImageDir(),
    paths,
    token: crypto.randomBytes(32).toString('hex'),
    log,
    restored,
  })
  supervisor = api
  try {
    api.start()
    await api.waitHealthy()
  } catch (error) {
    if (api.refusedByDataLock()) error.code = 'DATA_IN_USE'
    throw error
  }
}

/** The copy of the data folder made before an update migrates it. */
function copyBeforeUpdate(oldVersion) {
  return coldBackup({
    pgdata: paths.pgdata,
    backupsDir: paths.backupsDir,
    oldVersion,
    keep: config.BACKUPS_KEPT,
    log,
  })
}

/** The start of the API for the restore: of the restored data, or of the data of before. */
async function startApi({ restored }) {
  const asked = stopsAsked
  const version = app.getVersion()
  if (!restored) {
    const { lastRunVersion } = readState(paths.stateFile)
    if (decideStartup(lastRunVersion, version) === 'upgrade' && fs.existsSync(paths.pgdata)) {
      await copyBeforeUpdate(lastRunVersion)
    }
  }
  if (shuttingDown || asked !== stopsAsked) throw new Error('the API was stopped before it was spawned')
  await spawnApi({ restored })
  if (!restored) writeState(paths.stateFile, { lastRunVersion: version }) // only after a healthy start
}

/** The stop of the API for the restore: nothing else happens until the data lock is free. */
async function stopApiAndRelease() {
  await stopApi()
  waitForDataLock(paths.pgdata)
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
  restoreRun = createRestoreRun({
    paths,
    appVersion: version,
    profileDir,
    log,
    api: { start: startApi, stop: stopApiAndRelease },
    session: session.defaultSession,
    ui: { closeMain: windows.closeMain, openMain, showBox, showError },
  })

  // 1. Downgrade guard: an older build must not open data a newer one has migrated.
  const found = guardVersion(version)
  if (!found) return

  // A restore that was interrupted is ended before anything else looks at the data.
  const release = operation.begin()
  let recovered
  try {
    recovered = await restoreRun.recover()
  } finally {
    release?.()
  }
  if (shuttingDown) return
  if (!recovered.apiMayStart) return refuse(`RESTORE NOT OVER text=${recovered.text}`, recovered.message)
  // The recovery may have put the version of before back.
  const current = guardVersion(version, found.verdict)
  if (!current) return
  const { verdict, lastRunVersion } = current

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
    () => startData({ version, verdict, lastRunVersion, started, recovered }),
  )
}

/**
 * What shell-state.json says of this start, or null when the start was refused. The verdict is
 * logged unless it is `logged`.
 */
function guardVersion(version, logged) {
  let state
  try {
    state = readState(paths.stateFile)
  } catch (error) {
    // Which version ran last is not known: nothing of the data folder is touched.
    refuse(`STATE NOT READ ${error.message}`, messages.startFailed(paths.logsDir))
    return null
  }
  const { lastRunVersion } = state
  const verdict = decideStartup(lastRunVersion, version)
  if (verdict !== logged) log(`STARTUP verdict=${verdict} lastRunVersion=${lastRunVersion ?? 'none'}`)
  if (verdict === 'downgrade') {
    refuse(
      `DOWNGRADE REFUSED running=${version} lastRunVersion=${lastRunVersion}`,
      messages.downgrade(version, lastRunVersion),
    )
    return null
  }
  return { verdict, lastRunVersion }
}

/** The rest of the start: everything that touches the data, then the window. */
async function startData({ version, verdict, lastRunVersion, started, recovered }) {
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
      await copyBeforeUpdate(lastRunVersion)
    } catch (error) {
      const text = error.code === 'DATA_IN_USE' ? messages.dataInUse : messages.backupFailed(paths.logsDir)
      return refuse(`BACKUP FAILED ${error.message}`, text)
    }
  }

  // 5. The API (and, inside it, PostgreSQL). Not if the user already closed the app.
  if (shuttingDown) return
  try {
    await spawnApi()
  } catch (error) {
    if (shuttingDown) return
    log(`API START FAILED ${error.message}`)
    showError(startFailureText(error, recovered))
    return stopApi()
  }
  if (shuttingDown) return

  writeState(paths.stateFile, { lastRunVersion: version }) // only after a healthy start
  log(`API HEALTHY version=${version} ms=${Date.now() - started}`)

  if ((await openMain(started)) && recovered.message) await tellRecovery(recovered.message)
}

function startFailureText(error, recovered) {
  if (error.code === 'DATA_IN_USE') return messages.dataInUse
  // The data of before, just put back by the recovery, do not open.
  return recovered.text === 'T11' ? restoreRun.cannotOpen() : messages.startFailed(paths.logsDir)
}

/** The result of the recovery, over the app window. It counts as seen once the box is closed. */
async function tellRecovery(message) {
  const release = operation.begin()
  try {
    await showBox(message)
    await restoreRun.acknowledge()
  } finally {
    release?.()
  }
}

/**
 * The app window: at the end of the start, and again for a flow that closed it (windows.closeMain).
 * From here on the end of the API is a crash. Resolves true when the window is shown, false when it
 * could not open.
 */
function openMain(started = Date.now()) {
  if (supervisor) {
    supervisor.onUnexpectedExit = () => {
      killLeftovers()
      refuse('API CRASHED while the app was open', messages.crashed(paths.logsDir))
    }
    if (supervisor.exited) {
      supervisor.onUnexpectedExit()
      return Promise.resolve(false)
    }
  }
  const version = app.getVersion()
  return new Promise((resolve) => {
    windows.showMain({
      preload: hasFlows() ? path.join(__dirname, 'preload.js') : undefined,
      onShown: () => {
        log(`MAIN WINDOW OPEN version=${version} ms=${Date.now() - started}`)
        shownMain = windows.getMain()
        if (hasFlows()) rebuildMenu() // a flow may have ended before there was a window for it
        updater.init()
        updater.scheduleAutoCheck()
        resolve(true)
      },
      onLoadFailed: (error) => {
        log(`MAIN WINDOW LOAD FAILED ${error.message}`)
        showError(messages.loadFailed(paths.logsDir))
        resolve(false)
      },
    })
    windows.getMain().once('closed', () => resolve(false)) // closed before it was ever shown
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
  app.on('will-quit', killLeftoversAtExit)
  process.on('exit', killLeftoversAtExit)
  process.on('uncaughtException', fatal)
  process.on('unhandledRejection', (reason) => log(`UNHANDLED REJECTION ${reason && reason.stack ? reason.stack : reason}`))
  app.whenReady().then(start).catch(fatal)
}

if (app.requestSingleInstanceLock()) {
  run()
} else {
  app.exit(0) // a second launch ends at once; the first window is focused by 'second-instance'
}

module.exports = { flows, openMain, restoreRun: () => restoreRun }
