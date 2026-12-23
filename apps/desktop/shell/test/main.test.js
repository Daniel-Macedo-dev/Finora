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

/**
 * Starts main.js. `refuse` maps a port to the error code its bind gets; every
 * other port binds. `api` makes the API fail to start: it writes `api.output` to
 * its api.log handle, then exits (unless `api.exits` is false: it stays up, never
 * healthy). `dir` reuses a data folder, as a later launch does. Resolves once the
 * shell reached its last step: the app window or the error window.
 */
async function startShell(t, { refuse = {}, api = null, dir = tempDir(t) } = {}) {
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
  const app = {
    isPackaged: false,
    setName: () => {},
    setPath: () => {},
    getPath: () => dir,
    getVersion: () => '1.0.0',
    commandLine: { appendSwitch: (name, value) => events.push(`switch ${name} ${value}`) },
    requestSingleInstanceLock: () => true,
    on: () => {},
    whenReady: () =>
      Promise.resolve().then(() => {
        events.push('ready')
      }),
    exit: () => finished(),
    quit: () => {},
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
    child = Object.assign(new EventEmitter(), { pid: 4242 })
    if (api) {
      fs.writeSync(options.stdio[1], api.output)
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
  // The shutdown request to an API that stayed up: it answers and exits, so nothing is ever killed.
  t.mock.method(http, 'request', (url, options, onResponse) =>
    Object.assign(new EventEmitter(), {
      end: () => {
        child.emit('exit', 0, null)
        onResponse({ statusCode: 202, resume: () => {} })
      },
    }),
  )

  // main.js hooks the process when it loads; those handlers must not outlive the test.
  const onProcess = t.mock.method(process, 'on', () => process)
  const source = path.resolve(__dirname, '..', 'src') + path.sep
  for (const key of Object.keys(require.cache)) if (key.startsWith(source)) delete require.cache[key]
  require('../src/main')
  onProcess.mock.restore()
  if (api?.exits === false) {
    // Read at call time by the supervisor: do not wait the real two minutes.
    Object.assign(require('../src/config'), { HEALTH_TIMEOUT_MS: 0, STOP_TIMEOUT_MS: 1 })
  }

  await done
  await new Promise((resolve) => setImmediate(resolve))
  return { events, probed, requested, loaded, spawned }
}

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
