'use strict'

// Finora's own icon, everywhere Windows shows the app: the .ico itself, what the
// installer is built from, the shortcut, each window and the app identity.

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const Module = require('node:module')
const os = require('node:os')
const path = require('node:path')

const shellDir = path.resolve(__dirname, '..')
const read = (...parts) => fs.readFileSync(path.join(shellDir, ...parts), 'utf8').replace(/\r\n/g, '\n')

const SIZES = [16, 24, 32, 48, 64, 128, 256]
const ICON = 'build/icon.ico'
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

/** The lines under a top-level key of electron-builder.yml. */
function section(yml, key) {
  const found = new RegExp(`^${key}:\\n((?:(?:[ #].*)?\\n)*)`, 'm').exec(`${yml}\n`)
  assert.ok(found, `electron-builder.yml has no "${key}" section`)
  return found[1]
}

test('icon.ico holds exactly the sizes Windows asks for, each a 32-bit image with alpha', () => {
  const ico = fs.readFileSync(path.join(shellDir, ICON))
  assert.deepEqual([ico.readUInt16LE(0), ico.readUInt16LE(2)], [0, 1], 'an icon file')

  const entries = Array.from({ length: ico.readUInt16LE(4) }, (_, index) => {
    const at = 6 + index * 16
    const image = ico.subarray(ico.readUInt32LE(at + 12), ico.readUInt32LE(at + 12) + ico.readUInt32LE(at + 8))
    return { width: ico[at] || 256, height: ico[at + 1] || 256, bits: ico.readUInt16LE(at + 6), image }
  })
  assert.deepEqual(
    entries.map((entry) => entry.width).sort((a, b) => a - b),
    SIZES,
  )
  for (const { width, height, bits, image } of entries) {
    assert.equal(height, width)
    assert.equal(bits, 32)
    assert.deepEqual(image.subarray(0, 8), PNG_SIGNATURE, `${width}: a PNG entry`)
    assert.deepEqual([image.readUInt32BE(16), image.readUInt32BE(20)], [width, width], `${width}: the image size`)
    assert.deepEqual([image[24], image[25]], [8, 6], `${width}: 8 bits per channel, RGBA`)
  }
})

test('the package ships the icon and gives it to the app, the installer and the uninstaller', () => {
  const yml = read('electron-builder.yml')
  assert.match(section(yml, 'win'), /^ {2}icon: build\/icon\.ico$/m)
  assert.match(section(yml, 'nsis'), /^ {2}installerIcon: build\/icon\.ico$/m)
  assert.match(section(yml, 'nsis'), /^ {2}uninstallerIcon: build\/icon\.ico$/m)
  assert.match(section(yml, 'extraResources'), /^ {2}- from: build\/icon\.ico\n {4}to: icon\.ico$/m)
})

// Windows names an alert and its taskbar button after the exe itself.
test('the build writes the name and the icon into the exe, and signs nothing', () => {
  const win = section(read('electron-builder.yml'), 'win')
  assert.doesNotMatch(win, /^ *signAndEditExecutable:/m)
  assert.match(win, /^ {2}signExecutable: false$/m)
})

test('the installer points the Start menu shortcut at the packed icon and keeps the app identity on it', () => {
  const nsh = read('build', 'installer.nsh')
  const macro = /^!macro customInstall\n([\s\S]*?)^!macroend$/m.exec(nsh)
  assert.ok(macro, 'installer.nsh has no customInstall macro')
  const lines = macro[1]
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith(';'))

  // An update keeps the old shortcut: it is rewritten only if it is there, never created.
  // The old "Electron" shortcut goes before Finora's is written, and Windows is told at the end.
  assert.deepEqual(lines, [
    '!insertmacro finoraRemoveElectronShortcut "$SMPROGRAMS\\Electron.lnk" "$appExe"',
    '${if} ${FileExists} "$newStartMenuLink"',
    'CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\\resources\\icon.ico" 0 "" "" "${APP_DESCRIPTION}"',
    'ClearErrors',
    'WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"',
    '${endIf}',
    "System::Call 'Shell32::SHChangeNotify(i 0x08000000, i 0x1000, p 0, p 0)'",
  ])
  assert.ok(nsh.startsWith('\uFEFF'), 'makensis reads the accents only with the UTF-8 BOM')
})

/** Loads src/windows.js with a stand-in for Electron and records each window's options. */
function openWindows(t, { isPackaged }) {
  const created = []
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      created.push(options)
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {} })
    }
    removeMenu() {}
    close() {}
    isDestroyed() {
      return false
    }
    loadURL() {
      return Promise.resolve()
    }
  }
  const electron = { app: { isPackaged }, BrowserWindow, shell: {}, nativeTheme: { shouldUseDarkColors: false } }
  const load = Module._load
  t.mock.method(Module, '_load', function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest)
  })
  delete require.cache[require.resolve('../src/windows')]
  const windows = require('../src/windows')
  windows.showLoading()
  windows.showMain({})
  windows.showError('falhou')
  return created
}

test('the loading, main and error windows carry the icon in development', (t) => {
  const created = openWindows(t, { isPackaged: false })

  assert.deepEqual(
    created.map((options) => options.icon),
    Array(3).fill(path.join(shellDir, 'build', 'icon.ico')),
  )
})

test('the loading, main and error windows carry the packed icon when installed', (t) => {
  const before = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  const resources = path.join(shellDir, 'installed', 'resources')
  Object.defineProperty(process, 'resourcesPath', { value: resources, configurable: true })
  t.after(() => {
    if (before) Object.defineProperty(process, 'resourcesPath', before)
    else delete process.resourcesPath
  })

  const created = openWindows(t, { isPackaged: true })

  assert.deepEqual(
    created.map((options) => options.icon),
    Array(3).fill(path.join(resources, 'icon.ico')),
  )
})

test('the running app takes the identity the installer gives its shortcut', (t) => {
  // Loading main.js opens its log: it must never be the one in this computer's own data folder.
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-icon-'))
  const before = process.env.FINORA_DESKTOP_DATA_DIR
  process.env.FINORA_DESKTOP_DATA_DIR = data
  t.after(() => {
    if (before === undefined) delete process.env.FINORA_DESKTOP_DATA_DIR
    else process.env.FINORA_DESKTOP_DATA_DIR = before
    fs.rmSync(data, { recursive: true, force: true })
  })

  const ids = []
  const app = {
    setName: () => {},
    setPath: () => {},
    setAppUserModelId: (id) => ids.push(id),
    getPath: () => shellDir,
    commandLine: { appendSwitch: () => {} },
    // A second launch: main.js stops right after naming itself, so nothing starts.
    requestSingleInstanceLock: () => false,
    exit: () => {},
  }
  const electron = { app, BrowserWindow: class {}, Menu: {}, session: {}, shell: {}, dialog: {} }
  const load = Module._load
  t.mock.method(Module, '_load', function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest)
  })
  delete require.cache[require.resolve('../src/main')]

  require('../src/main')

  const appId = /^appId: (\S+)$/m.exec(read('electron-builder.yml'))[1]
  assert.deepEqual(ids, [appId])
})
