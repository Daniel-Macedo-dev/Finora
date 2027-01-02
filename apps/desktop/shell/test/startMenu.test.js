'use strict'

// The Start menu shortcut "Electron" that the app made while its exe still carried
// that name: removed at start, and only when it opens this very exe. Everything
// here lives in temporary folders, with a stand-in for Electron's shell.

const test = require('node:test')
const assert = require('node:assert/strict')
const childProcess = require('node:child_process')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const Module = require('node:module')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')

function tempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-start-menu-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const linkIn = (appData) => path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk')

function writeLink(appData) {
  const link = linkIn(appData)
  fs.mkdirSync(path.dirname(link), { recursive: true })
  fs.writeFileSync(link, 'a shortcut')
  return link
}

const EXE = 'C:\\Apps\\Finora\\Finora.exe'

/** Runs the module over a temporary appData, with `target` as what the shortcut opens. */
function run(t, { target, present = true, readShortcutLink = () => ({ target }) }) {
  const appData = tempDir(t)
  const link = present ? writeLink(appData) : linkIn(appData)
  const read = []
  const lines = []
  const { removeElectronShortcut } = require('../src/startMenu')
  removeElectronShortcut({
    appData,
    execPath: EXE,
    shell: {
      readShortcutLink: (file) => {
        read.push(file)
        return readShortcutLink(file)
      },
    },
    log: (line) => lines.push(line),
  })
  return { link, read, lines }
}

test('the "Electron" shortcut that opens this exe is removed, and one line says so', async (t) => {
  for (const [name, target] of [
    ['same path', EXE],
    ['other letter case', EXE.toUpperCase()],
  ]) {
    await t.test(name, (t) => {
      const { link, read, lines } = run(t, { target })

      assert.deepEqual(read, [link])
      assert.equal(fs.existsSync(link), false)
      assert.equal(lines.length, 1)
      assert.match(lines[0], /^OLD SHORTCUT REMOVED /)
    })
  }
})

test('an "Electron" shortcut of another program stays', async (t) => {
  for (const [name, target] of [
    ['another folder', 'C:\\Apps\\Other\\Finora.exe'],
    ['another exe', 'C:\\Apps\\Finora\\electron.exe'],
    ['no target', ''],
  ]) {
    await t.test(name, (t) => {
      const { link, lines } = run(t, { target })

      assert.equal(fs.existsSync(link), true)
      assert.deepEqual(lines, [])
    })
  }
})

test('with no "Electron" shortcut nothing is read or logged', (t) => {
  const { read, lines } = run(t, { target: EXE, present: false })

  assert.deepEqual(read, [])
  assert.deepEqual(lines, [])
})

test('a shortcut that cannot be read stays, and the failure is only logged', (t) => {
  const readShortcutLink = () => {
    throw new Error('Failed to read shortcut link')
  }
  const { link, lines } = run(t, { readShortcutLink })

  assert.equal(fs.existsSync(link), true)
  assert.deepEqual(lines, ['OLD SHORTCUT NOT REMOVED Failed to read shortcut link'])
})

test('a shortcut that cannot be deleted is only logged', (t) => {
  t.mock.method(fs, 'unlinkSync', () => {
    throw new Error('EPERM: operation not permitted')
  })
  const { link, lines } = run(t, { target: EXE })

  assert.equal(fs.existsSync(link), true)
  assert.deepEqual(lines, ['OLD SHORTCUT NOT REMOVED EPERM: operation not permitted'])
})

/**
 * Loads src/main.js and lets it start. The data folder records a newer version, so
 * the start ends at the downgrade refusal: no port is probed and no API started.
 * Resolves once that error window is up.
 */
async function startShell(t, { isPackaged, readShortcutLink }) {
  const dir = tempDir(t)
  fs.writeFileSync(path.join(dir, 'shell-state.json'), JSON.stringify({ lastRunVersion: '9.0.0' }))
  const link = writeLink(dir)

  const before = process.env.FINORA_DESKTOP_DATA_DIR
  process.env.FINORA_DESKTOP_DATA_DIR = dir
  const resources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  Object.defineProperty(process, 'resourcesPath', { value: path.join(dir, 'resources'), configurable: true })
  t.after(() => {
    if (before === undefined) delete process.env.FINORA_DESKTOP_DATA_DIR
    else process.env.FINORA_DESKTOP_DATA_DIR = before
    if (resources) Object.defineProperty(process, 'resourcesPath', resources)
    else delete process.resourcesPath
  })

  let refused
  const done = new Promise((resolve) => {
    refused = resolve
  })
  class BrowserWindow extends EventEmitter {
    constructor() {
      super()
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {} })
    }
    removeMenu() {}
    close() {}
    isDestroyed() {
      return false
    }
    loadURL(url) {
      if (decodeURIComponent(url).includes('<h1>')) refused()
      return Promise.resolve()
    }
  }
  const app = {
    isPackaged,
    setName: () => {},
    setAppUserModelId: () => {},
    setPath: () => {},
    getPath: () => dir,
    getVersion: () => '1.0.0',
    commandLine: { appendSwitch: () => {} },
    requestSingleInstanceLock: () => true,
    on: () => {},
    whenReady: () => Promise.resolve(),
    exit: (code) => assert.fail(`the app exited with ${code}`),
  }
  const read = []
  const electron = {
    app,
    BrowserWindow,
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu: () => {} },
    session: { defaultSession: { setPermissionRequestHandler: () => {}, setPermissionCheckHandler: () => {} } },
    shell: {
      readShortcutLink: (file) => {
        read.push(file)
        return readShortcutLink()
      },
    },
    dialog: {},
    ipcMain: new EventEmitter(),
    nativeTheme: { shouldUseDarkColors: false },
  }
  const load = Module._load
  t.mock.method(Module, '_load', function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest)
  })
  const ports = t.mock.method(net, 'createServer', () => assert.fail('a port was probed'))
  const spawns = t.mock.method(childProcess, 'spawn', () => assert.fail('a process was started'))

  // main.js hooks the process when it loads; those handlers must not outlive the test.
  const onProcess = t.mock.method(process, 'on', () => process)
  const source = path.resolve(__dirname, '..', 'src') + path.sep
  for (const key of Object.keys(require.cache)) if (key.startsWith(source)) delete require.cache[key]
  require('../src/main')
  onProcess.mock.restore()

  await done
  assert.equal(ports.mock.callCount(), 0)
  assert.equal(spawns.mock.callCount(), 0)
  return { link, read, log: fs.readFileSync(path.join(dir, 'logs', 'shell.log'), 'utf8') }
}

test('the installed app looks at the shortcut once as it starts, and removes its own', async (t) => {
  const readShortcutLink = () => ({ target: process.execPath.toUpperCase() })
  const { link, read, log } = await startShell(t, { isPackaged: true, readShortcutLink })

  assert.deepEqual(read, [link])
  assert.equal(fs.existsSync(link), false)
  assert.equal(log.match(/OLD SHORTCUT REMOVED /g).length, 1)
})

test('a shortcut that cannot be read does not stop the installed app from starting', async (t) => {
  const readShortcutLink = () => {
    throw new Error('Failed to read shortcut link')
  }
  const { link, read, log } = await startShell(t, { isPackaged: true, readShortcutLink })

  assert.deepEqual(read, [link])
  assert.equal(fs.existsSync(link), true)
  assert.match(log, /OLD SHORTCUT NOT REMOVED [^\n]*\n[^\n]*STARTUP verdict=downgrade/)
})

test('a development run leaves the shortcut alone', async (t) => {
  const readShortcutLink = () => ({ target: process.execPath })
  const { link, read } = await startShell(t, { isPackaged: false, readShortcutLink })

  assert.deepEqual(read, [])
  assert.equal(fs.existsSync(link), true)
})
