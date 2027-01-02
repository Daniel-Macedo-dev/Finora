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
const { stopPostgresFromPidFile, waitForDataLock } = require('./processes')
const { createRestoreFlow } = require('./restoreFlow')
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
const REOPEN_LIMIT_MS = 60_000 // for the first paint of the app window that a flow opens again

// The one place that receives the backup copy and the restore, before `start` runs. Each is a
// function whose promise settles when its operation is over (its result closed, or cancelled);
// `restore` gets { startDir }. Nothing of them is offered until both are here.
const flows = { backup: null, restore: null }
const appEnding = () => shuttingDown || errorShown
flows.backup = createBackupFlow({
  paths,
  log,
  openMain,
  stop: stopApi,
  restart: restartApi,
  over: appEnding,
  dataInUse: () => showError(messages.dataInUse),
})
flows.restore = createRestoreFlow({ paths, log, restoreRun: () => restoreRun, over: appEnding })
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

/**
 * The one way the API is started. Nobody else's data: PostgreSQL is checked before every spawn, then
 * `beforeSpawn` runs, and a stop asked meanwhile cancels the start. Resolves once the API is healthy;
 * rejects with code 'DATA_IN_USE' when another process has the data.
 */
async function spawnApi({ restored = false, beforeSpawn } = {}) {
  const asked = stopsAsked
  // Stop here while another Finora holds the folder. A PostgreSQL left behind by a force-closed
  // Finora is stopped now, or the API could not start over it.
  const postgres = stopPostgresFromPidFile(paths.pgdata, log)
  if (postgres.state === 'in-use' || postgres.state === 'failed') {
    log(`DATA IN USE pid=${postgres.pid ?? 'none'} postgres=${postgres.state}`)
    throw Object.assign(new Error('the data is in use'), { code: 'DATA_IN_USE' })
  }
  if (postgres.state === 'killed') log(`ORPHAN POSTGRES STOPPED pid=${postgres.pid}`)
  await beforeSpawn?.()
  if (shuttingDown || asked !== stopsAsked) throw new Error('the API was stopped before it was spawned')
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

/** An update over existing data: cold copy first (the API is not running yet). */
async function copyBeforeUpdate(verdict, oldVersion) {
  if (verdict !== 'upgrade' || !fs.existsSync(paths.pgdata)) return
  await coldBackup({
    pgdata: paths.pgdata,
    backupsDir: paths.backupsDir,
    oldVersion,
    keep: config.BACKUPS_KEPT,
    log,
  })
}

/**
 * The API for the app to use: at the start, and again for a flow that stopped it. False when it is
 * not running: the reason is on screen, or the app is closing.
 */
async function startForApp({ beforeSpawn, failureText = startFailureText } = {}) {
  try {
    await spawnApi({ beforeSpawn })
  } catch (error) {
    if (shuttingDown) return false
    log(`API START FAILED ${error.message}`)
    showError(failureText(error))
    await stopApi()
    return false
  }
  return !shuttingDown
}

function startFailureText(error) {
  return error.code === 'DATA_IN_USE' ? messages.dataInUse : messages.startFailed(paths.logsDir)
}

/** The start of the API for the restore: of the restored data, or of the data of before. */
async function startApi({ restored }) {
  const version = app.getVersion()
  const beforeSpawn = async () => {
    if (restored) return
    const { lastRunVersion } = readState(paths.stateFile)
    await copyBeforeUpdate(decideStartup(lastRunVersion, version), lastRunVersion)
  }
  await spawnApi({ restored, beforeSpawn })
  if (!restored) writeState(paths.stateFile, { lastRunVersion: version }) // only after a healthy start
}

/** The one crash watch: from here on the end of the API is a crash. False when it already ended. */
function watchApi() {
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
  if (!(await startForApp())) return false
  log(`API HEALTHY again ms=${Date.now() - started}`)
  return watchApi()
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
    // The result of a restore never stands beside the progress window. It closes only here, with
    // the app window up: with no window at all the app would quit.
    ui: { closeMain: windows.closeMain, openMain, showBox: (text) => (windows.closeProgress(), showBox(text)), showError },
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
  const running = await startForApp({
    // 4. The cold copy of an update.
    beforeSpawn: async () => {
      try {
        await copyBeforeUpdate(verdict, lastRunVersion)
      } catch (error) {
        log(`BACKUP FAILED ${error.message}`)
        error.shown = error.code === 'DATA_IN_USE' ? messages.dataInUse : messages.backupFailed(paths.logsDir)
        throw error
      }
    },
    failureText: (error) => {
      if (error.shown) return error.shown
      // The data of before, just put back by the recovery, do not open (T14).
      const putBack = recovered.text === 'T11' && error.code !== 'DATA_IN_USE'
      return putBack ? restoreRun.cannotOpen() : startFailureText(error)
    },
  })
  if (!running) return

  writeState(paths.stateFile, { lastRunVersion: version }) // only after a healthy start
  log(`API HEALTHY version=${version} ms=${Date.now() - started}`)

  await restoreRun.endSession(recovered) // after an interrupted restore that did not happen
  if (shuttingDown) return // a quit asked meanwhile
  if ((await openMain(started)) && recovered.message) await tellRecovery(recovered.message)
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
 * Resolves to true once it is shown, false when it could not open: it failed to load, was closed
 * before that, the API had already ended or, for a flow, it did not paint within the limit.
 */
function openMain(started = Date.now()) {
  if (supervisor && !watchApi()) return Promise.resolve(false)
  const version = app.getVersion()
  let limit
  let settle
  const shown = new Promise((resolve) => {
    settle = (opened) => {
      clearTimeout(limit)
      resolve(opened)
    }
  })
  let painted = false
  let failed = false // one load is told as failed only once
  const onLoadFailed = (error) => {
    if (failed) return
    failed = true
    log(`MAIN WINDOW LOAD FAILED ${error.message}`)
    showError(messages.loadFailed(paths.logsDir))
    settle(false)
  }
  // Under a progress window a copy or a restore is waiting, and nothing can be closed meanwhile.
  if (windows.hasProgress()) {
    limit = setTimeout(() => {
      const late = new Error(`the page did not paint in ${REOPEN_LIMIT_MS} ms`)
      if (!errorShown && !shuttingDown) onLoadFailed(late) // no second error window
      windows.closeMain() // a page that never painted may not answer close(), and keep the app running
      settle(false)
    }, REOPEN_LIMIT_MS)
  }
  windows.showMain({
    preload: hasFlows() ? path.join(__dirname, 'preload.js') : undefined,
    onShown: () => {
      painted = true
      log(`MAIN WINDOW OPEN version=${version} ms=${Date.now() - started}`)
      shownMain = windows.getMain()
      if (hasFlows()) rebuildMenu() // a flow may have ended before there was a window for it
      updater.init()
      updater.scheduleAutoCheck()
      settle(true)
    },
    onLoadFailed,
  })
  const win = windows.getMain()
  win?.once('closed', () => settle(false))
  // A page whose process ends before the first paint never paints: nothing else would settle.
  win?.webContents.once('render-process-gone', (_event, { reason }) => {
    if (!painted && !errorShown && !shuttingDown) onLoadFailed(new Error(`the page's process ended: ${reason}`))
  })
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
