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
 * healthy). `api.onSpawn` gets the way to close the app. `dir` reuses a data
 * folder, as a later launch does. Resolves once the shell reached its last step:
 * the app window, the error window or the quit.
 */
async function startShell(t, { refuse = {}, api = null, dir = tempDir(t), machine = fakeWindows() } = {}) {
  installFakeWindows(t, machine)
  fs.writeFileSync(path.join(dir, 'FinoraApi.exe'), '')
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

  class BrowserWindow extends EventEmitter {
    constructor() {
      super()
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {} })
    }
    static getAllWindows() {
      return []
    }
    removeMenu() {}
    close() {}
    hide() {}
    isDestroyed() {
      return false
    }
    loadURL(url) {
      loaded.push(url)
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
    isPackaged: false,
    setName: () => {},
    setAppUserModelId: () => {},
    setPath: () => {},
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
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu: () => {} },
    session: {
      defaultSession: {
        setPermissionRequestHandler: () => {},
        setPermissionCheckHandler: () => {},
        clearStorageData: () => Promise.resolve(),
      },
    },
    shell: {},
    dialog: {},
    nativeTheme: { shouldUseDarkColors: false },
  }

  const load = Module._load
  t.mock.method(Module, '_load', function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest)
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
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    spawned.push(options.env)
    machine.actions.push('api spawn')
    child = Object.assign(new EventEmitter(), { pid: 4242 })
    if (api) {
      fs.writeSync(options.stdio[1], api.output)
      const own = child
      api.onSpawn?.({ close, exit: () => own.emit('exit', 1, null) })
      if (api.exits !== false) {
        process.nextTick(() => {
          api.beforeExit?.()
          child.emit('exit', 1, null)
        })
      }
    }
    return child
  })
  t.mock.method(http, 'get', (url, options, onResponse) => {
    requested.push(String(url))
    process.nextTick(() => onResponse({ statusCode: api ? 503 : 204, resume: () => {} }))
    return new EventEmitter()
  })
  // The shutdown request to an API that stayed up: it answers and exits, so it is never tree-killed.
  // With `api.deaf` the API is not listening yet and the request fails.
  t.mock.method(http, 'request', (url, options, onResponse) => {
    const request = new EventEmitter()
    request.end = () => {
      if (api?.deaf) return request.emit('error', new Error('connect ECONNREFUSED'))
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
  require('../src/main')
  onProcess.mock.restore()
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
  return { events, probed, requested, loaded, spawned, machine, close, apiExits, clock }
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
