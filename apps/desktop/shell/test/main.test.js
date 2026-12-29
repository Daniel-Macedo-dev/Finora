'use strict'

// Loads src/main.js with a stand-in for Electron, the network and the API
// process: what the shell does at start-up, without opening or binding anything.

const test = require('node:test')
const assert = require('node:assert/strict')
const childProcess = require('node:child_process')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const Module = require('node:module')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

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
 * profile cannot be erased. Resolves once the shell reached its last step: the
 * app window, the error window or the quit.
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
    if (eraseFails) throw new Error('the profile is busy')
    timeline.push(`erased ${name}`)
  }
  const ipcMain = new EventEmitter()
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
      if (url === APP_URL) timeline.push('app page')
      const text = url.startsWith('data:') ? decodeURIComponent(url) : ''
      if (!url.startsWith('data:') || text.includes('<h1>')) finished()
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
    getPath: () => dir,
    getVersion: () => '1.0.0',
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
        clearStorageData: (options) => (options ? Promise.resolve() : erase('storage')()),
        clearCache: erase('cache'),
        clearAuthCache: erase('auth'),
        clearCodeCaches: erase('code'),
        flushStorageData: () => {},
        cookies: { flushStore: () => Promise.resolve() },
      },
    },
    shell: {},
    dialog: {
      showMessageBox: async (...args) => {
        boxes.push({ window: args.length > 1 ? args[0] : null, ...args.at(-1) })
        return { response: 0 } // a question is answered "yes"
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
  const load = Module._load
  t.mock.method(Module, '_load', function (request, ...rest) {
    return Object.hasOwn(stands, request) ? stands[request] : load.call(this, request, ...rest)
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
    const own = (child = Object.assign(new EventEmitter(), { pid: 4242 }))
    launched = typeof api === 'function' ? api(options.env) : api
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
      machine.lock = 'free' // the API is gone, so is its lock
      child.emit('exit', 0, null)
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
  assert.deepEqual(main.flows, { backup: null, restore: null })
  assert.equal(typeof main.openMain, 'function')
  assert.equal(typeof main.restoreRun().run, 'function')
})

test('without both flows the menu, the windows and the page are as today', async (t) => {
  const { flows } = fakeFlows()
  for (const [name, given] of [
    ['no flow', null],
    ['only the copy', { backup: flows.backup }],
    ['only the restore', { restore: flows.restore }],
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
    ['no flow', null],
    ['only the copy', { backup: flows.backup }],
    ['only the restore', { restore: flows.restore }],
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
    ['no flow', null],
    ['only the copy', { backup: flows.backup }],
    ['only the restore', { restore: flows.restore }],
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

const CREATED_AT = '2026-12-27T17:05:00Z'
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
  assert.match(result.message, /Os dados de 27\/12\/2026 às \d\dh05 foram restaurados/)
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
    await seen(shell)
    assert.match(messagesIn(shell)[0], /continua sem dados do Finora/)
  })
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
