'use strict'

// The progress window, which holds off closing and quitting, and the app window closing and opening
// again in one run. src/main.js runs with a stand-in for Electron, the port and the API process.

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

const APP_URL = 'http://127.0.0.1:57431'
const UPDATER_EVENTS = ['update-available', 'update-not-available', 'download-progress', 'update-downloaded', 'error']

const settled = () => new Promise((resolve) => setTimeout(resolve, 20))
const page = (win) => decodeURIComponent(win.urls.at(-1))

function setEnv(t, name, value) {
  const before = process.env[name]
  process.env[name] = value
  t.after(() => {
    if (before === undefined) delete process.env[name]
    else process.env[name] = before
  })
}

/** Starts main.js and resolves once the app window is loading. */
async function startShell(t, { isPackaged = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-progress-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const imageDir = path.join(dir, 'api', 'FinoraApi')
  fs.mkdirSync(imageDir, { recursive: true })
  fs.writeFileSync(path.join(imageDir, 'FinoraApi.exe'), '')
  setEnv(t, 'FINORA_DESKTOP_DATA_DIR', dir)
  setEnv(t, 'FINORA_API_IMAGE_DIR', imageDir)
  setEnv(t, 'FINORA_DEV_UPDATE_FEED', 'http://127.0.0.1:1')
  const resources = Object.getOwnPropertyDescriptor(process, 'resourcesPath')
  Object.defineProperty(process, 'resourcesPath', { value: dir, configurable: true })
  t.after(() => {
    if (resources) Object.defineProperty(process, 'resourcesPath', resources)
    else delete process.resourcesPath
  })

  const windows = []
  const boxes = []
  const focused = []
  const open = () => windows.filter((win) => !win.destroyed)
  const state = { quitting: false, quitted: false, shutdownRequests: 0 }
  let started
  const done = new Promise((resolve) => {
    started = resolve
  })

  // As Electron: close() can be refused by 'close' or held by the page; destroy() only emits 'closed'.
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      Object.assign(this, { options, urls: [], destroyed: false, holdsUnload: false, menuRemoved: false })
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: (handler) => {
          this.windowOpen = handler
        },
      })
      windows.push(this)
    }
    static getAllWindows() {
      return open()
    }
    removeMenu() {
      this.menuRemoved = true
    }
    close() {
      if (this.destroyed) return
      let refused = false
      this.emit('close', { preventDefault: () => (refused = true) })
      if (!refused && !this.holdsUnload) this.destroy()
    }
    destroy() {
      if (this.destroyed) return
      this.destroyed = true
      this.emit('closed')
      if (open().length === 0 && !state.quitting) app.emit('window-all-closed')
    }
    isDestroyed() {
      return this.destroyed
    }
    isMinimized() {
      return false
    }
    show() {}
    hide() {}
    focus() {
      focused.push(this)
    }
    loadURL(url) {
      assert.equal(this.destroyed, false, 'a destroyed window loads nothing')
      this.urls.push(url)
      if (url === APP_URL || decodeURIComponent(url).includes('<h1>')) started()
      return Promise.resolve()
    }
  }

  const app = Object.assign(new EventEmitter(), {
    isPackaged,
    setName: () => {},
    setAppUserModelId: () => {},
    setPath: () => {},
    getPath: () => dir,
    getVersion: () => '1.0.0',
    commandLine: { appendSwitch: () => {} },
    requestSingleInstanceLock: () => true,
    whenReady: () => Promise.resolve(),
    exit: (code) => assert.fail(`the app exited with ${code}`),
    quit: () => {
      let refused = false
      app.emit('before-quit', { preventDefault: () => (refused = true) })
      if (refused) return
      state.quitting = true
      for (const win of open()) win.close()
      state.quitted = open().length === 0
      state.quitting = false
    },
  })
  const dialog = {
    showMessageBox: (parent, options) =>
      new Promise((resolve) => {
        const box = { parent, options, up: true }
        box.dismiss = () => {
          box.up = false
          resolve({ response: 0 })
          return settled()
        }
        options.signal?.addEventListener('abort', box.dismiss)
        boxes.push(box)
      }),
  }
  let menu
  const electron = {
    app,
    BrowserWindow,
    dialog,
    ipcMain: new EventEmitter(),
    Menu: { buildFromTemplate: (template) => template, setApplicationMenu: (template) => (menu = template) },
    session: {
      defaultSession: {
        setPermissionRequestHandler: () => {},
        setPermissionCheckHandler: () => {},
        clearStorageData: () => Promise.resolve(),
      },
    },
    shell: {},
    nativeTheme: { shouldUseDarkColors: false },
  }
  const autoUpdater = Object.assign(new EventEmitter(), {
    checks: 0,
    setFeedURL: () => {},
    checkForUpdates() {
      this.checks += 1
      return Promise.resolve(null)
    },
  })

  const load = Module._load
  t.mock.method(Module, '_load', function (request, ...rest) {
    if (request === 'electron') return electron
    if (request === 'electron-updater') return { autoUpdater }
    return load.call(this, request, ...rest)
  })
  const autoChecks = []
  const realSetTimeout = global.setTimeout
  t.mock.method(global, 'setTimeout', (run, ms, ...rest) =>
    ms === 8000 ? autoChecks.push(run) : realSetTimeout(run, ms, ...rest),
  )
  t.mock.method(net, 'createServer', () => {
    const server = new EventEmitter()
    server.listen = (_port, _host, onListening) => process.nextTick(onListening)
    server.close = (onClosed) => onClosed()
    return server
  })
  const child = Object.assign(new EventEmitter(), { pid: 4242 })
  t.mock.method(childProcess, 'spawn', () => child)
  t.mock.method(childProcess, 'spawnSync', () => ({ status: 1 })) // no real process is listed or killed
  t.mock.method(http, 'get', (_url, _options, onResponse) => {
    process.nextTick(() => onResponse({ statusCode: 204, resume: () => {} }))
    return new EventEmitter()
  })
  t.mock.method(http, 'request', (_url, _options, onResponse) =>
    Object.assign(new EventEmitter(), {
      end: () => {
        state.shutdownRequests += 1
        child.emit('exit', 0, null)
        onResponse({ statusCode: 202, resume: () => {} })
      },
    }),
  )

  // main.js hooks the process when it loads; those handlers must not outlive the test.
  const onProcess = t.mock.method(process, 'on', () => process)
  const source = path.resolve(__dirname, '..', 'src') + path.sep
  for (const key of Object.keys(require.cache)) if (key.startsWith(source)) delete require.cache[key]
  const main = require('../src/main')
  onProcess.mock.restore()
  require('../src/config').STOP_TIMEOUT_MS = 1
  await done

  const shellWindows = require('../src/windows')
  const appWindow = windows.at(-1)
  return {
    main,
    windows: shellWindows,
    messages: require('../src/messages'),
    app,
    appWindow,
    autoUpdater,
    autoChecks,
    boxes,
    focused,
    open,
    state,
    created: windows,
    quitFromMenu: () => menu[0].submenu.at(-1).click(),
    secondLaunch: () => app.emit('second-instance'),
    apiExits: () => child.emit('exit', 1, null),
    log: () => fs.readFileSync(path.join(dir, 'logs', 'shell.log'), 'utf8'),
  }
}

/** The app window painted, then the progress window over it. */
async function inProgress(t, key = 'backup', options) {
  const shell = await startShell(t, options)
  shell.appWindow.emit('ready-to-show')
  shell.windows.showProgress(shell.messages.progress[key])
  return { ...shell, progress: shell.created.at(-1) }
}

const boxesUp = (shell) => shell.boxes.filter((box) => box.up)

test('the four texts, letter by letter', async (t) => {
  const { messages } = await startShell(t)

  assert.deepEqual(messages.progress, {
    backup: 'Fazendo a cópia de segurança\u2026\nNão desligue o computador.',
    check: 'Conferindo o arquivo\u2026',
    restore: 'Restaurando a cópia de segurança\u2026\nNão desligue o computador.',
  })
  assert.equal(messages.waitToClose, 'Espere terminar. O Finora não pode ser fechado agora.')
})

test('while a progress text shows, closing and quitting are refused with the wait box', async (t) => {
  for (const key of ['backup', 'check', 'restore']) {
    await t.test(key, async (t) => {
      const shell = await inProgress(t, key)
      const { progress, appWindow } = shell
      for (const line of shell.messages.progress[key].split('\n')) assert.ok(page(progress).includes(`<p>${line}</p>`))

      for (const [what, attempt] of [
        ['the progress window', () => progress.close()],
        ['the app window', () => appWindow.close()],
        ['Sair', () => shell.quitFromMenu()],
      ]) {
        attempt()

        assert.deepEqual(shell.open(), [appWindow, progress], what)
        assert.equal(shell.state.quitted, false, what)
        assert.equal(boxesUp(shell).length, 1, what)
        assert.equal(shell.boxes.at(-1).options.message, shell.messages.waitToClose, what)
        await shell.boxes.at(-1).dismiss()
      }
      assert.equal(shell.state.shutdownRequests, 0, 'the API keeps running')

      shell.windows.closeProgress()
      shell.quitFromMenu()
      await settled()

      assert.equal(shell.state.shutdownRequests, 1)
      assert.equal(shell.state.quitted, true)
      assert.equal(shell.boxes.length, 3)
    })
  }
})

test('the shutdown of Windows is not held by a progress window', async (t) => {
  const shell = await inProgress(t)

  for (const win of [shell.appWindow, shell.progress]) {
    for (const name of ['query-session-end', 'session-end']) {
      win.emit(name, { preventDefault: () => assert.fail(`${name} was held`) })
    }
  }
  assert.equal(shell.boxes.length, 0)
})

test('one wait box, however many times the quit is asked', async (t) => {
  const shell = await inProgress(t)

  shell.quitFromMenu()
  shell.quitFromMenu()
  shell.appWindow.close()

  assert.equal(shell.boxes.length, 1)
})

test('asked to close again with the wait box up, the progress window comes to the front', async (t) => {
  const shell = await inProgress(t)

  shell.appWindow.close()
  assert.deepEqual(shell.focused, [], 'the box of the first time is in front by itself')

  for (const attempt of [() => shell.appWindow.close(), () => shell.progress.close(), () => shell.quitFromMenu()]) {
    shell.focused.length = 0
    attempt()

    assert.deepEqual(shell.focused, [shell.progress])
    assert.equal(shell.boxes.length, 1)
  }
})

test('a load cut short by the closing of the app window opens no error window', async (t) => {
  const shell = await inProgress(t)
  const { appWindow } = shell
  shell.windows.closeMain()
  const count = shell.created.length

  appWindow.webContents.emit('did-fail-load', {}, -2, 'ERR_FAILED', APP_URL, true)

  assert.equal(shell.created.length, count)
})

test('a progress window closed by the flow takes its wait box, and the next refusal shows one again', async (t) => {
  const shell = await inProgress(t)
  shell.appWindow.close()

  shell.windows.closeProgress()
  await settled()
  assert.equal(boxesUp(shell).length, 0)

  shell.windows.showProgress(shell.messages.progress.restore)
  shell.appWindow.close()
  await settled()
  shell.appWindow.close()

  assert.equal(shell.boxes.length, 2)
  assert.equal(boxesUp(shell).length, 1)
})

test('the next text goes to the same window, and a second launch reaches it', async (t) => {
  const shell = await inProgress(t, 'check')

  shell.windows.showProgress(shell.messages.progress.restore)
  shell.secondLaunch()

  assert.equal(shell.open().length, 2)
  assert.ok(page(shell.progress).includes('Restaurando'))
  assert.equal(shell.focused.at(-1), shell.progress)
})

test('the progress window is as locked down as the loading window', async (t) => {
  const shell = await inProgress(t)
  const loading = shell.created[0]
  const { progress } = shell

  assert.ok(page(loading).includes(shell.messages.loading))
  assert.deepEqual(progress.options, loading.options)
  assert.deepEqual(progress.options.webPreferences, { nodeIntegration: false, contextIsolation: true, sandbox: true })
  assert.equal(progress.menuRemoved, true)
  assert.deepEqual(progress.windowOpen({ url: APP_URL }), { action: 'deny' })
  for (const name of ['will-navigate', 'will-redirect']) {
    let prevented = false
    progress.webContents.emit(name, { preventDefault: () => (prevented = true) }, APP_URL)
    assert.equal(prevented, true, name)
  }
  assert.ok(page(progress).includes('class="spin"'))
  assert.equal(page(progress).split('<body>')[0], page(loading).split('<body>')[0])
})

test('the app window closes and opens again in one run, with the updater prepared once', async (t) => {
  const shell = await inProgress(t, 'restore', { isPackaged: true })
  const first = shell.appWindow
  first.holdsUnload = true // the page's beforeunload

  shell.windows.closeMain()

  assert.equal(first.destroyed, true)
  assert.equal(shell.windows.getMain(), null)
  assert.equal(shell.boxes.length, 0)

  shell.main.openMain()
  const second = shell.created.at(-1)
  second.emit('ready-to-show')
  shell.windows.closeProgress()

  assert.equal(shell.windows.getMain(), second)
  assert.equal(second.urls.at(-1), APP_URL)
  assert.deepEqual(second.options, first.options)
  assert.equal(shell.state.quitted, false)
  assert.equal(shell.state.shutdownRequests, 0)
  assert.equal(shell.log().match(/MAIN WINDOW OPEN /g).length, 2)
  for (const name of UPDATER_EVENTS) assert.equal(shell.autoUpdater.listenerCount(name), 1, name)
  assert.equal(shell.autoChecks.length, 1)
})

test('a window opened again that fails to load shows the error window, as the first one does', async (t) => {
  const shell = await inProgress(t)
  shell.windows.closeMain()
  shell.main.openMain()

  shell.created.at(-1).webContents.emit('did-fail-load', {}, -102, 'ERR_CONNECTION_REFUSED', APP_URL, true)

  assert.equal(shell.open().length, 1)
  assert.ok(page(shell.open()[0]).includes(shell.messages.loadFailed('').split('.')[0]))
})

test('an error while the progress window is open replaces it too, and can be closed', async (t) => {
  const shell = await inProgress(t)
  shell.appWindow.close()

  shell.apiExits()
  await settled()

  const [error, ...others] = shell.open()
  assert.deepEqual(others, [])
  assert.ok(page(error).includes('O Finora parou inesperadamente'))
  assert.equal(boxesUp(shell).length, 0)

  shell.windows.showProgress(shell.messages.progress.check)
  assert.deepEqual(shell.open(), [error], 'no progress window behind the error')
  error.close()
  await settled()

  assert.equal(shell.state.quitted, true)
})

test('a progress window opened after the quit was accepted does not hold it', async (t) => {
  const shell = await startShell(t)
  shell.appWindow.emit('ready-to-show')

  shell.quitFromMenu()
  shell.windows.showProgress(shell.messages.progress.backup)
  await settled()

  assert.equal(shell.state.quitted, true)
  assert.equal(shell.boxes.length, 0)
})

test('with no progress window, the second launch, closing and quitting are as before', async (t) => {
  for (const [name, leave] of [
    ['closing the window', (shell) => shell.appWindow.close()],
    ['Sair', (shell) => shell.quitFromMenu()],
  ]) {
    await t.test(name, async (t) => {
      const shell = await startShell(t)
      shell.appWindow.emit('ready-to-show')
      shell.secondLaunch()
      assert.equal(shell.focused.at(-1), shell.appWindow)

      leave(shell)
      await settled()

      assert.equal(shell.state.shutdownRequests, 1)
      assert.equal(shell.state.quitted, true)
      assert.equal(shell.boxes.length, 0)
    })
  }

  await t.test('the error window', async (t) => {
    const shell = await startShell(t)
    shell.appWindow.emit('ready-to-show')

    shell.apiExits()
    shell.secondLaunch()

    assert.equal(shell.open().length, 1)
    assert.equal(shell.focused.at(-1), shell.open()[0])
    assert.equal(shell.boxes.length, 0)
  })
})
