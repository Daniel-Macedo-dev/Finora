'use strict'

// Loads src/main.js with a stand-in for Electron, the network and the API
// process: what the shell does at start-up, without opening or binding anything.

const test = require('node:test')
const assert = require('node:assert/strict')
const childProcess = require('node:child_process')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const http = require('node:http')
const Module = require('node:module')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

const { createdAtText } = require('../src/backupFormat')
const { readRecord, writeRecord } = require('../src/restoreRecord')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-main-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const PG_BIN = 'C:\\Temp\\embedded-pg\\PG-0123\\bin'
const STARTED = 1_800_000_000 // the second the pretend postmaster started

/**
 * The processes and the data lock of a pretend Windows. tasklist, taskkill, the
 * process list, pg_ctl, process.kill and the read of epg-lock answer from here, so
 * no test can signal a real process. `lock` is 'free', 'held' or 'unknown'; with
 * `releaseIn` set, the lock is released only after that many more reads, as after
 * killing its holder. `parents` gives the parent pid of a process (1 if absent).
 */
function fakeWindows({ lock = 'free', processes = [], parents = [], unkillable = [] } = {}) {
  return {
    lock,
    releaseIn: null,
    processes: new Map(processes),
    parents: new Map(parents),
    unkillable: new Set(unkillable),
    actions: [], // in order: 'pg_ctl stop', 'taskkill <pid>', 'api spawn'
    onKill: null,
    readLock() {
      if (this.releaseIn !== null && this.releaseIn-- === 0) this.lock = 'free'
      return this.lock
    },
  }
}

function installFakeWindows(t, machine) {
  t.mock.method(childProcess, 'spawnSync', (file, args, options) => {
    const tool = path.basename(file).toLowerCase()
    const databases = [...machine.processes].filter(([, image]) => image === 'postgres.exe').map(([pid]) => pid)
    if (tool === 'powershell.exe') {
      // A process with a parent given was created after it.
      const lines = databases.map((pid) => {
        const created = machine.parents.has(pid) ? STARTED + 1 : STARTED
        return `${pid}|${machine.parents.get(pid) ?? 1}|${created}|${PG_BIN}\\postgres.exe`
      })
      return { status: 0, stdout: [...lines, 'END', ''].join('\r\n') }
    }
    if (tool === 'pg_ctl.exe') {
      const pgdata = path.join(process.env.FINORA_DESKTOP_DATA_DIR, 'pgdata')
      assert.equal(file, `${PG_BIN}\\pg_ctl.exe`)
      assert.deepEqual(args, ['stop', '-D', pgdata, '-m', 'fast', '-w', '-t', '10'])
      assert.equal(options.stdio, 'ignore')
      assert.equal(options.windowsHide, true)
      assert.ok(options.timeout > 10_000, 'gives up only after pg_ctl itself would')
      machine.actions.push('pg_ctl stop')
      if (databases.some((pid) => machine.unkillable.has(pid))) return { status: 1 }
      for (const pid of databases) machine.processes.delete(pid)
      fs.rmSync(path.join(pgdata, 'postmaster.pid'), { force: true })
      return { status: 0 }
    }
    if (tool === 'tasklist.exe') {
      const pid = Number(args[1].split(' ').at(-1))
      const image = machine.processes.get(pid)
      return { status: 0, stdout: image ? `"${image}","${pid}","Console","1","1 K"\r\n` : 'INFO: No tasks.\r\n' }
    }
    assert.equal(tool, 'taskkill.exe')
    const pid = Number(args[1])
    machine.actions.push(`taskkill ${pid}`)
    if (machine.unkillable.has(pid)) return { status: 1 }
    machine.processes.delete(pid)
    machine.onKill?.(pid)
    return { status: 0 }
  })
  t.mock.method(process, 'kill', (pid, signal) => {
    assert.equal(signal, 0, 'a test never signals a real process')
    if (machine.processes.has(pid)) return true
    throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
  })
  const { openSync, readSync } = fs
  const lockFiles = new Set()
  t.mock.method(fs, 'openSync', (file, ...rest) => {
    const fd = openSync(file, ...rest)
    if (path.basename(String(file)) === 'epg-lock') lockFiles.add(fd)
    else lockFiles.delete(fd)
    return fd
  })
  t.mock.method(fs, 'readSync', (fd, ...rest) => {
    const state = lockFiles.has(fd) ? machine.readLock() : 'free'
    if (state === 'free') return readSync(fd, ...rest)
    const code = state === 'held' ? 'EBUSY' : 'EIO'
    throw Object.assign(new Error(code), { code })
  })
}

/**
 * Starts main.js. `refuse` maps a port to the error code its bind gets; every
 * other port binds. `api` makes the API fail to start: it writes `api.output` to
 * its api.log handle, then exits (unless `api.exits` is false: it stays up, never
 * healthy). `api.onSpawn` gets the way to close the app. `api` may also be a
 * function of each launch's environment that gives one of these, or null. `dir`
 * reuses a data folder, as a later launch does. With `eraseFails` the window's
 * profile cannot be erased; `erasing` runs while it is being erased, with the way
 * to close the app. Resolves once the shell reached its last step: the app window,
 * the error window or the quit. `given` is what main.js handed to the restore.
 */
async function startShell(
  t,
  {
    refuse = {},
    api = null,
    dir = tempDir(t),
    machine = fakeWindows(),
    flows = null,
    updates = null,
    eraseFails = false,
    erasing = null,
  } = {},
) {
  installFakeWindows(t, machine)
  fs.writeFileSync(path.join(dir, 'FinoraApi.exe'), '')
  // With `updates` (a stand-in for electron-updater) the app is an installed one, whose API is beside it.
  if (updates) {
    const resources = path.join(dir, 'resources')
    fs.mkdirSync(path.join(resources, 'api', 'FinoraApi'), { recursive: true })
    fs.writeFileSync(path.join(resources, 'api', 'FinoraApi', 'FinoraApi.exe'), '')
    const before = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
    Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true })
    t.after(() => {
      if (before) Object.defineProperty(process, 'resourcesPath', before)
      else delete process.resourcesPath
    })
  }
  for (const [name, value] of Object.entries({ FINORA_DESKTOP_DATA_DIR: dir, FINORA_API_IMAGE_DIR: dir })) {
    const before = process.env[name]
    process.env[name] = value
    t.after(() => {
      if (before === undefined) delete process.env[name]
      else process.env[name] = before
    })
  }

  const events = [] // in order: 'switch <name> <value>', 'ready'
  const probed = []
  const requested = []
  const loaded = []
  const spawned = []
  let finished
  const done = new Promise((resolve) => {
    finished = resolve
  })

  const opened = [] // every window, in the order of creation
  const menus = []
  const boxes = []
  const userData = []
  const timeline = [] // 'erased <what>', 'app page'
  const erase = (name) => async () => {
    await new Promise((resolve) => setImmediate(resolve))
    await erasing?.(close)
    if (eraseFails) throw new Error('the profile is busy')
    timeline.push(`erased ${name}`)
  }
  const ipcMain = new EventEmitter()
  const order = [] // the windows, boxes and requests of a flow, in order
  const hooks = {} // what a test does at a step: appWindow(window), shutdown(exit), removeCookie(); `version`
  const places = {} // what app.getPath gives for a name, or a function that gives it; `dir` for the others
  const answers = [] // of the message boxes, in order (0 by default); a function is asked for its answer
  const choices = [] // of the save windows, in order (cancelled by default)
  const saves = [] // every save window
  const picks = [] // of the open windows, in order: a file, or a function that answers (cancelled by default)
  const opens = [] // every open window
  const cookies = [] // every cookie removed, as [url, name]
  const cleared = [] // every storage cleared
  const shutdowns = [] // every request to stop the API
  let behaviour = api
  const kindOf = (url) => {
    if (!url.startsWith('data:')) return 'app window'
    const text = decodeURIComponent(url)
    if (text.includes('<h1>')) return 'error window'
    return /cópia|Conferindo/.test(text) ? 'progress' : 'loading'
  }
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.options = options
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {} })
      opened.push(this)
    }
    static getAllWindows() {
      return []
    }
    removeMenu() {}
    close() {}
    destroy() {
      this.destroyed = true
      order.push(`closed ${kindOf(this.url)}`)
      this.emit('closed')
    }
    hide() {}
    show() {}
    isDestroyed() {
      return this.destroyed === true
    }
    loadURL(url) {
      this.url = url
      loaded.push(url)
      const kind = kindOf(url)
      order.push(kind)
      if (url === APP_URL) timeline.push('app page')
      if (kind === 'app window') hooks.appWindow?.(this)
      if (kind === 'app window' || kind === 'error window') finished()
      return Promise.resolve()
    }
  }
  const handlers = {}
  let onQuit = () => {}
  /** Closes the app as the user does; resolves when the shell lets the quit through. */
  const close = () =>
    new Promise((resolve) => {
      onQuit = resolve
      handlers['before-quit']({ preventDefault: () => {} })
    })
  const app = {
    isPackaged: updates !== null,
    setName: () => {},
    setAppUserModelId: () => {},
    setPath: (name, value) => userData.push([name, value]),
    getPath: (name) => {
      const place = places[name] ?? dir
      return typeof place === 'function' ? place() : place
    },
    getVersion: () => hooks.version ?? '1.0.0',
    commandLine: { appendSwitch: (name, value) => events.push(`switch ${name} ${value}`) },
    requestSingleInstanceLock: () => true,
    on: (name, handler) => {
      handlers[name] = handler
    },
    whenReady: () =>
      Promise.resolve().then(() => {
        events.push('ready')
      }),
    exit: () => finished(),
    quit: () => {
      onQuit()
      finished()
    },
  }
  const electron = {
    app,
    BrowserWindow,
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu: (menu) => menus.push(menu) },
    session: {
      defaultSession: {
        setPermissionRequestHandler: () => {},
        setPermissionCheckHandler: () => {},
        // With options it is the web cache of an update; without, the restore erasing everything.
        clearStorageData: async (options) => {
          cleared.push(options)
          if (!options) await erase('storage')()
        },
        clearCache: erase('cache'),
        clearAuthCache: erase('auth'),
        clearCodeCaches: erase('code'),
        flushStorageData: () => {},
        cookies: {
          flushStore: () => Promise.resolve(),
          remove: async (url, name) => {
            await new Promise((resolve) => setImmediate(resolve)) // done only if it is awaited
            order.push('cookie removed')
            cookies.push([url, name])
            await hooks.removeCookie?.()
          },
        },
      },
    },
    shell: {},
    dialog: {
      showMessageBox: async (...args) => {
        const box = { window: args.length > 1 ? args[0] : null, ...args.at(-1) }
        boxes.push(box)
        order.push(`box ${box.message.split('\n')[0]}`)
        const answer = answers.shift() ?? 0 // the first button: "yes" to the updater
        return { response: typeof answer === 'function' ? await answer() : answer }
      },
      showSaveDialog: async (window, options) => {
        saves.push({ window, ...options })
        order.push('save window')
        const choice = choices.shift() ?? { canceled: true, filePath: '' }
        if (typeof choice === 'function') return choice()
        return typeof choice === 'string' ? { canceled: false, filePath: choice } : choice
      },
      showOpenDialog: async (window, options) => {
        opens.push({ window, ...options })
        order.push('open window')
        const pick = picks.shift() ?? { canceled: true, filePaths: [] }
        if (typeof pick === 'function') return pick()
        return typeof pick === 'string' ? { canceled: false, filePaths: [pick] } : pick
      },
    },
    ipcMain,
    nativeTheme: { shouldUseDarkColors: false },
  }
  // The page's side of the bridge: what it sends reaches main as coming from `page.sender`.
  const page = { globals: {}, sender: null }
  electron.contextBridge = { exposeInMainWorld: (name, api) => (page.globals[name] = api) }
  electron.ipcRenderer = { send: (channel, ...args) => ipcMain.emit(channel, page.sender, ...args) }

  const stands = { electron }
  if (updates) {
    stands['electron-updater'] = { autoUpdater: updates }
    stands['./updateGate'] = {
      configureAutoUpdater: () => {},
      createUpdateGate: () => ({ prepare: async () => true, reset: () => {}, consumeInstallerRefusal: () => null }),
      resolvePublicKeys: () => ['key'],
      signatureUrlFor: (url) => url,
    }
  }
  const given = {}
  const load = Module._load
  t.mock.method(Module, '_load', function (request, ...rest) {
    if (Object.hasOwn(stands, request)) return stands[request]
    const loaded = load.call(this, request, ...rest)
    if (request !== './restoreRun') return loaded
    // The real restore; what it was handed is also kept for the test.
    return { createRestoreRun: (parts) => loaded.createRestoreRun(Object.assign(given, parts)) }
  })
  t.mock.method(net, 'createServer', () => {
    const server = new EventEmitter()
    server.listen = (port, host, onListening) => {
      probed.push(`${host}:${port}`)
      const code = refuse[port]
      process.nextTick(() =>
        code ? server.emit('error', Object.assign(new Error(`listen ${code}`), { code })) : onListening(),
      )
    }
    server.close = (onClosed) => onClosed()
    return server
  })
  let child
  let launched = null // how the last launch of the API behaves
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    spawned.push(options.env)
    machine.actions.push('api spawn')
    order.push('api spawn')
    const own = (child = Object.assign(new EventEmitter(), { pid: 4242 }))
    launched = typeof behaviour === 'function' ? behaviour(options.env) : behaviour
    if (launched) {
      const { output, onSpawn, exits, beforeExit } = launched
      fs.writeSync(options.stdio[1], output)
      onSpawn?.({ close, exit: () => own.emit('exit', 1, null) })
      if (exits !== false) {
        process.nextTick(() => {
          beforeExit?.()
          own.emit('exit', 1, null)
        })
      }
    }
    return own
  })
  t.mock.method(http, 'get', (url, options, onResponse) => {
    requested.push(String(url))
    process.nextTick(() => onResponse({ statusCode: launched ? 503 : 204, resume: () => {} }))
    return new EventEmitter()
  })
  // The shutdown request to an API that stayed up: it answers and exits, so it is never tree-killed.
  // With `api.deaf` the API is not listening yet and the request fails.
  t.mock.method(http, 'request', (url, options, onResponse) => {
    const request = new EventEmitter()
    request.end = () => {
      if (launched?.deaf) return request.emit('error', new Error('connect ECONNREFUSED'))
      shutdowns.push({ url, method: options.method, token: options.headers['X-Finora-Shell-Token'] })
      order.push('shutdown request')
      const own = child
      const exit = () => {
        machine.lock = 'free' // the API is gone, so is its lock
        order.push('api exit')
        own.emit('exit', 0, null)
      }
      if (hooks.shutdown) hooks.shutdown(exit)
      else exit()
      onResponse({ statusCode: 202, resume: () => {} })
    }
    return request
  })

  // main.js hooks the process when it loads; those handlers must not outlive the test.
  const onProcess = t.mock.method(process, 'on', () => process)
  const source = path.resolve(__dirname, '..', 'src') + path.sep
  for (const key of Object.keys(require.cache)) if (key.startsWith(source)) delete require.cache[key]
  const main = require('../src/main')
  const onExit = onProcess.mock.calls.find((call) => call.arguments[0] === 'exit').arguments[1]
  onProcess.mock.restore()
  if (flows) Object.assign(main.flows, flows) // before ready, as the change that brings them does
  // The retries of a read that fails move this clock instead of waiting.
  const clock = { waited: 0 }
  Object.assign(require('../src/state').blockingClock, {
    now: () => clock.waited,
    sleep: (ms) => {
      clock.waited += ms
    },
  })
  // Read at call time by the supervisor: do not wait the real times.
  const config = require('../src/config')
  config.STOP_TIMEOUT_MS = 1
  if (api?.exits === false) {
    Object.assign(config, { HEALTH_TIMEOUT_MS: api.healthTimeoutMs ?? 0, HEALTH_POLL_MS: 5 })
  }

  await done
  await new Promise((resolve) => setImmediate(resolve))
  const apiExits = () => child.emit('exit', 1, null)
  const mainWindow = opened.find((window) => window.url === APP_URL)
  /** What the app window's page finds in window.finoraDesktop: Electron runs the preload it was given. */
  const loadPage = () => {
    const preload = mainWindow.options.webPreferences.preload
    if (!preload) return undefined
    page.sender = { sender: mainWindow.webContents, senderFrame: { url: `${APP_URL}/configuracoes`, parent: null } }
    delete require.cache[preload]
    require(preload)
    return page.globals.finoraDesktop
  }
  /** What runs once the quit was let through. */
  const quit = () => {
    handlers['will-quit']()
    onExit()
  }
  return {
    ...{ events, probed, requested, loaded, spawned, machine, close, apiExits, clock, quit },
    ...{ opened, menus, boxes, userData, ipcMain, mainWindow, loadPage, dir, main, timeline },
    ...{ order, hooks, places, answers, choices, saves, picks, opens, cookies, cleared, shutdowns, given },
    setApi: (next) => (behaviour = next),
  }
}

/** Fails the first `times` reads of the files of this name with `code`. */
function failReads(t, name, code, times = Infinity) {
  const { readFileSync } = fs
  let left = times
  return t.mock.method(fs, 'readFileSync', (file, ...rest) => {
    if (path.basename(String(file)) === name && left > 0) {
      left -= 1
      throw Object.assign(new Error(code), { code })
    }
    return readFileSync(file, ...rest)
  })
}

/** Every file of a data folder but the logs, with its content. */
const dataFiles = (dir) =>
  fs
    .readdirSync(dir, { recursive: true })
    .filter((name) => name !== 'logs' && !name.startsWith(`logs${path.sep}`) && name !== 'FinoraApi.exe')
    .sort()
    .map((name) => {
      const target = path.join(dir, name)
      return [name, fs.statSync(target).isDirectory() ? null : fs.readFileSync(target, 'utf8')]
    })

const errorText = (loaded) => decodeURIComponent(loaded.at(-1))

test('before ready, Chromium is told to reach the origin on the listen port', async (t) => {
  const { events } = await startShell(t)

  assert.deepEqual(events, ['switch host-resolver-rules MAP 127.0.0.1:57431 127.0.0.1:27431', 'ready'])
})

test('a 57431 that Windows reserved or another program holds does not matter: the app opens', async (t) => {
  for (const code of ['EACCES', 'EADDRINUSE']) {
    await t.test(code, async (t) => {
      const shell = await startShell(t, { refuse: { 57431: code } })

      assert.deepEqual(shell.probed, ['127.0.0.1:27431']) // 57431 is never probed
      assert.equal(shell.loaded.at(-1), 'http://127.0.0.1:57431') // the origin does not change
      assert.deepEqual(shell.requested, ['http://127.0.0.1:27431/api/auth/csrf'])
      assert.equal(shell.spawned.length, 1)
      assert.equal(shell.spawned[0].FINORA_DESKTOP_PORT, '27431')
      assert.equal(shell.spawned[0].FINORA_DESKTOP_ORIGIN_PORT, '57431')
    })
  }
})

test('a listen port in use shows "close the other program", and nothing else is tried', async (t) => {
  const shell = await startShell(t, { refuse: { 27431: 'EADDRINUSE' } })

  assert.match(errorText(shell.loaded), /porta 27431 já está em uso\. Feche o outro programa/)
  assert.deepEqual(shell.probed, ['127.0.0.1:27431'])
  assert.equal(shell.spawned.length, 0)
})

test('a listen port Windows refuses asks to restart the computer, and nothing else is tried', async (t) => {
  const shell = await startShell(t, { refuse: { 27431: 'EACCES' } })

  assert.match(errorText(shell.loaded), /porta 27431.*[Rr]einicie o computador/)
  assert.deepEqual(shell.probed, ['127.0.0.1:27431'])
  assert.equal(shell.spawned.length, 0)
})

// The embedded PostgreSQL library's own line, as the API leaves it in api.log.
const LOCK_LINE =
  'Caused by: java.lang.IllegalStateException: could not lock C:\\Users\\x\\AppData\\Local\\Finora\\pgdata\\epg-lock\r\n'
const OTHER_FAILURE = 'Caused by: java.lang.IllegalStateException: Flyway validation failed\r\n'
const DATA_IN_USE =
  'Outro processo do Finora ainda está usando os seus dados. Reinicie o computador e abra o Finora de novo. ' +
  'Seus dados não foram alterados.'
const START_FAILED = /O Finora não conseguiu iniciar\. Veja os registros em /

function assertStartFailed(shell) {
  assert.match(errorText(shell.loaded), START_FAILED)
  assert.doesNotMatch(errorText(shell.loaded), /Outro processo do Finora/)
}

/** A data folder whose api.log already has what older launches wrote. */
function dirWithApiLog(t, text) {
  const dir = tempDir(t)
  fs.mkdirSync(path.join(dir, 'logs'))
  fs.writeFileSync(path.join(dir, 'logs', 'api.log'), text)
  return dir
}

test('a start refused by the data lock says another process uses the data, and records no version', async (t) => {
  const dir = tempDir(t)
  const shell = await startShell(t, { dir, api: { output: LOCK_LINE } })

  assert.ok(errorText(shell.loaded).includes(DATA_IN_USE), errorText(shell.loaded))
  assert.equal(fs.existsSync(path.join(dir, 'shell-state.json')), false)
})

test('an upgrade refused by the data lock twice keeps one backup and the old version', async (t) => {
  const dir = tempDir(t)
  const stateFile = path.join(dir, 'shell-state.json')
  fs.writeFileSync(stateFile, JSON.stringify({ lastRunVersion: '0.9.0' }))
  fs.mkdirSync(path.join(dir, 'pgdata'))
  fs.writeFileSync(path.join(dir, 'pgdata', 'PG_VERSION'), '16')

  for (const launch of ['first', 'second']) {
    await t.test(launch, async (t) => {
      const shell = await startShell(t, { dir, api: { output: LOCK_LINE } })

      assert.ok(errorText(shell.loaded).includes(DATA_IN_USE), errorText(shell.loaded))
      assert.equal(fs.readdirSync(path.join(dir, 'backups')).length, 1)
      assert.deepEqual(JSON.parse(fs.readFileSync(stateFile, 'utf8')), { lastRunVersion: '0.9.0' })
    })
  }
})

test('the lock line is found in an api.log that was emptied for being too big', async (t) => {
  const dir = dirWithApiLog(t, 'x'.repeat(5 * 1024 * 1024 + 1))
  const shell = await startShell(t, { dir, api: { output: LOCK_LINE } })

  assert.ok(errorText(shell.loaded).includes(DATA_IN_USE), errorText(shell.loaded))
})

const APP_URL = 'http://127.0.0.1:57431'
const POSTGRES = 5555

/** What a PostgreSQL leaves in its data folder while it runs, and after a hard stop. */
function writePostmaster(dir) {
  fs.mkdirSync(path.join(dir, 'pgdata'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'pgdata', 'epg-lock'), '')
  fs.writeFileSync(path.join(dir, 'pgdata', 'postmaster.pid'), `${POSTGRES}\n${dir}\n${STARTED}\n`)
}

/** A data folder an earlier launch used: its database, and the version it recorded. */
function usedDataFolder(t, lastRunVersion = '1.0.0') {
  const dir = tempDir(t)
  writePostmaster(dir)
  fs.writeFileSync(path.join(dir, 'shell-state.json'), JSON.stringify({ lastRunVersion }))
  return dir
}

const withPostgres = (options) => fakeWindows({ processes: [[POSTGRES, 'postgres.exe']], ...options })
const recordedVersion = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'shell-state.json'), 'utf8')).lastRunVersion
const backupNames = (dir) => fs.readdirSync(path.join(dir, 'backups')).sort()

test('an orphan postgres of this folder is stopped before the API is spawned', async (t) => {
  for (const [name, lastRunVersion] of [['same version', '1.0.0'], ['upgrade', '0.9.0']]) {
    await t.test(name, async (t) => {
      const dir = usedDataFolder(t, lastRunVersion)
      const shell = await startShell(t, { dir, machine: withPostgres() })

      assert.deepEqual(shell.machine.actions, ['pg_ctl stop', 'api spawn'])
      assert.equal(shell.loaded.at(-1), APP_URL)
      assert.equal(recordedVersion(dir), '1.0.0')
      assert.match(fs.readFileSync(path.join(dir, 'logs', 'shell.log'), 'utf8'), /ORPHAN POSTGRES STOPPED pid=5555/)
    })
  }
})

test('a leftover of a dead postmaster is ended before the API is spawned', async (t) => {
  const machine = fakeWindows({ processes: [[5556, 'postgres.exe']], parents: [[5556, POSTGRES]] })
  const shell = await startShell(t, { dir: usedDataFolder(t), machine })

  assert.deepEqual(machine.actions, ['taskkill 5556', 'api spawn'])
  assert.equal(shell.loaded.at(-1), APP_URL)
})

test('while the data lock is held or unknown, nothing is killed, backed up or started', async (t) => {
  const oldBackups = [1, 2, 3, 4].map((day) => `pgdata-0.0.${day}-2026120${day}T100000`)
  oldBackups.push('pgdata-0.0.5-20261205T100000.partial')

  for (const lock of ['held', 'unknown']) {
    for (const [name, lastRunVersion] of [['same version', '1.0.0'], ['upgrade', '0.9.0']]) {
      await t.test(`${lock}, ${name}`, async (t) => {
        const dir = usedDataFolder(t, lastRunVersion)
        for (const backup of oldBackups) fs.mkdirSync(path.join(dir, 'backups', backup), { recursive: true })
        const shell = await startShell(t, { dir, machine: withPostgres({ lock }) })

        assert.ok(errorText(shell.loaded).includes(DATA_IN_USE), errorText(shell.loaded))
        assert.deepEqual(shell.machine.actions, [])
        assert.equal(shell.spawned.length, 0)
        assert.deepEqual(backupNames(dir), oldBackups)
        assert.equal(recordedVersion(dir), lastRunVersion)
      })
    }
  }
})

test('a lock taken just before the backup says the data is in use, not that the backup failed', async (t) => {
  const dir = usedDataFolder(t, '0.9.0')
  const machine = withPostgres()
  let reads = 0
  machine.processes.clear()
  machine.readLock = () => (reads++ === 0 ? 'free' : 'held')
  const shell = await startShell(t, { dir, machine })

  assert.ok(errorText(shell.loaded).includes(DATA_IN_USE), errorText(shell.loaded))
  assert.equal(shell.spawned.length, 0)
  assert.equal(fs.existsSync(path.join(dir, 'backups')), false)
  assert.equal(recordedVersion(dir), '0.9.0')
})

test('the cleanup after a refused start leaves the other Finora its postgres', async (t) => {
  for (const lock of ['held', 'unknown']) {
    await t.test(lock, async (t) => {
      const dir = tempDir(t)
      const machine = withPostgres()
      // The other Finora takes the folder between our check and our API's start.
      const onSpawn = () => {
        writePostmaster(dir)
        machine.lock = lock
      }
      const shell = await startShell(t, { dir, machine, api: { output: LOCK_LINE, onSpawn } })

      assert.ok(errorText(shell.loaded).includes(DATA_IN_USE), errorText(shell.loaded))
      assert.deepEqual(machine.actions, ['api spawn'])
    })
  }
})

test('a pid file naming a dead process or another program kills nothing, and the start goes on', async (t) => {
  for (const [name, processes] of [['dead pid', []], ['another program', [[POSTGRES, 'notepad.exe']]]]) {
    await t.test(name, async (t) => {
      const shell = await startShell(t, { dir: usedDataFolder(t), machine: fakeWindows({ processes }) })

      assert.deepEqual(shell.machine.actions, ['api spawn'])
      assert.equal(shell.loaded.at(-1), APP_URL)
    })
  }
})

test('a postgres that cannot be stopped stops the start before the API', async (t) => {
  for (const [name, lastRunVersion] of [['same version', '1.0.0'], ['upgrade', '0.9.0']]) {
    await t.test(name, async (t) => {
      const dir = usedDataFolder(t, lastRunVersion)
      const shell = await startShell(t, { dir, machine: withPostgres({ unkillable: [POSTGRES] }) })

      assert.ok(errorText(shell.loaded).includes(DATA_IN_USE), errorText(shell.loaded))
      assert.deepEqual(shell.machine.actions, ['pg_ctl stop', `taskkill ${POSTGRES}`])
      assert.equal(shell.spawned.length, 0)
      assert.equal(fs.existsSync(path.join(dir, 'backups')), false)
      assert.equal(recordedVersion(dir), lastRunVersion)
    })
  }
})

test('a shell-state.json that is busy for a moment is read before anything is decided', async (t) => {
  for (const code of ['EBUSY', 'EPERM']) {
    await t.test(`${code}, an update`, async (t) => {
      const dir = usedDataFolder(t, '0.9.0')
      failReads(t, 'shell-state.json', code, 1)
      const shell = await startShell(t, { dir, machine: withPostgres() })

      assert.equal(shell.loaded.at(-1), APP_URL)
      assert.match(fs.readFileSync(path.join(dir, 'logs', 'shell.log'), 'utf8'), /STARTUP verdict=upgrade/)
      assert.equal(backupNames(dir).length, 1)
      assert.match(backupNames(dir)[0], /^pgdata-0\.9\.0-/)
      assert.equal(recordedVersion(dir), '1.0.0')
    })

    await t.test(`${code}, an older Finora`, async (t) => {
      const dir = usedDataFolder(t, '2.0.0')
      failReads(t, 'shell-state.json', code, 1)
      const shell = await startShell(t, { dir, machine: withPostgres() })

      assert.match(fs.readFileSync(path.join(dir, 'logs', 'shell.log'), 'utf8'), /DOWNGRADE REFUSED/)
      assert.deepEqual(shell.machine.actions, [])
      assert.equal(recordedVersion(dir), '2.0.0')
    })
  }
})

test('a shell-state.json that cannot be read ends the start without touching the data', async (t) => {
  for (const code of ['EBUSY', 'EPERM']) {
    await t.test(code, async (t) => {
      const dir = usedDataFolder(t, '0.9.0')
      const before = dataFiles(dir)
      const reads = failReads(t, 'shell-state.json', code)
      const shell = await startShell(t, { dir, machine: withPostgres() })

      assertStartFailed(shell)
      assert.equal(shell.clock.waited, 10_000)
      await shell.close() // the quit handlers have no API and no PostgreSQL of ours to end
      assert.deepEqual(shell.machine.actions, [])
      assert.equal(shell.spawned.length, 0)
      reads.mock.restore()
      assert.deepEqual(dataFiles(dir), before)
    })
  }
})

/** The postgres our own API starts, with the data lock the API holds while it lives. */
function startOwnPostgres(dir, machine) {
  writePostmaster(dir)
  machine.processes.set(POSTGRES, 'postgres.exe')
  machine.lock = 'held'
}

test('normal closing stops a postgres the API left behind', async (t) => {
  const dir = tempDir(t)
  const shell = await startShell(t, { dir })
  startOwnPostgres(dir, shell.machine)

  await shell.close()

  assert.deepEqual(shell.machine.actions, ['api spawn', 'pg_ctl stop'])
})

test('an API that ends by itself has its postgres stopped', async (t) => {
  const dir = tempDir(t)
  const shell = await startShell(t, { dir })
  startOwnPostgres(dir, shell.machine)

  shell.machine.lock = 'free' // the API is gone, so is its lock
  shell.apiExits()

  assert.match(errorText(shell.loaded), /O Finora parou inesperadamente/)
  assert.deepEqual(shell.machine.actions, ['api spawn', 'pg_ctl stop'])
})

test('closing while still starting tree-kills our API, then stops its postgres once the lock is free', async (t) => {
  for (const [name, releaseIn, actions] of [
    ['the lock releases late', 5, ['api spawn', 'taskkill 4242', 'pg_ctl stop']],
    // Still held after the wait: the folder belongs to another API.
    ['the lock stays held', null, ['api spawn', 'taskkill 4242']],
  ]) {
    await t.test(name, async (t) => {
      const dir = tempDir(t)
      const machine = fakeWindows()
      const onSpawn = ({ close, exit }) => {
        startOwnPostgres(dir, machine)
        machine.onKill = (pid) => {
          if (pid !== 4242) return
          machine.releaseIn = releaseIn
          setImmediate(exit)
        }
        setImmediate(close)
      }
      const api = { output: '', exits: false, deaf: true, healthTimeoutMs: 60_000, onSpawn }
      const shell = await startShell(t, { dir, machine, api })

      assert.deepEqual(machine.actions, actions)
      assert.equal(shell.loaded.some((url) => decodeURIComponent(url).includes('<h1>')), false)
    })
  }
})

test('any other failed start keeps the general message', async (t) => {
  await t.test('the API exits for another reason', async (t) => {
    assertStartFailed(await startShell(t, { api: { output: OTHER_FAILURE } }))
  })

  await t.test('the lock line is from an older launch', async (t) => {
    const dir = dirWithApiLog(t, `registro antigo, com acentuação\r\n${LOCK_LINE}`)

    assertStartFailed(await startShell(t, { dir, api: { output: OTHER_FAILURE } }))
  })

  await t.test('the two halves are on different lines', async (t) => {
    const output = 'could not lock the table\r\nremoving epg-lock\r\n'

    assertStartFailed(await startShell(t, { api: { output } }))
  })

  await t.test('health timeout, the API still running', async (t) => {
    assertStartFailed(await startShell(t, { api: { output: LOCK_LINE, exits: false } }))
  })

  await t.test('api.log cannot be read', async (t) => {
    const dir = tempDir(t)
    const beforeExit = () => fs.rmSync(path.join(dir, 'logs', 'api.log'))

    assertStartFailed(await startShell(t, { dir, api: { output: LOCK_LINE, beforeExit } }))
  })
})

/* ---------- the copy and the restore: the ways in, one operation at a time ---------- */

const SECURE = { nodeIntegration: false, contextIsolation: true, sandbox: true }
const PRELOAD = path.resolve(__dirname, '..', 'src', 'preload.js')
const BACKUP_ITEM = 'Fazer cópia de segurança…'
const RESTORE_ITEM = 'Restaurar cópia de segurança…'
const BEFORE_ITEM = 'Restaurar os dados de antes…'
const CHECK_UPDATES = 'Verificar atualizações…'
const HELP_MENU = [CHECK_UPDATES, 'Abrir pasta de registros', 'separator', 'Finora 1.0.0']
const T18 = 'Já há uma cópia, uma restauração ou uma atualização em andamento. Espere terminar.'

const settle = () => new Promise((resolve) => setImmediate(resolve))

const submenu = (shell, at) => shell.menus.at(-1)[at].submenu
const labels = (shell, at = 0) => submenu(shell, at).map((item) => item.label ?? item.type)
const click = (shell, label) => {
  const item = shell.menus.at(-1).flatMap((menu) => menu.submenu).find((entry) => entry.label === label)
  assert.ok(item, `no menu entry "${label}"`)
  item.click()
}
const shellLog = (shell) => fs.readFileSync(path.join(shell.dir, 'logs', 'shell.log'), 'utf8').trim().split('\n')
const safetyDirOf = (dir) => path.join(dir, 'restore-safety')

function writeSafetyCopy(dir, name = 'Finora-antes-de-restaurar-2026-12-27-140500.finora') {
  fs.mkdirSync(safetyDirOf(dir), { recursive: true })
  fs.writeFileSync(path.join(safetyDirOf(dir), name), 'copy')
}

/** Two flows that record how they were started and stay running until the test ends them. */
function fakeFlows() {
  const calls = []
  const running = []
  const flow =
    (name) =>
    (...args) => {
      calls.push([name, ...args])
      return new Promise((resolve, reject) => running.push({ resolve, reject }))
    }
  return { calls, running, flows: { backup: flow('backup'), restore: flow('restore') } }
}

const WAYS_IN = {
  'page backup': (shell, page) => page.requestBackup(),
  'page restore': (shell, page) => page.requestRestore(),
  'menu backup': (shell) => click(shell, BACKUP_ITEM),
  'menu restore': (shell) => click(shell, RESTORE_ITEM),
  'menu data of before': (shell) => click(shell, BEFORE_ITEM),
}

test('main.js gives the place for the flows and openMain from the same require', async (t) => {
  const { main } = await startShell(t)

  assert.deepEqual(Object.keys(main), ['flows', 'openMain', 'restoreRun'])
  assert.deepEqual(Object.keys(main.flows), ['backup', 'restore'])
  assert.equal(typeof main.flows.backup, 'function')
  assert.equal(typeof main.flows.restore, 'function')
  assert.equal(typeof main.openMain, 'function')
  assert.equal(typeof main.restoreRun().run, 'function')
})

test('without both flows the menu, the windows and the page are as today', async (t) => {
  const { flows } = fakeFlows()
  for (const [name, given] of [
    ['no flow', { backup: null, restore: null }],
    ['only the copy', { backup: flows.backup, restore: null }],
    ['only the restore', { backup: null, restore: flows.restore }],
  ]) {
    await t.test(name, async (t) => {
      const dir = tempDir(t)
      writeSafetyCopy(dir)
      const shell = await startShell(t, { dir, flows: given })

      assert.deepEqual(labels(shell, 0), ['Sair'])
      assert.deepEqual(labels(shell, 1), HELP_MENU)
      assert.deepEqual(
        shell.opened.map((window) => window.options.webPreferences),
        [SECURE, SECURE],
      )
      assert.equal(shell.loadPage(), undefined)
      assert.deepEqual(shell.ipcMain.eventNames(), [])
      click(shell, CHECK_UPDATES)
      await settle()
      assert.deepEqual(
        shell.boxes.map((box) => box.message),
        ['As atualizações só funcionam no Finora instalado.'],
      )
    })
  }
})

test('with both flows the menu offers them, and only the app window gets the preload', async (t) => {
  const shell = await startShell(t, { flows: fakeFlows().flows })

  assert.deepEqual(labels(shell, 0), [BACKUP_ITEM, RESTORE_ITEM, 'separator', 'Sair'])
  assert.deepEqual(labels(shell, 1), HELP_MENU)
  const [loading, main] = shell.opened.map((window) => window.options.webPreferences)
  assert.deepEqual(loading, SECURE)
  assert.deepEqual(main, { ...SECURE, preload: PRELOAD })
  assert.deepEqual(Object.keys(shell.loadPage()), ['requestBackup', 'requestRestore'])
})

test('the error window never gets the preload', async (t) => {
  const shell = await startShell(t, { flows: fakeFlows().flows, refuse: { 27431: 'EADDRINUSE' } })

  assert.deepEqual(
    shell.opened.map((window) => window.options.webPreferences),
    [SECURE, SECURE],
  )
})

test('the window profile follows an overridden data folder', async (t) => {
  const shell = await startShell(t)

  assert.deepEqual(shell.userData, [['userData', path.join(shell.dir, 'profile')]])
})

test('"the data of before" is offered only while the safety folder holds a safety copy', async (t) => {
  const inSafety = (dir, name) => path.join(safetyDirOf(dir), name)
  for (const [name, fill, offered] of [
    ['no safety folder', () => {}, false],
    ['a safety copy', (dir) => writeSafetyCopy(dir), true],
    ['a copy being written', (dir) => writeSafetyCopy(dir, 'a.finora.partial'), false],
    ['a kept folder', (dir) => fs.mkdirSync(inSafety(dir, 'pgdata-2026-12-27-140500'), { recursive: true }), false],
    ['a folder named as a copy', (dir) => fs.mkdirSync(inSafety(dir, 'a.finora'), { recursive: true }), false],
    ['a safety folder that cannot be read', (dir) => fs.writeFileSync(safetyDirOf(dir), ''), false],
  ]) {
    await t.test(name, async (t) => {
      const dir = tempDir(t)
      fill(dir)
      const shell = await startShell(t, { dir, flows: fakeFlows().flows })

      assert.equal(shell.loaded.at(-1), APP_URL)
      assert.deepEqual(
        labels(shell),
        [BACKUP_ITEM, RESTORE_ITEM, ...(offered ? [BEFORE_ITEM] : []), 'separator', 'Sair'],
      )
    })
  }
})

test('each way in starts its flow once', async (t) => {
  for (const [way, call] of [
    ['page backup', () => ['backup']],
    ['page restore', () => ['restore', { startDir: undefined }]],
    ['menu backup', () => ['backup']],
    ['menu restore', () => ['restore', { startDir: undefined }]],
    ['menu data of before', (dir) => ['restore', { startDir: safetyDirOf(dir) }]],
  ]) {
    await t.test(way, async (t) => {
      const dir = tempDir(t)
      writeSafetyCopy(dir)
      const { calls, flows } = fakeFlows()
      const shell = await startShell(t, { dir, flows })

      WAYS_IN[way](shell, shell.loadPage())
      await settle()

      assert.deepEqual(calls, [call(dir)])
      assert.deepEqual(shell.boxes, [])
    })
  }
})

test('a request that is not the app page asking for one of the two does nothing and logs one line', async (t) => {
  const own = `${APP_URL}/configuracoes`
  const top = { url: own, parent: null }
  for (const [name, request] of [
    ['another window', { sender: {} }],
    ['a frame inside the page', { frame: { url: own, parent: top } }],
    ['no frame any more', { frame: null }],
    ['another address', { frame: { url: 'https://example.com/', parent: null } }],
    ['the shell own page', { frame: { url: 'data:text/html,x', parent: null } }],
    ['another name', { args: ['restoreBefore'] }],
    ['a name of every object', { args: ['toString'] }],
    ['no name', { args: [] }],
    ['extra content', { args: ['restore', { startDir: 'C:\\' }] }],
    ['an extra undefined', { args: ['backup', undefined] }],
  ]) {
    await t.test(name, async (t) => {
      const { calls, flows } = fakeFlows()
      const shell = await startShell(t, { flows })
      shell.loadPage()
      const [channel] = shell.ipcMain.eventNames()
      const { sender = shell.mainWindow.webContents, frame = top, args = ['backup'] } = request
      const before = shellLog(shell).length

      shell.ipcMain.emit(channel, { sender, senderFrame: frame }, ...args)
      await settle()

      assert.deepEqual(calls, [])
      assert.deepEqual(shell.boxes, [])
      const added = shellLog(shell).slice(before)
      assert.equal(added.length, 1, added.join('\n'))
      assert.match(added[0], /PAGE REQUEST REFUSED$/)
    })
  }
})

test('one operation at a time: copy and restore, in both directions, until the first is over', async (t) => {
  for (const first of ['page backup', 'menu restore']) {
    for (const second of ['menu backup', 'page restore', 'menu data of before']) {
      for (const end of ['resolve', 'reject']) {
        await t.test(`${first}, then ${second}; the first ends with ${end}`, async (t) => {
          const dir = tempDir(t)
          writeSafetyCopy(dir)
          const { calls, running, flows } = fakeFlows()
          const shell = await startShell(t, { dir, flows })
          const page = shell.loadPage()

          WAYS_IN[first](shell, page)
          WAYS_IN[second](shell, page)
          await settle()

          assert.equal(calls.length, 1)
          assert.deepEqual(shell.boxes, [{ window: shell.mainWindow, type: 'info', title: 'Finora', message: T18 }])

          running[0][end](new Error('cancelled'))
          await settle()
          WAYS_IN[second](shell, page)
          await settle()

          assert.equal(calls.length, 2)
          assert.equal(shell.boxes.length, 1)
        })
      }
    }
  }
})

test('a flow that fails frees the operation and logs one line', async (t) => {
  for (const [name, fail] of [
    ['rejects', () => Promise.reject(new Error('disk gone'))],
    [
      'throws at once',
      () => {
        throw new Error('disk gone')
      },
    ],
  ]) {
    await t.test(name, async (t) => {
      let started = 0
      const flows = { backup: () => ((started += 1), fail()), restore: fail }
      const shell = await startShell(t, { flows })
      const before = shellLog(shell).length

      click(shell, BACKUP_ITEM)
      await settle()
      click(shell, BACKUP_ITEM)
      await settle()

      assert.equal(started, 2)
      assert.deepEqual(shell.boxes, [])
      const added = shellLog(shell).slice(before)
      assert.equal(added.length, 2, added.join('\n'))
      for (const line of added) assert.match(line, /BACKUP FLOW FAILED disk gone$/)
    })
  }
})

// On Windows, Menu.setApplicationMenu puts the menu on every open window, also on one that removed
// its own: after the start it may only be set while the app window is the one up.

const WITH_BEFORE = [BACKUP_ITEM, RESTORE_ITEM, BEFORE_ITEM, 'separator', 'Sair']
const WITHOUT_BEFORE = [BACKUP_ITEM, RESTORE_ITEM, 'separator', 'Sair']
const failLoad = (shell) =>
  shell.mainWindow.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', APP_URL, true)
const errorUp = (shell) => assert.match(errorText(shell.loaded), /<h1>/)

test('a flow that ends after the error window replaced the others does not set the menu', async (t) => {
  for (const [name, replace] of [
    ['the API ends, the app window still closing', (shell) => shell.apiExits()],
    [
      'the API ends, the app window closed',
      (shell) => {
        shell.apiExits()
        shell.mainWindow.emit('closed')
      },
    ],
    ['the app window fails to load', failLoad],
  ]) {
    await t.test(name, async (t) => {
      const { running, flows } = fakeFlows()
      const shell = await startShell(t, { flows })
      shell.mainWindow.emit('ready-to-show')
      click(shell, BACKUP_ITEM)

      replace(shell)
      errorUp(shell)
      const set = shell.menus.length
      running[0].resolve()
      await settle()

      assert.equal(shell.menus.length, set)
    })
  }

  await t.test('a start refused before there is an app window', async (t) => {
    const { running, flows } = fakeFlows()
    const shell = await startShell(t, { flows, refuse: { 27431: 'EADDRINUSE' } })
    errorUp(shell)

    click(shell, BACKUP_ITEM)
    running[0].resolve()
    await settle()

    assert.equal(shell.menus.length, 1)
  })

  await t.test('the failed window reports ready afterwards, for the page Chromium puts there', async (t) => {
    const { running, flows } = fakeFlows()
    const shell = await startShell(t, { flows })
    click(shell, BACKUP_ITEM)

    failLoad(shell)
    shell.mainWindow.emit('ready-to-show')
    running[0].resolve()
    await settle()

    errorUp(shell)
    assert.equal(shell.menus.length, 1)
  })
})

test('a flow that ends with the app window up sets the menu, "the data of before" as the folder has it', async (t) => {
  const dir = tempDir(t)
  const { running, flows } = fakeFlows()
  const shell = await startShell(t, { dir, flows })
  shell.mainWindow.emit('ready-to-show')
  const set = shell.menus.length

  click(shell, RESTORE_ITEM)
  writeSafetyCopy(dir) // what a restore leaves
  running[0].resolve()
  await settle()

  assert.equal(shell.menus.length, set + 1)
  assert.deepEqual(labels(shell), WITH_BEFORE)

  click(shell, BEFORE_ITEM)
  fs.rmSync(safetyDirOf(dir), { recursive: true })
  running[1].resolve()
  await settle()

  assert.equal(shell.menus.length, set + 2)
  assert.deepEqual(labels(shell), WITHOUT_BEFORE)
})

test('a flow that ends before the app window is shown leaves the menu to its showing', async (t) => {
  const dir = tempDir(t)
  const { running, flows } = fakeFlows()
  const shell = await startShell(t, { dir, flows }) // the loading window is still the one up

  click(shell, RESTORE_ITEM)
  writeSafetyCopy(dir)
  running[0].resolve()
  await settle()

  assert.equal(shell.menus.length, 1)
  shell.mainWindow.emit('ready-to-show')
  assert.equal(shell.menus.length, 2)
  assert.deepEqual(labels(shell), WITH_BEFORE)
})

test('a flow that opens the app window again under its progress window sets the menu only when it ends', async (t) => {
  const dir = tempDir(t)
  const { running, flows } = fakeFlows()
  const shell = await startShell(t, { dir, flows })
  shell.mainWindow.emit('ready-to-show')
  click(shell, RESTORE_ITEM)
  const windows = require('../src/windows')
  windows.showProgress('Restaurando…')
  windows.closeMain()
  const set = shell.menus.length

  shell.main.openMain()
  const reopened = shell.opened.at(-1)
  reopened.emit('ready-to-show')

  assert.equal(shell.menus.length, set, 'Windows would put the menu on the progress window too')
  assert.deepEqual(reopened.options.webPreferences, { ...SECURE, preload: PRELOAD })

  writeSafetyCopy(dir)
  windows.closeProgress()
  running[0].resolve()
  await settle()

  assert.equal(shell.menus.length, set + 1)
  assert.deepEqual(labels(shell), WITH_BEFORE)
})

test('without both flows the menu is set exactly once', async (t) => {
  const { flows } = fakeFlows()
  for (const [name, given] of [
    ['no flow', { backup: null, restore: null }],
    ['only the copy', { backup: flows.backup, restore: null }],
    ['only the restore', { backup: null, restore: flows.restore }],
  ]) {
    await t.test(name, async (t) => {
      const shell = await startShell(t, { flows: given })

      shell.mainWindow.emit('ready-to-show')
      click(shell, CHECK_UPDATES)
      await settle()
      failLoad(shell)

      assert.equal(shell.menus.length, 1)
    })
  }
})

test('a manual check for updates while a flow runs says one is in progress', async (t) => {
  const shell = await startShell(t, { flows: fakeFlows().flows })

  click(shell, BACKUP_ITEM)
  click(shell, CHECK_UPDATES)
  await settle()

  assert.deepEqual(
    shell.boxes.map((box) => box.message),
    [T18],
  )
})

/** An electron-updater that finds 2.0.0; its download stays running until `download.reject`. */
function fakeUpdates() {
  const download = {}
  const updates = Object.assign(new EventEmitter(), {
    updateInfoAndProvider: {
      provider: { resolveFiles: () => [{ url: new URL('http://127.0.0.1/Finora-Setup-2.0.0.exe') }] },
    },
    checkForUpdates() {
      this.emit('update-available', { version: '2.0.0' })
      return Promise.resolve({ isUpdateAvailable: true })
    },
    downloadUpdate: () => new Promise((resolve, reject) => Object.assign(download, { reject })),
  })
  return { updates, download }
}

test('without both flows a check during an update says what it says today', async (t) => {
  const { flows } = fakeFlows()
  for (const [name, given] of [
    ['no flow', { backup: null, restore: null }],
    ['only the copy', { backup: flows.backup, restore: null }],
    ['only the restore', { backup: null, restore: flows.restore }],
  ]) {
    await t.test(name, async (t) => {
      const shell = await startShell(t, { flows: given, updates: fakeUpdates().updates })
      shell.mainWindow.emit('ready-to-show')

      click(shell, CHECK_UPDATES)
      await settle()
      click(shell, CHECK_UPDATES)
      await settle()

      assert.deepEqual(
        shell.boxes.map((box) => box.message),
        [
          'Há uma nova versão (2.0.0). Baixar e instalar agora?',
          'Já existe uma verificação ou um download de atualização em andamento.',
        ],
      )
    })
  }
})

test('while an update downloads no flow starts, and after it fails they do', async (t) => {
  const { updates, download } = fakeUpdates()
  const { calls, flows } = fakeFlows()
  const shell = await startShell(t, { flows, updates })
  shell.mainWindow.emit('ready-to-show')

  click(shell, CHECK_UPDATES)
  await settle()
  click(shell, BACKUP_ITEM)
  shell.loadPage().requestRestore()
  await settle()

  assert.deepEqual(calls, [])
  assert.deepEqual(
    shell.boxes.map((box) => box.message),
    ['Há uma nova versão (2.0.0). Baixar e instalar agora?', T18, T18],
  )

  download.reject(new Error('net::ERR_CONNECTION_RESET'))
  await settle()
  click(shell, BACKUP_ITEM)
  await settle()

  assert.deepEqual(calls, [['backup']])
})

/* ---------- the restore: the run, and what the next start does with an interrupted one ---------- */

const CREATED_AT = createdAtText(new Date(2026, 11, 27, 14, 5)) // local time, as it is shown
const NOT_FINISHED = 'A restauração não terminou. Seus dados estão como antes.'
const RESTORED_ENV = 'FINORA_DESKTOP_RESTORED'

function putData(folder, content) {
  fs.mkdirSync(path.join(folder, 'global'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'PG_VERSION'), '16\n')
  fs.writeFileSync(path.join(folder, 'global', 'pg_control'), content)
}
const control = (folder) => fs.readFileSync(path.join(folder, 'global', 'pg_control'), 'utf8')
const dataOf = (dir) => control(path.join(dir, 'pgdata'))
const recordOf = (dir) => readRecord(path.join(dir, 'restore-record.json'))
const appWindows = (shell) => shell.opened.filter((window) => window.url === APP_URL)
const messagesIn = (shell) => shell.boxes.map((box) => box.message)

async function until(condition, what) {
  for (let round = 0; round < 1000; round += 1) {
    if (condition()) return
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
  assert.fail(`it did not happen: ${what}`)
}

/** A data folder that this version used, as a restore left it at some point. */
function interrupted(t, state, { pgdata = 'data', before, version = '1.0.0', ...extra } = {}) {
  const dir = tempDir(t)
  if (pgdata) putData(path.join(dir, 'pgdata'), pgdata)
  if (before) putData(path.join(dir, 'pgdata-before-restore'), before)
  fs.writeFileSync(path.join(dir, 'shell-state.json'), JSON.stringify({ lastRunVersion: version }))
  if (state) {
    writeRecord(path.join(dir, 'restore-record.json'), {
      state,
      hadData: true,
      keep: false,
      previousState: { lastRunVersion: '1.0.0' },
      createdAt: CREATED_AT,
      safetyCopy: null,
      ...extra,
    })
  }
  return dir
}

/** The app window painted; then the box of the recovery, closed, and the record it was about. */
async function seen(shell) {
  shell.mainWindow.emit('ready-to-show')
  await until(() => shell.boxes.length === 1 && recordOf(shell.dir).status === 'missing', 'the box and the record gone')
}

/** A running app with data, and the restore asked in it, as far as the app window opening again. */
async function restoring(t, options) {
  const dir = interrupted(t, null, { pgdata: 'before' })
  const shell = await startShell(t, { dir, ...options })
  shell.mainWindow.emit('ready-to-show')
  putData(path.join(dir, 'restore-work', 'pgdata'), 'restored')
  require('../src/windows').showProgress('Restaurando…')
  const run = shell.main.restoreRun().run({ createdAt: CREATED_AT })
  await until(() => appWindows(shell).length === 2, 'the app window opened again')
  return { shell, dir, run }
}

test('a restore in the running app: the restored API is told, nothing is backed up, T12 over the new window', async (t) => {
  const { shell, dir, run } = await restoring(t)
  appWindows(shell)[1].emit('ready-to-show')
  const result = await run

  assert.equal(result.text, 'T12')
  assert.deepEqual(shell.spawned.map((env) => env[RESTORED_ENV]), [undefined, '1'])
  assert.equal(shell.mainWindow.destroyed, true)
  assert.deepEqual(shell.timeline, [
    'app page',
    'erased storage',
    'erased cache',
    'erased auth',
    'erased code',
    'app page',
  ])
  assert.deepEqual(shell.boxes, [{ window: appWindows(shell)[1], type: 'info', title: 'Finora', message: result.message }])
  assert.match(result.message, /Os dados de 27\/12\/2026 às 14h05 foram restaurados/)
  assert.ok(result.message.includes(result.safetyCopy))
  assert.equal(dataOf(dir), 'restored')
  assert.equal(fs.existsSync(path.join(dir, 'backups')), false)
  assert.equal(recordOf(dir).status, 'missing')

  shell.apiExits() // the restored API is watched as any other
  assert.match(errorText(shell.loaded), /O Finora parou inesperadamente/)
})

const restoredFails = (env) => (env[RESTORED_ENV] ? { output: OTHER_FAILURE } : null)

test('a restored API that ends: the data of before open again and the offline data stays', async (t) => {
  const { shell, dir, run } = await restoring(t, { api: restoredFails })
  appWindows(shell)[1].emit('ready-to-show')

  assert.equal((await run).text, 'T11')
  assert.deepEqual(shell.spawned.map((env) => env[RESTORED_ENV]), [undefined, '1', undefined])
  assert.deepEqual(shell.timeline, ['app page', 'app page'])
  assert.equal(dataOf(dir), 'before')
  assert.match(messagesIn(shell)[0], /A cópia não pôde ser restaurada\. Seus dados estão como antes\./)
})

test('data of before from an older version are copied before the restore opens them', async (t) => {
  const dir = interrupted(t, null, { pgdata: 'before' })
  const shell = await startShell(t, { dir, api: restoredFails })
  shell.mainWindow.emit('ready-to-show')
  // As in the error window after an update that failed: the version recorded is the older one.
  fs.writeFileSync(path.join(dir, 'shell-state.json'), JSON.stringify({ lastRunVersion: '0.9.0' }))
  putData(path.join(dir, 'restore-work', 'pgdata'), 'restored')
  require('../src/windows').showProgress('Restaurando…')

  const run = shell.main.restoreRun().run({ createdAt: CREATED_AT, fromErrorWindow: true })
  await until(() => appWindows(shell).length === 2, 'the app window opened again')
  appWindows(shell)[1].emit('ready-to-show')

  assert.equal((await run).text, 'T11')
  assert.match(backupNames(dir).join(), /^pgdata-0\.9\.0-/)
  assert.equal(control(path.join(dir, 'backups', backupNames(dir)[0])), 'before')
  assert.equal(recordedVersion(dir), '1.0.0')
})

test('a stop asked during that copy cancels the start: no API is spawned', async (t) => {
  const dir = interrupted(t, null, { pgdata: 'before' })
  const shell = await startShell(t, { dir, api: restoredFails })
  shell.mainWindow.emit('ready-to-show')
  fs.writeFileSync(path.join(dir, 'shell-state.json'), JSON.stringify({ lastRunVersion: '0.9.0' }))
  putData(path.join(dir, 'restore-work', 'pgdata'), 'restored')
  const fsp = require('node:fs/promises')
  const { cp } = fsp
  t.mock.method(fsp, 'cp', async (...args) => {
    await shell.close()
    return cp(...args)
  })

  const result = await shell.main.restoreRun().run({ createdAt: CREATED_AT, fromErrorWindow: true })

  assert.equal(result.apiMayStart, false)
  assert.deepEqual(shell.spawned.map((env) => env[RESTORED_ENV]), [undefined, '1'])
})

/** The app running over data, with the start, the stop and the windows main.js handed to the restore. */
async function running(t) {
  const dir = interrupted(t, null, { pgdata: 'before' })
  const shell = await startShell(t, { dir })
  shell.mainWindow.emit('ready-to-show')
  return { shell, dir, ...shell.given }
}

/** What `promise` gives, or a note that it never did: a wait that would hang fails instead. */
async function settled(promise) {
  let timer
  const never = new Promise((resolve) => (timer = setTimeout(resolve, 2000, 'it never settled')))
  try {
    return await Promise.race([promise, never])
  } finally {
    clearTimeout(timer)
  }
}

test('the stop the restore is given resolves only once the data lock is free', async (t) => {
  const { shell, dir, api } = await running(t)
  fs.writeFileSync(path.join(dir, 'pgdata', 'epg-lock'), '')
  await api.stop()
  Object.assign(shell.machine, { lock: 'held', releaseIn: 3 }) // Windows releases it a moment later

  await api.stop() // the API is stopped already: only the wait is left

  assert.equal(shell.machine.lock, 'free')
})

test('a stop asked before the API is spawned cancels that start, also with the app staying open', async (t) => {
  const { shell, dir, api } = await running(t)
  await api.stop()
  fs.writeFileSync(path.join(dir, 'shell-state.json'), JSON.stringify({ lastRunVersion: '0.9.0' }))
  const { cp } = fsp
  t.mock.method(fsp, 'cp', async (...args) => {
    await api.stop()
    return cp(...args)
  })

  await assert.rejects(api.start({ restored: false }), /stopped before it was spawned/)

  assert.equal(shell.spawned.length, 1)
})

test('openMain resolves false for a window that fails to load or is closed before it is shown', async (t) => {
  for (const [name, happen] of [
    ['it fails to load', (window) => window.webContents.emit('did-fail-load', {}, -102, 'REFUSED', APP_URL, true)],
    ['it is closed before it is shown', (window) => window.destroy()],
  ]) {
    await t.test(name, async (t) => {
      const { shell, ui } = await running(t)

      const opened = ui.openMain()
      happen(appWindows(shell)[1])

      assert.equal(await settled(opened), false)
    })
  }
})

const rendererGone = (window) => window.webContents.emit('render-process-gone', {}, { reason: 'crashed' })

test('a page whose process ends before the first paint is a load that failed', async (t) => {
  const { shell, ui } = await running(t)

  const opened = ui.openMain()
  const window = appWindows(shell)[1]
  rendererGone(window)

  assert.equal(await settled(opened), false)
  assert.match(errorText(shell.loaded), /<h1>/)
  assert.ok(errorText(shell.loaded).includes(messages.loadFailed(path.join(shell.dir, 'logs')).split('.')[0]))
  // What Chromium may still report of that load opens no second error window.
  const count = shell.opened.length
  window.webContents.emit('did-fail-load', {}, -2, 'ERR_FAILED', APP_URL, true)
  assert.equal(shell.opened.length, count)
})

test('a page whose process ends after the first paint is not a load that failed', async (t) => {
  const { shell, ui } = await running(t)

  const opened = ui.openMain()
  const window = appWindows(shell)[1]
  window.emit('ready-to-show')
  assert.equal(await settled(opened), true)
  const count = shell.opened.length
  rendererGone(window)

  assert.equal(shell.opened.length, count)
})

test('the result of a restore never stands beside the progress window', async (t) => {
  const progressAtBox = (shell) => {
    const seen = []
    shell.answers.push(() => {
      seen.push(require('../src/windows').hasProgress())
      return 0
    })
    return seen
  }

  await t.test('after the app window opened again', async (t) => {
    const { shell, run } = await restoring(t)
    const seen = progressAtBox(shell)
    assert.equal(require('../src/windows').hasProgress(), true, 'up while the app window loads')
    appWindows(shell)[1].emit('ready-to-show')

    assert.equal((await run).text, 'T12')
    assert.deepEqual(seen, [false])
  })

  await t.test('refused with the app window still up', async (t) => {
    const { shell, dir } = await running(t)
    writeRecord(path.join(dir, 'restore-record.json'), {
      state: 'started',
      hadData: true,
      keep: false,
      previousState: { lastRunVersion: '1.0.0' },
      createdAt: CREATED_AT,
      safetyCopy: null,
    })
    const seen = progressAtBox(shell)
    require('../src/windows').showProgress('Restaurando…')

    assert.equal((await shell.main.restoreRun().run({ createdAt: CREATED_AT })).text, 'T11')
    assert.deepEqual(seen, [false])
    assert.equal(appWindows(shell).length, 1)
  })
})

test('openMain over an API that already ended shows the crash window, not the app window', async (t) => {
  const { shell, api, ui } = await running(t)
  await api.stop()
  await api.start({ restored: true })
  shell.apiExits() // before anything watches it

  assert.equal(await settled(ui.openMain()), false)

  assert.match(errorText(shell.loaded), /O Finora parou inesperadamente/)
  assert.equal(appWindows(shell).length, 1)
})

test('a quit while the recovery is still running: nothing is started after it', async (t) => {
  const dir = interrupted(t, 'confirmed', { pgdata: 'restored', before: 'before' })
  let closing
  const shell = await startShell(t, { dir, erasing: (close) => (closing ??= close()) })

  await until(() => !fs.existsSync(path.join(dir, 'pgdata-before-restore')), 'the recovery ended')
  await new Promise((resolve) => setTimeout(resolve, 50)) // what would follow it

  assert.deepEqual(shell.probed, [])
  assert.equal(shell.spawned.length, 0)
})

test('the start ends an interrupted restore first, from every state of the record', async (t) => {
  for (const [name, state, disk, data, message] of [
    ['started, data of before moved', 'started', { pgdata: 'half', before: 'before' }, 'before', NOT_FINISHED],
    ['started, nothing moved', 'started', { pgdata: 'before' }, 'before', NOT_FINISHED],
    ['undone', 'undone', { pgdata: 'before' }, 'before', /Seus dados estão como antes/],
    ['confirmed', 'confirmed', { pgdata: 'restored', before: 'before' }, 'restored', /foram restaurados/],
    ['erased', 'erased', { pgdata: 'restored', before: 'before' }, 'restored', /foram restaurados/],
  ]) {
    await t.test(name, async (t) => {
      const dir = interrupted(t, state, disk)
      const shell = await startShell(t, { dir })

      assert.equal(dataOf(dir), data)
      assert.equal(fs.existsSync(path.join(dir, 'pgdata-before-restore')), false)
      assert.deepEqual(shell.spawned.map((env) => env[RESTORED_ENV]), [undefined])
      assert.equal(shell.timeline.at(-1), 'app page', 'erasing, when due, ended before the page')
      assert.equal(shell.timeline.includes('erased storage'), state === 'confirmed')
      assert.deepEqual(shell.boxes, [], 'no box before the window is shown')
      // Data of before: the restore did not happen, and the person signs in again.
      assert.deepEqual(shell.cookies, data === 'before' ? [[APP_URL, 'FINORA_SESSION']] : [])
      if (data === 'before') assert.ok(shell.order.indexOf('cookie removed') < shell.order.indexOf('app window'))

      await seen(shell)
      if (typeof message === 'string') assert.equal(messagesIn(shell)[0], message)
      else assert.match(messagesIn(shell)[0], message)
      assert.equal(shell.boxes[0].window, shell.mainWindow)
    })
  }

  await t.test('started without a data folder', async (t) => {
    const dir = interrupted(t, 'started', { pgdata: 'half', hadData: false })
    const shell = await startShell(t, { dir })

    assert.equal(fs.existsSync(path.join(dir, 'pgdata')), false)
    assert.deepEqual(shell.cookies, [[APP_URL, 'FINORA_SESSION']])
    await seen(shell)
    assert.match(messagesIn(shell)[0], /continua sem dados do Finora/)
  })
})

test('the result of the recovery counts as seen only once its box is closed', async (t) => {
  const dir = interrupted(t, 'started', { pgdata: 'half', before: 'before' })
  const shell = await startShell(t, { dir })
  let closeBox
  shell.answers.push(() => new Promise((resolve) => (closeBox = resolve)))
  shell.mainWindow.emit('ready-to-show')
  await until(() => closeBox, 'the box opened')
  await new Promise((resolve) => setTimeout(resolve, 50)) // what would run beside it

  assert.equal(recordOf(dir).record?.state, 'undone')

  closeBox(0)
  await until(() => recordOf(dir).status === 'missing', 'the record gone')
})

test('with a new version too, the recovery comes first and then the update as today', async (t) => {
  for (const [name, state, disk, copied] of [
    // The restore had written the running version; the recovery puts the older one back.
    ['put back', 'started', { pgdata: 'half', before: 'before', previousState: { lastRunVersion: '0.9.0' } }, 'before'],
    ['finished, updated since', 'erased', { pgdata: 'restored', before: 'before', version: '0.9.0' }, 'restored'],
  ]) {
    await t.test(name, async (t) => {
      const dir = interrupted(t, state, disk)
      const shell = await startShell(t, { dir })

      assert.equal(shell.loaded.at(-1), APP_URL)
      assert.match(backupNames(dir).join(), /^pgdata-0\.9\.0-/)
      assert.equal(control(path.join(dir, 'backups', backupNames(dir)[0])), copied)
      assert.equal(recordedVersion(dir), '1.0.0')
      await seen(shell)
    })
  }
})

/* ---------- the copy the person makes (backupFlow.js), by the real main.js ---------- */

const messages = require('../src/messages')

const CONFIRM = 1 // "Escolher onde salvar"
const MB = 1024 * 1024

/** A data folder an earlier launch of this version used, holding what a copy needs. */
function copyableData(t) {
  const dir = tempDir(t)
  const pgdata = path.join(dir, 'pgdata')
  fs.mkdirSync(path.join(pgdata, 'global'), { recursive: true })
  fs.mkdirSync(path.join(pgdata, 'base', '1'), { recursive: true })
  fs.writeFileSync(path.join(pgdata, 'PG_VERSION'), '16\n')
  fs.writeFileSync(path.join(pgdata, 'global', 'pg_control'), 'control')
  fs.writeFileSync(path.join(pgdata, 'base', '1', '1234'), 'rows')
  fs.writeFileSync(path.join(dir, 'shell-state.json'), JSON.stringify({ lastRunVersion: '1.0.0' }))
  return dir
}

/** Every folder and file of the database, byte for byte. */
const database = (dir) =>
  fs
    .readdirSync(path.join(dir, 'pgdata'), { recursive: true })
    .sort()
    .map((name) => {
      const file = path.join(dir, 'pgdata', name)
      return [name, fs.statSync(file).isDirectory() ? null : fs.readFileSync(file).toString('base64')]
    })

/**
 * The app open over that folder, with the copy as main.js gives it and a restore that only makes the
 * menu offer both. An app window opened from here on is shown at once.
 */
async function startCopy(t, { dir = copyableData(t), ...options } = {}) {
  const documents = tempDir(t)
  const out = tempDir(t)
  const shell = await startShell(t, { dir, flows: { restore: async () => {} }, ...options })
  shell.places.documents = documents
  shell.mainWindow.emit('ready-to-show')
  shell.hooks.appWindow = (window) =>
    setImmediate(() => {
      shell.order.push('shown')
      window.emit('ready-to-show')
    })
  shell.order.length = 0
  const target = path.join(out, 'copia.finora')
  const copy = () => shell.main.flows.backup()
  return { ...shell, documents, out, target, copy, before: database(dir) }
}

/** The app went on as it was: never stopped, nothing removed, the database as before. */
function assertNotStopped(s) {
  assert.deepEqual(
    s.order.filter((step) => !step.startsWith('box ') && step !== 'save window'),
    [],
  )
  assert.equal(s.spawned.length, 1)
  assert.deepEqual(s.cookies, [])
  assert.deepEqual(database(s.dir), s.before)
}

const boxTexts = (s) => s.boxes.map((box) => box.message)
/** The app window that is up now, or undefined. */
const appWindow = (s) => s.opened.findLast((window) => window.url === APP_URL && !window.destroyed)

const failWith = (code) => async () => {
  throw Object.assign(new Error(code), { code })
}

/** `change(open)` stands for the opening of the unfinished copy for writing. */
function onPartial(t, change) {
  const { open } = fsp
  t.mock.method(fsp, 'open', async (file, flags, ...rest) => {
    const real = () => open(file, flags, ...rest)
    return String(file).endsWith('.partial') && flags === 'wx' ? change(real) : real()
  })
}

/** The unfinished copy opens, and then this method of it fails. */
const failingHandle = (method, code) => async (open) => Object.assign(await open(), { [method]: failWith(code) })

test('cancel at the question or at the save window: nothing changes and the app never stops', async (t) => {
  for (const [name, answers, expected] of [
    ['the question', [0], [`box ${messages.backup.question.split('\n')[0]}`]],
    ['the save window', [CONFIRM], [`box ${messages.backup.question.split('\n')[0]}`, 'save window']],
  ]) {
    await t.test(name, async (t) => {
      const s = await startCopy(t)
      s.answers.push(...answers)

      await s.copy()

      assert.deepEqual(s.order, expected)
      assertNotStopped(s)
      assert.deepEqual(fs.readdirSync(s.documents), [])
    })
  }
})

test('the question and the save window are the ones of the spec, on the app window', async (t) => {
  const s = await startCopy(t)
  s.answers.push(CONFIRM)
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 5, 7, 3).getTime() })

  await s.copy()

  const [question] = s.boxes
  assert.equal(question.window, s.mainWindow)
  assert.equal(question.title, 'Fazer cópia de segurança')
  assert.equal(question.message, messages.backup.question)
  assert.deepEqual(question.buttons, ['Cancelar', 'Escolher onde salvar'])
  assert.equal(question.defaultId, 1)
  assert.equal(question.cancelId, 0)
  const [save] = s.saves
  assert.equal(save.window, s.mainWindow)
  assert.equal(save.defaultPath, path.join(s.documents, 'Finora-copia-2026-01-05-0703.finora'))
  assert.deepEqual(save.filters, [{ name: 'Cópia de segurança do Finora (*.finora)', extensions: ['finora'] }])
})

test('without a Documents folder the save window still opens, with the name alone', async (t) => {
  const s = await startCopy(t)
  s.places.documents = () => {
    throw new Error("Failed to get 'documents' path")
  }
  s.answers.push(CONFIRM)
  s.choices.push(s.target)
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 5, 7, 3).getTime() })

  await s.copy()

  assert.equal(s.saves[0]?.defaultPath, 'Finora-copia-2026-01-05-0703.finora')
  assert.ok(fs.existsSync(s.target))
  assert.equal(shellLog(s).filter((line) => line.includes('DOCUMENTS FOLDER NOT FOUND')).length, 1)
})

test('a place on another drive is not inside the Finora folders', async (t) => {
  const s = await startCopy(t)
  // A drive other than the one of the data folder. Nothing is written there: the space is refused.
  const drive = s.dir.toUpperCase().startsWith('Z') ? 'Y:\\' : 'Z:\\'
  t.mock.method(fsp, 'statfs', async () => ({ bavail: 10, bsize: MB }))
  s.answers.push(CONFIRM)
  s.choices.push(path.join(drive, 'copia.finora'))

  await s.copy()

  assert.equal(s.saves.length, 1)
  assert.equal(
    boxTexts(s).at(-1),
    `Falta espaço em ${drive}: são necessários 51 MB e há 10 MB livres. Nada foi alterado.`,
  )
  assertNotStopped(s)
})

test('the app ending while the space is measured stops the copy there', async (t) => {
  const s = await startCopy(t)
  t.mock.method(fsp, 'statfs', async () => {
    await s.close()
    return { bavail: 1000, bsize: MB }
  })
  s.answers.push(CONFIRM)
  s.choices.push(s.target)

  await s.copy()

  assert.equal(s.order.includes('progress'), false, s.order.join(', '))
  assert.equal(s.spawned.length, 1)
  assert.deepEqual(boxTexts(s), [messages.backup.question])
  assert.deepEqual(fs.readdirSync(s.out), [])
})

test('the copy carries the version of the app that made it', async (t) => {
  const s = await startCopy(t)
  s.hooks.version = '1.4.2'
  s.answers.push(CONFIRM)
  s.choices.push(s.target)

  await s.copy()

  const { openBackup } = require('../src/backupOpen')
  assert.equal((await openBackup({ file: s.target, appVersion: '1.4.2' })).appVersion, '1.4.2')
})

test('two copies in one run both work', async (t) => {
  const s = await startCopy(t)
  const second = path.join(s.out, 'outra.finora')
  s.answers.push(CONFIRM, 0, CONFIRM) // the question, the result, the question
  s.choices.push(s.target, second)

  await s.copy()
  await s.copy()

  assert.deepEqual(fs.readdirSync(s.out).sort(), ['copia.finora', 'outra.finora'])
  assert.equal(boxTexts(s).filter((text) => text.startsWith('Cópia de segurança pronta.')).length, 2)
  assert.equal(s.shutdowns.length, 2)
  assert.equal(s.spawned.length, 3)
  assert.ok(appWindow(s))
  assert.deepEqual(database(s.dir), s.before)
})

/** The 8.3 form of a path, as cmd gives it; the same path when the volume gives none. */
const shortName = (folder) =>
  childProcess
    .execFileSync('cmd.exe', ['/d', '/s', '/c', `"for %I in ("${folder}") do @echo %~sI"`], {
      encoding: 'utf8',
      windowsVerbatimArguments: true,
    })
    .trim()

test('a place inside the Finora folders is refused and the save window opens again', async (t) => {
  for (const [name, place] of [
    ['the data folder', ({ dir }) => path.join(dir, 'copia.finora')],
    ['below the data folder', ({ dir }) => path.join(dir, 'pgdata', 'base', 'copia.finora')],
    ['the window profile', ({ dir }) => path.join(dir, 'profile', 'copia.finora')],
    ['capital letters', ({ dir }) => path.join(dir.toUpperCase(), 'PGDATA', 'copia.finora')],
    ['a name that gets .finora', ({ dir }) => path.join(dir, 'copia')],
    [
      'through a junction',
      ({ dir, out }) => {
        fs.symlinkSync(dir, path.join(out, 'atalho'), 'junction')
        return path.join(out, 'atalho', 'copia.finora')
      },
    ],
    [
      'the chosen file is itself a junction into it',
      ({ dir, out }) => {
        fs.symlinkSync(path.join(dir, 'pgdata'), path.join(out, 'atalho.finora'), 'junction')
        return path.join(out, 'atalho.finora')
      },
    ],
    ['a short 8.3 name', ({ short }) => short && path.join(short, 'copia.finora')],
  ]) {
    await t.test(name, async (t) => {
      const dir = copyableData(t)
      fs.mkdirSync(path.join(dir, 'profile'))
      const other = shortName(dir)
      const short = path.basename(other).toLowerCase() === path.basename(dir).toLowerCase() ? null : other
      const s = await startCopy(t, { dir })
      const chosen = place({ dir, out: s.out, short })
      if (!chosen) return t.skip('this volume gives no 8.3 names')
      s.answers.push(CONFIRM)
      s.choices.push(chosen) // and cancel at the window that opens again

      await s.copy()

      assert.deepEqual(boxTexts(s), [messages.backup.question, messages.backup.ownFolder])
      assert.equal(s.boxes[1].window, s.mainWindow)
      assert.equal(s.saves.length, 2)
      assert.equal(s.saves[1].defaultPath, s.saves[0].defaultPath)
      assertNotStopped(s)
    })
  }
})

test('the window profile in %APPDATA% is refused too', async (t) => {
  const s = await startCopy(t)
  const appData = tempDir(t)
  fs.mkdirSync(path.join(appData, 'Finora', 'IndexedDB'), { recursive: true })
  // Without the override the profile is %APPDATA%\\Finora; startShell puts the variable back.
  delete process.env.FINORA_DESKTOP_DATA_DIR
  s.places.appData = appData
  s.answers.push(CONFIRM)
  s.choices.push(path.join(appData, 'Finora', 'IndexedDB', 'copia.finora'))

  await s.copy()

  assert.deepEqual(boxTexts(s), [messages.backup.question, messages.backup.ownFolder])
  assert.equal(s.saves.length, 2)
  assertNotStopped(s)
})

test('a folder that only shares the start of the name is not inside', async (t) => {
  const s = await startCopy(t)
  const sibling = `${s.dir}2`
  fs.mkdirSync(sibling)
  t.after(() => fs.rmSync(sibling, { recursive: true, force: true }))
  s.answers.push(CONFIRM)
  s.choices.push(path.join(sibling, 'copia.finora'))

  await s.copy()

  assert.equal(s.saves.length, 1)
  assert.ok(fs.existsSync(path.join(sibling, 'copia.finora')))
})

test('a name without .finora gets it', async (t) => {
  const s = await startCopy(t)
  s.answers.push(CONFIRM)
  s.choices.push(path.join(s.out, 'minha copia'))

  await s.copy()

  assert.equal(s.saves.length, 1)
  assert.deepEqual(fs.readdirSync(s.out), ['minha copia.finora'])
  assert.ok(boxTexts(s).at(-1).includes(path.join(s.out, 'minha copia.finora')))
})

test('when the added .finora meets a file, the save window opens again with the full name', async (t) => {
  const s = await startCopy(t)
  fs.writeFileSync(s.target, 'the copy of yesterday')
  s.answers.push(CONFIRM)
  s.choices.push(path.join(s.out, 'copia')) // and cancel at the window that opens again

  await s.copy()

  assert.equal(s.saves.length, 2)
  assert.equal(s.saves[1].defaultPath, s.target)
  assert.equal(fs.readFileSync(s.target, 'utf8'), 'the copy of yesterday')
  assertNotStopped(s)
})

test('a space too short says how much is needed and the app never stops', async (t) => {
  const s = await startCopy(t)
  t.mock.method(fsp, 'statfs', async () => ({ bavail: 10, bsize: MB }))
  s.answers.push(CONFIRM)
  s.choices.push(s.target)

  await s.copy()

  assert.equal(
    boxTexts(s).at(-1),
    `Falta espaço em ${path.parse(s.target).root}: são necessários 51 MB e há 10 MB livres. Nada foi alterado.`,
  )
  assert.equal(s.boxes.at(-1).window, s.mainWindow)
  assert.deepEqual(fs.readdirSync(s.out), [])
  assertNotStopped(s)
  assert.match(shellLog(s).at(-1), /COPY NOT STARTED NO_SPACE/)
})

test('a space that cannot be measured gives the reason and the app never stops', async (t) => {
  const s = await startCopy(t)
  t.mock.method(fsp, 'statfs', failWith('EACCES'))
  s.answers.push(CONFIRM)
  s.choices.push(s.target)

  await s.copy()

  assert.equal(boxTexts(s).at(-1), messages.backup.failed('NO_PERMISSION', path.join(s.dir, 'logs')))
  assertNotStopped(s)
  assert.match(shellLog(s).at(-1), /COPY NOT STARTED NO_PERMISSION/)
})

test('a good copy: progress, app closed and stopped, copy, app started, session removed, login, result', async (t) => {
  const s = await startCopy(t)
  const { createReadStream } = fs
  t.mock.method(fs, 'createReadStream', (file, ...rest) => {
    if (String(file).startsWith(path.join(s.dir, 'pgdata')) && !s.order.includes('data read')) s.order.push('data read')
    return createReadStream(file, ...rest)
  })
  s.answers.push(CONFIRM)
  s.choices.push(s.target)
  const set = s.menus.length

  click(s, BACKUP_ITEM)
  // The menu is set again when the flow is over.
  while (s.menus.length === set) await settle()

  const size = require('../src/backupMake').sizeTextUp(fs.statSync(s.target).size)
  const done = `Cópia de segurança pronta.\n\n${s.target} (${size})`
  assert.deepEqual(s.order, [
    `box ${messages.backup.question.split('\n')[0]}`,
    'save window',
    'progress',
    'closed app window',
    'shutdown request',
    'api exit',
    'data read',
    'api spawn',
    'cookie removed',
    'app window',
    'shown',
    'closed progress',
    'box Cópia de segurança pronta.',
  ])
  assert.equal(boxTexts(s).at(-1), done)
  assert.equal(s.boxes.at(-1).window, appWindow(s))
  assert.notEqual(appWindow(s), s.mainWindow)
  assert.deepEqual(s.cookies, [[APP_URL, 'FINORA_SESSION']])
  assert.deepEqual(s.cleared, [])
  assert.deepEqual(database(s.dir), s.before)
  assert.deepEqual(fs.readdirSync(s.out), ['copia.finora'])
})

test('the copy stops the API as quitting does, and reads the data only after the API exited', async (t) => {
  const s = await startCopy(t)
  require('../src/config').STOP_TIMEOUT_MS = 30_000
  s.hooks.shutdown = (exit) => setTimeout(exit, 50) // a save in progress ends first
  const { createReadStream } = fs
  t.mock.method(fs, 'createReadStream', (file, ...rest) => {
    if (String(file).startsWith(path.join(s.dir, 'pgdata'))) s.order.push('data read')
    return createReadStream(file, ...rest)
  })
  s.answers.push(CONFIRM)
  s.choices.push(s.target)

  await s.copy()

  assert.deepEqual(s.shutdowns, [
    { url: 'http://127.0.0.1:27431/desktop/shutdown', method: 'POST', token: s.spawned[0].FINORA_DESKTOP_SHUTDOWN_TOKEN },
  ])
  assert.ok(s.order.indexOf('api exit') < s.order.indexOf('data read'), s.order.join(', '))
  assert.equal(s.machine.actions.some((action) => action.startsWith('taskkill')), false)
})

test('the app started again after a copy is watched and stopped as the first one', async (t) => {
  await t.test('quitting stops the new API', async (t) => {
    const s = await startCopy(t)
    s.answers.push(CONFIRM)
    s.choices.push(s.target)
    await s.copy()

    await s.close()

    assert.equal(s.shutdowns.length, 2)
    assert.equal(s.shutdowns[1].token, s.spawned[1].FINORA_DESKTOP_SHUTDOWN_TOKEN)
  })

  await t.test('the new API ending by itself shows the crash window', async (t) => {
    const s = await startCopy(t)
    s.answers.push(CONFIRM)
    s.choices.push(s.target)
    await s.copy()

    s.apiExits()

    assert.match(errorText(s.loaded), /O Finora parou inesperadamente/)
  })
})

test('the flow is over only when the result is closed', async (t) => {
  const s = await startCopy(t)
  let closeResult
  s.answers.push(CONFIRM, () => new Promise((resolve) => (closeResult = resolve)))
  s.choices.push(s.target)
  let over = false

  const running = s.copy().then(() => (over = true))
  while (!closeResult) await settle()
  await settle()

  assert.equal(over, false)
  closeResult(0)
  await running
  assert.equal(over, true)
})

test('a session cookie that cannot be removed is logged and the flow goes on', async (t) => {
  const s = await startCopy(t)
  s.hooks.removeCookie = failWith('EIO')
  s.answers.push(CONFIRM)
  s.choices.push(s.target)

  await s.copy()

  assert.match(boxTexts(s).at(-1), /^Cópia de segurança pronta\./)
  assert.ok(appWindow(s))
  assert.equal(shellLog(s).filter((line) => line.includes('SESSION COOKIE NOT REMOVED EIO')).length, 1)
})

test('each failure of the making leaves the data as it was, opens the app again and says why', async (t) => {
  for (const [code, change] of [
    ['NO_SPACE', () => failingHandle('writeFile', 'ENOSPC')],
    ['NO_PERMISSION', () => failWith('EPERM')],
    [
      'TARGET_GONE',
      (s) => (open) => {
        fs.rmSync(s.out, { recursive: true })
        return open()
      },
    ],
    ['OTHER', () => failingHandle('sync', 'EIO')],
  ]) {
    await t.test(code, async (t) => {
      const s = await startCopy(t)
      fs.writeFileSync(s.target, 'the copy of yesterday')
      onPartial(t, change(s))
      s.answers.push(CONFIRM)
      s.choices.push(s.target)

      await s.copy()

      const logsDir = path.join(s.dir, 'logs')
      assert.equal(boxTexts(s).at(-1), messages.backup.failed(code, logsDir))
      assert.equal(s.boxes.at(-1).window, appWindow(s))
      assert.deepEqual(database(s.dir), s.before)
      if (code !== 'TARGET_GONE') {
        assert.equal(fs.readFileSync(s.target, 'utf8'), 'the copy of yesterday')
        assert.deepEqual(fs.readdirSync(s.out), ['copia.finora'])
      }
      assert.equal(s.spawned.length, 2)
      assert.deepEqual(s.cookies, [[APP_URL, 'FINORA_SESSION']])
      assert.equal(shellLog(s).filter((line) => line.includes(`COPY FAILED ${code}`)).length, 1)
    })
  }
})

test('data in use when the copy starts: only that message, nothing touched and nothing opened again', async (t) => {
  const s = await startCopy(t)
  fs.writeFileSync(path.join(s.dir, 'pgdata', 'epg-lock'), '')
  const before = database(s.dir)
  // Another Finora takes the folder as ours lets it go.
  s.hooks.shutdown = (exit) => {
    exit()
    s.machine.lock = 'held'
  }
  s.answers.push(CONFIRM)
  s.choices.push(s.target)

  await s.copy()

  assert.ok(errorText(s.loaded).includes(DATA_IN_USE), errorText(s.loaded))
  assert.deepEqual(boxTexts(s), [messages.backup.question])
  assert.equal(s.spawned.length, 1)
  assert.equal(appWindow(s), undefined)
  assert.deepEqual(s.cookies, [])
  s.machine.lock = 'free' // the held lock refuses the reading of its file, also to this test
  assert.deepEqual(database(s.dir), before)
  assert.deepEqual(fs.readdirSync(s.out), [])
  assert.equal(shellLog(s).filter((line) => line.includes('COPY FAILED DATA_IN_USE')).length, 1)
})

test('an app that does not start again shows the start error and no result', async (t) => {
  for (const [name, breakStart, text] of [
    [
      'the API ends',
      (s) => {
        require('../src/config').HEALTH_POLL_MS = 1
        s.setApi({ output: OTHER_FAILURE })
      },
      START_FAILED,
    ],
    [
      'something unexpected',
      (s, t) => {
        t.mock.method(crypto, 'randomBytes', () => {
          throw new Error('no randomness')
        })
      },
      START_FAILED,
    ],
    [
      'the data is taken meanwhile',
      (s) => {
        s.hooks.shutdown = (exit) => {
          exit()
          // After the copy, as the unfinished file gets its name.
          const { rename } = fsp
          fsp.rename = async (...args) => {
            fsp.rename = rename
            await rename(...args)
            fs.writeFileSync(path.join(s.dir, 'pgdata', 'epg-lock'), '')
            s.machine.lock = 'held'
          }
        }
      },
      /Outro processo do Finora/,
    ],
  ]) {
    await t.test(name, async (t) => {
      const s = await startCopy(t)
      breakStart(s, t)
      s.answers.push(CONFIRM)
      s.choices.push(s.target)

      await s.copy()

      assert.match(errorText(s.loaded), text)
      assert.deepEqual(boxTexts(s), [messages.backup.question])
      assert.equal(appWindow(s), undefined)
      assert.ok(s.order.includes('closed progress'), s.order.join(', '))
      assert.deepEqual(s.cookies, [])
    })
  }
})

test('an app window that does not come back gives no result', async (t) => {
  for (const [name, after] of [
    [
      'it fails to load',
      (s, window) => window.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', APP_URL, true),
    ],
    ['its process ends before it paints', (s, window) => rendererGone(window)],
    [
      'the API ends while it loads and the error window closes it',
      (s, window) => {
        s.apiExits()
        window.emit('closed')
      },
    ],
  ]) {
    await t.test(name, async (t) => {
      const s = await startCopy(t)
      s.hooks.appWindow = (window) => setImmediate(() => after(s, window))
      s.answers.push(CONFIRM)
      s.choices.push(s.target)

      assert.notEqual(await settled(s.copy()), 'it never settled')

      assert.match(errorText(s.loaded), /<h1>/)
      assert.deepEqual(boxTexts(s), [messages.backup.question])
      assert.ok(s.order.includes('closed progress'), s.order.join(', '))
    })
  }
})

test('the recovery comes before the port check', async (t) => {
  const dir = interrupted(t, 'started', { pgdata: 'half', before: 'before' })
  const shell = await startShell(t, { dir, refuse: { 27431: 'EADDRINUSE' } })

  assert.match(errorText(shell.loaded), /porta 27431 já está em uso/)
  assert.equal(dataOf(dir), 'before')
  assert.equal(recordOf(dir).record.state, 'undone', 'not seen yet')
})

test('an older version is refused as before, with the interrupted restore left as it is', async (t) => {
  const dir = interrupted(t, 'started', { pgdata: 'half', before: 'before', version: '2.0.0' })
  const before = dataFiles(dir)
  const shell = await startShell(t, { dir })

  assert.match(errorText(shell.loaded), /é mais antiga/)
  assert.deepEqual(dataFiles(dir), before)
})

test('offline data that cannot be erased at the start: T16 in the error window, every time', async (t) => {
  const dir = interrupted(t, 'confirmed', { pgdata: 'restored', before: 'before' })

  for (const launch of ['first', 'second']) {
    await t.test(launch, async (t) => {
      const shell = await startShell(t, { dir, eraseFails: true })

      assert.match(errorText(shell.loaded), /não conseguiu apagar os dados offline antigos/)
      assert.ok(errorText(shell.loaded).includes(path.join(dir, 'profile')))
      assert.match(errorText(shell.loaded), /<\/p><p>Veja os registros em /)
      assert.ok(shell.opened.at(-1).options.height > 300, 'room for whole paths')
      assert.equal(shell.spawned.length, 0)
      assert.equal(recordOf(dir).record.state, 'confirmed')
    })
  }
})

test('data of before that were put back and then do not start', async (t) => {
  const putBack = () => {
    const dir = interrupted(t, 'started', { pgdata: 'half', before: 'before' })
    const safetyCopy = path.join(dir, 'safety.finora')
    fs.writeFileSync(safetyCopy, 'copy')
    const file = path.join(dir, 'restore-record.json')
    writeRecord(file, { ...readRecord(file).record, safetyCopy })
    return { dir, safetyCopy }
  }

  await t.test('T14, with the safety copy', async (t) => {
    const { dir, safetyCopy } = putBack()
    const shell = await startShell(t, { dir, api: { output: OTHER_FAILURE } })

    assert.match(errorText(shell.loaded), /não conseguiu abrir os dados de antes/)
    assert.ok(errorText(shell.loaded).includes(safetyCopy))
    assert.deepEqual(shell.boxes, [])
    assert.equal(recordOf(dir).record.state, 'undone')
  })

  await t.test('refused by the data lock', async (t) => {
    const { dir } = putBack()
    const shell = await startShell(t, { dir, api: { output: LOCK_LINE } })

    assert.ok(errorText(shell.loaded).includes(DATA_IN_USE), errorText(shell.loaded))
  })
})

test('one quit with a postmaster.pid that stays unreadable waits 10 s in all', async (t) => {
  const dir = tempDir(t)
  const shell = await startShell(t, { dir })
  startOwnPostgres(dir, shell.machine)
  const reads = failReads(t, 'postmaster.pid', 'EPERM')

  await shell.close()
  shell.quit()

  assert.equal(shell.clock.waited, 10_000)
  assert.deepEqual(shell.machine.actions, ['api spawn'])

  reads.mock.restore() // readable by the time of an exit handler: what was left is still ended
  shell.quit()

  assert.deepEqual(shell.machine.actions, ['api spawn', 'pg_ctl stop'])
  assert.equal(shell.clock.waited, 10_000)
})

test('after a stop that failed for another reason, the exit handlers still wait for postmaster.pid', async (t) => {
  const dir = tempDir(t)
  const shell = await startShell(t, { dir })
  startOwnPostgres(dir, shell.machine)
  shell.machine.unkillable.add(POSTGRES)
  await shell.close() // neither pg_ctl nor the kill ends it
  shell.machine.unkillable.clear()

  failReads(t, 'postmaster.pid', 'EPERM', 3) // busy for a moment at the exit
  shell.quit()

  assert.equal(shell.machine.processes.has(POSTGRES), false)
})

test('a quit or a crash while a box is open ends the flow there', async (t) => {
  for (const [event, happen] of [
    ['the API ends', (s) => s.apiExits()],
    ['the app quits', (s) => s.close()],
  ]) {
    for (const [at, arrange, boxes, saves] of [
      ['the question', (s, then) => s.answers.push(async () => (await then(), CONFIRM)), 1, 0],
      [
        'the save window',
        (s, then) => {
          s.answers.push(CONFIRM)
          s.choices.push(async () => (await then(), { canceled: false, filePath: s.target }))
        },
        1,
        1,
      ],
      [
        'the refused folder',
        (s, then) => {
          s.answers.push(CONFIRM, async () => (await then(), 0))
          s.choices.push(path.join(s.dir, 'copia.finora'), s.target)
        },
        2,
        1,
      ],
    ]) {
      await t.test(`${event} at ${at}`, async (t) => {
        const s = await startCopy(t)
        arrange(s, () => happen(s))

        await s.copy()

        assert.equal(s.boxes.length, boxes)
        assert.equal(s.saves.length, saves)
        assert.equal(s.order.includes('progress'), false, s.order.join(', '))
        assert.equal(s.spawned.length, 1)
        assert.deepEqual(fs.readdirSync(s.out), [])
      })
    }
  }
})

/* ---------- the restore the person asks for (restoreFlow.js), by the real main.js ---------- */

const RESTORE = 1 // "Restaurar"
const COPY_DATE = new Date(2026, 11, 27, 14, 5) // CREATED_AT
const SHOWN_DATE = '27/12/2026 às 14h05'
const RESTORE_TITLE = 'Restaurar cópia de segurança'
const questionLine = (version = '1.0.0') => `box Cópia de ${SHOWN_DATE}, feita no Finora ${version}.`

/** A real copy, made by backupMake.js, of a data folder whose control file holds `content`. */
async function realCopy(t, { content = 'restored', appVersion = '1.0.0' } = {}) {
  const source = tempDir(t)
  putData(source, content)
  const target = path.join(tempDir(t), 'copia.finora')
  const { makeBackup } = require('../src/backupMake')
  const quiet = { log: () => {}, requireStopped: () => {} }
  await makeBackup({ pgdata: source, target, appVersion, clock: () => COPY_DATE, ...quiet })
  return target
}

/** A copy written by hand: the manifest of a real one with `changes`, and this control file. */
async function forgedCopy(t, { changes = {}, content = 'restored' } = {}) {
  const yazl = require('yazl')
  const { openBackup } = require('../src/backupOpen')
  const { manifest } = await openBackup({ file: await realCopy(t), appVersion: '1.0.0' })
  const zip = new yazl.ZipFile()
  zip.addBuffer(Buffer.from(JSON.stringify({ ...manifest, ...changes })), 'manifest.json')
  zip.addBuffer(Buffer.from('16\n'), 'pgdata/PG_VERSION')
  zip.addBuffer(Buffer.from(content), 'pgdata/global/pg_control')
  zip.end()
  const target = path.join(tempDir(t), 'forged.finora')
  await require('node:stream/promises').pipeline(zip.outputStream, fs.createWriteStream(target))
  return target
}

/** `instead` stands for the first call of fsp[name] that `applies` to its arguments. */
function onFirst(t, name, applies, instead) {
  const real = fsp[name]
  let done = false
  t.mock.method(fsp, name, async (...args) => {
    if (done || !applies(...args)) return real(...args)
    done = true
    return instead(() => real(...args))
  })
}

/** The app open over a data folder, with the flows of main.js. A window opened from here on is shown. */
async function startRestore(t) {
  const dir = copyableData(t)
  const shell = await startShell(t, { dir })
  shell.mainWindow.emit('ready-to-show')
  shell.hooks.appWindow = (window) =>
    setImmediate(() => {
      shell.order.push('shown')
      window.emit('ready-to-show')
    })
  shell.order.length = 0
  const work = path.join(dir, 'restore-work')
  const restore = (request = {}) => shell.main.flows.restore(request)
  return { ...shell, work, restore, before: database(dir) }
}

/** The app went on as it was: never stopped, the database as before, nothing unpacked left. */
function assertUntouched(s) {
  const harmless = (step) => step.startsWith('box ') || ['open window', 'progress', 'closed progress'].includes(step)
  assert.deepEqual(
    s.order.filter((step) => !harmless(step)),
    [],
  )
  assert.equal(s.spawned.length, 1)
  assert.equal(s.shutdowns.length, 0)
  assert.deepEqual(s.cookies, [])
  assert.deepEqual(s.cleared, [])
  assert.deepEqual(database(s.dir), s.before)
  assert.equal(fs.existsSync(s.work), false)
}

test('restore: cancel at the open window changes nothing', async (t) => {
  const s = await startRestore(t)

  await s.restore()

  assert.deepEqual(s.order, ['open window'])
  assertUntouched(s)
  const [open] = s.opens
  assert.equal(open.window, s.mainWindow)
  assert.equal(open.title, RESTORE_TITLE)
  assert.deepEqual(open.filters, [{ name: 'Cópia de segurança do Finora (*.finora)', extensions: ['finora'] }])
  assert.deepEqual(open.properties, ['openFile'])
})

test('restore: a file that is refused gets its text and the open window again, and a right one works', async (t) => {
  const notPrepared = (s) => messages.restore.notPrepared(path.join(s.dir, 'logs'))
  for (const [name, choose, text] of [
    ['T7a, it cannot be read', (t, s) => path.join(s.dir, 'gone.finora'), () => messages.restore.unreadable],
    [
      'T7b, not a copy',
      (t) => {
        const file = path.join(tempDir(t), 'notes.finora')
        fs.writeFileSync(file, 'some notes')
        return file
      },
      () => messages.restore.notACopy,
    ],
    [
      'T7c, cut short',
      async (t) => {
        const file = await realCopy(t)
        fs.truncateSync(file, fs.statSync(file).size - 40)
        return file
      },
      () => messages.restore.damaged,
    ],
    ['T7c, found while unpacking', (t) => forgedCopy(t, { content: 'Restored' }), () => messages.restore.damaged],
    ['T7d, a newer Finora', (t) => realCopy(t, { appVersion: '9.0.0' }), () => messages.restore.newer],
    ['T7e, another PostgreSQL', (t) => forgedCopy(t, { changes: { postgresMajor: 17 } }), () => messages.restore.otherPostgres],
    [
      'T7f, it cannot be unpacked',
      (t, s) => {
        const into = path.join(s.work, 'pgdata')
        onFirst(t, 'mkdir', (folder) => folder === into, failWith('EPERM'))
        return realCopy(t)
      },
      notPrepared,
    ],
    [
      'T13, no space',
      (t) => {
        onFirst(t, 'statfs', () => true, async () => ({ bavail: 10, bsize: MB }))
        return realCopy(t)
      },
      (s) => `Falta espaço em ${path.parse(s.dir).root}: são necessários 51 MB e há 10 MB livres. Nada foi alterado.`,
    ],
  ]) {
    await t.test(name, async (t) => {
      const s = await startRestore(t)
      const refused = await choose(t, s)
      const good = await realCopy(t)
      const startDir = path.dirname(good)
      s.picks.push(refused, good)
      let atBox
      s.answers.push(() => {
        atBox = { work: fs.existsSync(s.work), progress: require('../src/windows').hasProgress() }
        return 0
      }, RESTORE)

      await s.restore({ startDir })

      assert.deepEqual(atBox, { work: false, progress: false })
      assert.deepEqual(boxTexts(s).slice(0, 2), [text(s), messages.restore.question(SHOWN_DATE, '1.0.0')])
      assert.equal(s.boxes[0].window, s.mainWindow)
      assert.equal(s.boxes[0].title, RESTORE_TITLE)
      assert.deepEqual(s.order.slice(0, 5), [
        'open window',
        'progress',
        'closed progress',
        `box ${text(s).split('\n')[0]}`,
        'open window',
      ])
      assert.deepEqual(
        s.opens.map((open) => open.defaultPath),
        [startDir, startDir],
      )
      assert.equal(s.shutdowns.length, 1)
      assert.equal(dataOf(s.dir), 'restored')
    })
  }
})

test('restore: cancel at the question removes what was unpacked, and a second restore works', async (t) => {
  const s = await startRestore(t)
  const good = await realCopy(t)
  s.picks.push(good)
  let unpacked
  s.answers.push(() => {
    unpacked = control(path.join(s.work, 'pgdata'))
    return 0
  })

  await s.restore()

  assert.equal(unpacked, 'restored')
  assert.deepEqual(s.order, ['open window', 'progress', 'closed progress', questionLine()])
  assertUntouched(s)

  s.picks.push(good)
  s.answers.push(RESTORE)
  await s.restore()

  assert.equal(dataOf(s.dir), 'restored')
})

test('restore: what an earlier choice left in restore-work does not refuse the next one', async (t) => {
  const s = await startRestore(t)
  putData(path.join(s.work, 'pgdata'), 'left behind')
  s.picks.push(await realCopy(t))
  s.answers.push(RESTORE)

  await s.restore()

  assert.deepEqual(boxTexts(s)[0], messages.restore.question(SHOWN_DATE, '1.0.0'))
  assert.equal(dataOf(s.dir), 'restored')
})

test('restore: refused before the app stops, it says so, and the next one works', async (t) => {
  const s = await startRestore(t)
  const good = await realCopy(t)
  const record = path.join(s.dir, 'restore-record.json')
  writeRecord(record, {
    state: 'started',
    hadData: true,
    keep: false,
    previousState: { lastRunVersion: '1.0.0' },
    createdAt: CREATED_AT,
    safetyCopy: null,
  })
  s.picks.push(good)
  s.answers.push(RESTORE)

  await s.restore()

  assert.deepEqual(s.order, [
    'open window',
    'progress',
    'closed progress',
    questionLine(),
    'progress',
    'closed progress',
    'box A cópia não pôde ser restaurada. Seus dados estão como antes.',
  ])
  assertUntouched(s)

  fs.rmSync(record)
  s.picks.push(good)
  s.answers.push(RESTORE)
  await s.restore()

  assert.equal(dataOf(s.dir), 'restored')
})

test('restore: the app ending before the sequence starts ends it there, with nothing unpacked left', async (t) => {
  const chosen = (file) => ({ canceled: false, filePaths: [file] })
  const inWork = (s) => (file) => String(file).startsWith(path.join(s.work, 'pgdata'))
  const thenEnd = (s) => (real) => (s.apiExits(), real())
  for (const [name, arrange, boxes] of [
    ['the API ends at the open window', (t, s, file) => s.picks.push(() => (s.apiExits(), chosen(file))), 0],
    [
      'the API ends while the space is measured',
      (t, s, file) => {
        onFirst(t, 'statfs', () => true, thenEnd(s))
        s.picks.push(file)
      },
      0,
    ],
    [
      'the API ends while the copy is unpacked',
      (t, s, file) => {
        onFirst(t, 'open', inWork(s), thenEnd(s))
        s.picks.push(file)
      },
      0,
    ],
    [
      'the API ends while an unpacking fails',
      (t, s, file) => {
        onFirst(t, 'open', inWork(s), () => (s.apiExits(), failWith('EPERM')()))
        s.picks.push(file)
      },
      0,
    ],
    [
      'the API ends at the question',
      (t, s, file) => {
        s.picks.push(file)
        s.answers.push(() => (s.apiExits(), RESTORE))
      },
      1,
    ],
    [
      'the app quits at the question',
      (t, s, file) => {
        s.picks.push(file)
        s.answers.push(async () => (await s.close(), RESTORE))
      },
      1,
    ],
  ]) {
    await t.test(name, async (t) => {
      const s = await startRestore(t)
      arrange(t, s, await realCopy(t))

      await s.restore()

      assert.equal(s.boxes.length, boxes)
      assert.equal(s.opens.length, 1)
      assert.ok(s.order.filter((step) => step === 'progress').length <= 1, s.order.join(', '))
      assert.equal(s.spawned.length, 1)
      assert.deepEqual(database(s.dir), s.before)
      assert.equal(fs.existsSync(s.work), false)
    })
  }
})

test('restore: nothing happens without an app window or while the app is ending', async (t) => {
  for (const [name, end] of [
    ['no app window', () => require('../src/windows').closeMain()],
    ['the error window is up', (s) => s.apiExits()],
  ]) {
    await t.test(name, async (t) => {
      const s = await startRestore(t)
      end(s)

      await s.restore()

      assert.deepEqual(s.opens, [])
      assert.deepEqual(s.boxes, [])
    })
  }
})

test('restore: a removal that fails is logged and does not hide why the file was refused', async (t) => {
  const s = await startRestore(t)
  const file = path.join(tempDir(t), 'notes.finora')
  fs.writeFileSync(file, 'some notes')
  const { rm } = fsp
  t.mock.method(fsp, 'rm', (target, options) => (target === s.work ? failWith('EPERM')() : rm(target, options)))
  s.picks.push(file)

  await s.restore()

  assert.deepEqual(boxTexts(s), [messages.restore.notACopy])
  assert.ok(shellLog(s).some((line) => line.includes('RESTORE NOT PREPARED T7b')))
  assert.ok(shellLog(s).some((line) => line.includes('RESTORE WORK NOT REMOVED EPERM')))
})

test('restore: a good one from the menu and from the page runs the sequence once, then tells it', async (t) => {
  for (const way of ['menu restore', 'page restore']) {
    await t.test(way, async (t) => {
      const s = await startRestore(t)
      const good = await realCopy(t, { appVersion: '0.9.0' })
      const runs = t.mock.method(s.main.restoreRun(), 'run')
      s.picks.push(good)
      s.answers.push(RESTORE)
      const set = s.menus.length

      WAYS_IN[way](s, s.loadPage())
      await until(() => s.menus.length > set, 'the flow is over')

      assert.deepEqual(s.order, [
        'open window',
        'progress',
        'closed progress',
        questionLine('0.9.0'),
        'progress',
        'closed app window',
        'shutdown request',
        'api exit',
        'api spawn',
        'app window',
        'shown',
        'closed progress',
        `box Os dados de ${SHOWN_DATE} foram restaurados. Entre com o usuário e a senha daquele dia.`,
      ])
      const progressTexts = s.loaded
        .flatMap((url) => [...decodeURIComponent(url).matchAll(/<p>((?:Conferindo|Restaurando)[^<]*)<\/p>/g)])
        .map((found) => found[1])
      assert.deepEqual(progressTexts, ['Conferindo o arquivo…', 'Restaurando a cópia de segurança…'])
      assert.deepEqual(s.boxes[0], {
        window: s.mainWindow,
        type: 'question',
        title: RESTORE_TITLE,
        message: messages.restore.question(SHOWN_DATE, '0.9.0'),
        buttons: ['Cancelar', 'Restaurar'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      })
      assert.equal(s.opens[0].defaultPath, undefined)
      assert.deepEqual(
        runs.mock.calls.map((call) => call.arguments),
        [[{ createdAt: CREATED_AT, copyPath: good, fromErrorWindow: false }]],
      )
      assert.equal(s.boxes[1].window, appWindow(s))
      assert.notEqual(appWindow(s), s.mainWindow)
      assert.deepEqual(
        s.spawned.map((env) => env[RESTORED_ENV]),
        [undefined, '1'],
      )
      assert.equal(dataOf(s.dir), 'restored')
      assert.equal(fs.existsSync(s.work), false)
      assert.equal(require('../src/windows').hasProgress(), false)
      assert.deepEqual(labels(s), WITH_BEFORE) // the safety copy it made
    })
  }
})

test('restore: main.js gives both flows, and "the data of before" starts in its folder', async (t) => {
  for (const [name, kept] of [
    ['without a safety copy', false],
    ['with a safety copy', true],
  ]) {
    await t.test(name, async (t) => {
      const dir = tempDir(t)
      if (kept) writeSafetyCopy(dir)
      const shell = await startShell(t, { dir })
      shell.mainWindow.emit('ready-to-show')

      assert.deepEqual(labels(shell), kept ? WITH_BEFORE : WITHOUT_BEFORE)
      const page = shell.loadPage()
      assert.deepEqual(Object.keys(page), ['requestBackup', 'requestRestore'])
      if (kept) click(shell, BEFORE_ITEM)
      else page.requestRestore()
      await settle()

      assert.deepEqual(
        shell.opens.map((open) => open.defaultPath),
        [kept ? safetyDirOf(dir) : undefined],
      )
    })
  }
})

test('restore: a file inside restore-work is refused and stays there, however its path is spelled', async (t) => {
  for (const [name, spell] of [
    ['its own path', (inside) => inside],
    ['other capital letters', (inside) => inside.toUpperCase()],
    [
      'through a junction to the folder',
      (inside, t) => {
        const link = path.join(tempDir(t), 'atalho')
        fs.symlinkSync(path.dirname(inside), link, 'junction')
        return path.join(link, path.basename(inside))
      },
    ],
  ]) {
    await t.test(name, async (t) => {
      const s = await startRestore(t)
      const inside = path.join(s.work, 'copia.finora')
      putData(path.join(s.work, 'pgdata'), 'left behind')
      fs.copyFileSync(await realCopy(t), inside)
      const bytes = fs.readFileSync(inside)
      s.picks.push(spell(inside, t))

      await s.restore()

      assert.deepEqual(fs.existsSync(inside) && fs.readFileSync(inside), bytes)
      assert.equal(control(path.join(s.work, 'pgdata')), 'left behind')
      assert.deepEqual(s.order, ['open window', `box ${messages.restore.unreadable}`, 'open window'])
    })
  }
})

test('restore: an open window that was cancelled does nothing, also when it names a file', async (t) => {
  const s = await startRestore(t)
  s.picks.push({ canceled: true, filePaths: [await realCopy(t)] })

  await s.restore()

  assert.deepEqual(s.order, ['open window'])
  assertUntouched(s)
})

test('restore: the app ending stops the check before its next step', async (t) => {
  for (const [name, arrange, step] of [
    [
      'while the open window is up, the file is not read',
      (t, s, file) => {
        s.picks.push(() => (s.apiExits(), { canceled: false, filePaths: [file] }))
        return t.mock.method(fsp, 'open')
      },
      (file) => (opened) => opened === file,
    ],
    [
      'while the manifest is read, the space is not measured',
      (t, s, file) => {
        onFirst(t, 'open', (opened) => opened === file, (real) => (s.apiExits(), real()))
        s.picks.push(file)
        return t.mock.method(fsp, 'statfs')
      },
      () => () => true,
    ],
    [
      'while the space is measured, nothing is unpacked',
      (t, s, file) => {
        onFirst(t, 'statfs', () => true, (real) => (s.apiExits(), real()))
        s.picks.push(file)
        return t.mock.method(fsp, 'mkdir')
      },
      () => () => true,
    ],
  ]) {
    await t.test(name, async (t) => {
      const s = await startRestore(t)
      const file = await realCopy(t)
      const spy = arrange(t, s, file)

      await s.restore()

      const done = spy.mock.calls.filter((call) => step(file)(call.arguments[0]))
      assert.equal(done.length, 0)
      assert.deepEqual(s.boxes, [])
      assert.equal(fs.existsSync(s.work), false)
    })
  }
})

test('restore: the space is measured in the Finora folder', async (t) => {
  const s = await startRestore(t)
  const statfs = t.mock.method(fsp, 'statfs')
  s.picks.push(await realCopy(t))

  await s.restore() // cancelled at the question

  assert.deepEqual(
    statfs.mock.calls.map((call) => call.arguments[0]),
    [s.dir],
  )
})

test('restore: a run that throws does not leave the progress window', async (t) => {
  const s = await startRestore(t)
  t.mock.method(s.main.restoreRun(), 'run', failWith('EBOOM'))
  s.picks.push(await realCopy(t))
  s.answers.push(RESTORE)

  await assert.rejects(s.restore(), /EBOOM/)

  assert.equal(require('../src/windows').hasProgress(), false)
})

/* ---------- the app window opened again by a copy or a restore: its wait has a limit ---------- */

const LIMIT = 60_000

const errorWindows = (s) =>
  s.loaded.filter((url) => url.startsWith('data:') && decodeURIComponent(url).includes('<h1>')).length

/** `until` for a test whose setTimeout is fake: it waits by turns of the event loop. */
async function turnsUntil(condition, what) {
  const deadline = Date.now() + 5000
  while (!condition()) {
    assert.ok(Date.now() < deadline, `it did not happen: ${what}`)
    await settle()
  }
}

/** A copy or a restore, as far as the app window it opens again, which does nothing by itself. */
async function reopening(t, flow) {
  const s = flow === 'backup' ? await startCopy(t) : await startRestore(t)
  if (flow === 'backup') {
    s.answers.push(CONFIRM)
    s.choices.push(s.target)
  } else {
    s.picks.push(await realCopy(t))
    s.answers.push(RESTORE)
  }
  s.hooks.appWindow = () => {}
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const set = t.mock.method(global, 'setTimeout')
  const cleared = t.mock.method(global, 'clearTimeout')
  let over = false
  const ended = () => (over = true)
  ;(flow === 'backup' ? s.copy() : s.restore()).then(ended)
  await turnsUntil(() => appWindows(s).length === 2, 'the app window opened again')
  /** The timers of the length of the limit that were set and not cleared. */
  const left = () =>
    set.mock.calls.filter(
      (call) => call.arguments[1] === LIMIT && !cleared.mock.calls.some((c) => c.arguments[0] === call.result),
    ).length
  return { s, window: appWindows(s)[1], isOver: () => over, left }
}

test('an app window opened again that never paints gives the error window after 60 s', async (t) => {
  for (const flow of ['backup', 'restore']) {
    await t.test(flow, async (t) => {
      const { s, window, isOver, left } = await reopening(t, flow)

      t.mock.timers.tick(LIMIT - 1)
      await settle()
      assert.equal(errorWindows(s), 0)
      assert.equal(isOver(), false)

      t.mock.timers.tick(1)
      await turnsUntil(isOver, 'the flow ended')

      assert.equal(errorWindows(s), 1)
      assert.ok(errorText(s.loaded).includes(messages.loadFailed(path.join(s.dir, 'logs')).split('.')[0]))
      // A page that never painted may not answer close(): left there, it would keep the app running.
      assert.equal(window.destroyed, true)
      assert.equal(require('../src/windows').hasProgress(), false)
      assert.equal(s.boxes.length, 1) // the question: no result
      assert.equal(left(), 0)
      await s.close() // and the quit goes through
    })
  }
})

test('an app window opened again that paints in time is as today, with no timer left', async (t) => {
  for (const flow of ['backup', 'restore']) {
    await t.test(flow, async (t) => {
      const { s, window, isOver, left } = await reopening(t, flow)
      assert.equal(left(), 1)

      t.mock.timers.tick(LIMIT - 1)
      window.emit('ready-to-show')
      await turnsUntil(isOver, 'the flow ended')

      assert.equal(left(), 0)
      t.mock.timers.tick(LIMIT)
      await settle()
      assert.equal(errorWindows(s), 0)
      assert.equal(window.destroyed, undefined)
      assert.equal(s.boxes.length, 2) // the question and the result
    })
  }
})

test('no timer is left after a load failure, a closed window or a dead page process', async (t) => {
  for (const flow of ['backup', 'restore']) {
    for (const [name, happen, errors] of [
      [
        'it fails to load',
        (window) => window.webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', APP_URL, true),
        1,
      ],
      ['it is closed', (window) => window.destroy(), 0],
      ['its process ends', rendererGone, 1],
    ]) {
      await t.test(`${flow}: ${name}`, async (t) => {
        const { s, window, isOver, left } = await reopening(t, flow)
        assert.equal(left(), 1)

        happen(window)
        await turnsUntil(isOver, 'the flow ended')

        assert.equal(left(), 0)
        t.mock.timers.tick(LIMIT)
        await settle()
        assert.equal(errorWindows(s), errors)
      })
    }
  }
})

test('the API ending while the page does not paint: one error window, and the hidden one goes', async (t) => {
  const { s, window, isOver, left } = await reopening(t, 'backup')

  s.apiExits() // its error window asks the others to close, which this page does not answer
  t.mock.timers.tick(LIMIT)
  await turnsUntil(isOver, 'the flow ended')

  assert.equal(errorWindows(s), 1)
  assert.match(errorText(s.loaded), /O Finora parou inesperadamente/)
  assert.equal(window.destroyed, true)
  assert.equal(left(), 0)
})

test('the ordinary start of the app waits for its first paint with no limit', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const shell = await startShell(t)

  t.mock.timers.tick(10 * LIMIT)
  await settle()

  assert.equal(errorWindows(shell), 0)
  assert.equal(shell.mainWindow.destroyed, undefined)
})
