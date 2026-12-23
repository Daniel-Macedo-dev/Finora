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

/**
 * Starts main.js. `refuse` maps a port to the error code its bind gets; every
 * other port binds. Resolves once the shell reached its last step: the app
 * window or the error window.
 */
async function startShell(t, { refuse = {} } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-main-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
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
    session: { defaultSession: { setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {} } },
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
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    spawned.push(options.env)
    return Object.assign(new EventEmitter(), { pid: 4242 })
  })
  t.mock.method(http, 'get', (url, options, onResponse) => {
    requested.push(String(url))
    process.nextTick(() => onResponse({ statusCode: 204, resume: () => {} }))
    return new EventEmitter()
  })

  // main.js hooks the process when it loads; those handlers must not outlive the test.
  const onProcess = t.mock.method(process, 'on', () => process)
  const source = path.resolve(__dirname, '..', 'src') + path.sep
  for (const key of Object.keys(require.cache)) if (key.startsWith(source)) delete require.cache[key]
  require('../src/main')
  onProcess.mock.restore()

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
