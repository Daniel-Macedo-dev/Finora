'use strict'

// Loads src/updater.js with stand-ins for Electron, electron-updater and the integrity gate
// (test/updateGate.test.js covers the real one): how an update shares the one operation at a time.

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const Module = require('node:module')

const messages = require('../src/messages')
const { createOperationLock } = require('../src/operation')

const T18 = 'Já há uma cópia, uma restauração ou uma atualização em andamento. Espere terminar.'
const EVENTS = ['update-available', 'update-not-available', 'download-progress', 'update-downloaded', 'error']

const settle = () => new Promise((resolve) => setImmediate(resolve))

/**
 * An updater of an installed app. `boxes` records each message box, with whether the lock was
 * held when it was shown. `answer(options)` answers a question: 0 is "yes".
 */
function setup(t, { lock = createOperationLock(), answer = () => 0, feed = null, gate = {}, beforeInstall } = {}) {
  for (const [name, value] of [['FINORA_DEV_UPDATE_FEED', feed], ['FINORA_DEV_UPDATE_AUTOACCEPT', null]]) {
    const before = process.env[name]
    if (value === null) delete process.env[name]
    else process.env[name] = value
    t.after(() => {
      if (before === undefined) delete process.env[name]
      else process.env[name] = before
    })
  }

  const boxes = []
  const log = []
  const calls = { checks: 0, downloads: 0, installs: 0, resets: 0 }
  const download = {}
  const autoUpdater = Object.assign(new EventEmitter(), {
    setFeedURL: () => {},
    updateInfoAndProvider: {
      provider: { resolveFiles: () => [{ url: new URL('http://127.0.0.1/Finora-Setup-2.0.0.exe') }] },
    },
    checkForUpdates() {
      calls.checks += 1
      this.emit('update-available', { version: '2.0.0' })
      return Promise.resolve({ isUpdateAvailable: true })
    },
    downloadUpdate() {
      calls.downloads += 1
      return new Promise((resolve, reject) => Object.assign(download, { resolve, reject }))
    },
    quitAndInstall: () => {
      calls.installs += 1
    },
  })

  const createUpdateGate = ({ install }) => ({
    prepare: async () => true,
    onDownloaded: async () => {
      if (gate.refuses) return false
      await install()
      return true
    },
    checkInstaller: async () => null,
    consumeInstallerRefusal: () => gate.installerRefusal ?? null,
    reset: () => {
      calls.resets += 1
    },
    ...gate.override,
  })

  const electron = {
    app: { isPackaged: true, getVersion: () => '1.0.0' },
    dialog: {
      showMessageBox: async (...args) => {
        const options = args.at(-1)
        boxes.push({ ...options, held: lock?.isBusy() ?? false })
        return { response: options.type === 'question' ? await answer(options) : 0 }
      },
    },
  }
  const stands = {
    electron,
    'electron-updater': { autoUpdater },
    './updateGate': {
      configureAutoUpdater: () => {},
      createUpdateGate,
      fetchSignature: () => {},
      hashFileBase64: () => {},
      removeUpdateFiles: () => {},
      resolvePublicKeys: () => ['key'],
      signatureUrlFor: (url) => new URL(`${url.href}.sig`),
    },
  }
  const load = Module._load
  t.mock.method(Module, '_load', function (request, ...rest) {
    return Object.hasOwn(stands, request) ? stands[request] : load.call(this, request, ...rest)
  })
  delete require.cache[require.resolve('../src/updater')]
  const { createUpdater } = require('../src/updater')
  const updater = createUpdater({
    log: (line) => log.push(line),
    getWindow: () => null,
    beforeInstall: beforeInstall ?? (async () => {}),
    operation: lock ?? undefined,
  })

  return { updater, autoUpdater, lock, boxes, log, calls, download }
}

/** An update the person said "yes" to, downloading. */
async function accepted(t, options) {
  const shell = setup(t, options)
  shell.updater.init()
  await shell.updater.check(true)
  await settle()
  assert.equal(shell.calls.downloads, 1)
  assert.equal(shell.lock.isBusy(), true, 'the update holds the lock from the "yes"')
  return shell
}

const said = (boxes) => boxes.map((box) => box.message)

test('without the lock the updater says what it always said', async (t) => {
  let answer
  const { updater, boxes, calls } = setup(t, { lock: null, answer: () => new Promise((resolve) => (answer = resolve)) })

  await updater.check(true)
  updater.init()
  await updater.check(true)
  await settle()
  await updater.check(true)

  assert.deepEqual(said(boxes), [
    messages.update.notInstalled,
    messages.update.available('2.0.0'),
    messages.update.busy,
  ])
  answer(0)
  await settle()
  assert.equal(calls.downloads, 1)
})

test('the setup runs once, however many times the main window opens', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { updater, autoUpdater, calls } = setup(t, { feed: 'http://127.0.0.1:1/' })

  for (let opening = 0; opening < 3; opening += 1) {
    updater.init()
    updater.scheduleAutoCheck()
  }
  t.mock.timers.tick(60_000)

  for (const event of EVENTS) assert.equal(autoUpdater.listenerCount(event), 1, event)
  assert.equal(calls.checks, 1)
})

test('while a copy or a restore runs, a manual check says so and an automatic one is skipped', async (t) => {
  for (const installed of [true, false]) {
    await t.test(installed ? 'installed' : 'before the setup', async (t) => {
      const { updater, lock, boxes, calls } = setup(t)
      if (installed) updater.init()
      lock.begin()

      await updater.check(false)
      assert.deepEqual(boxes, [])
      await updater.check(true)

      assert.deepEqual(said(boxes), [T18])
      assert.equal(boxes[0].title, 'Finora')
      assert.equal(calls.checks, 0)
    })
  }
})

test('an automatic check that finds an update while a copy runs asks nothing', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { updater, autoUpdater, lock, boxes, calls } = setup(t, { feed: 'http://127.0.0.1:1/' })
  let release
  const found = autoUpdater.checkForUpdates.bind(autoUpdater)
  autoUpdater.checkForUpdates = () => {
    release ??= lock.begin() // the copy starts while the check is on the way
    return found()
  }
  updater.init()

  updater.scheduleAutoCheck()
  t.mock.timers.tick(60_000)
  await settle()

  assert.deepEqual(boxes, [])
  assert.equal(calls.downloads, 0)
  assert.equal(calls.resets, 1)
  assert.equal(lock.isBusy(), true, 'the lock of the copy stays')

  release()
  await updater.check(true)
  await settle()
  assert.equal(calls.checks, 2, 'the updater is free to check again')
})

test('"yes" while a copy or a restore holds the lock downloads nothing and says so', async (t) => {
  const lock = createOperationLock()
  let release
  const answer = () => {
    release ??= lock.begin() // started from the menu while the question was on screen
    return 0
  }
  const { updater, boxes, calls } = setup(t, { lock, answer })
  updater.init()

  await updater.check(true)
  await settle()

  assert.deepEqual(said(boxes), [messages.update.available('2.0.0'), T18])
  assert.equal(calls.downloads, 0)
  assert.equal(calls.resets, 1)
  assert.equal(lock.isBusy(), true, 'the lock of the other operation stays')

  release()
  await updater.check(true)
  await settle()
  assert.equal(calls.downloads, 1, 'the updater is free to check again')
})

test('"later" never takes the lock', async (t) => {
  const { updater, lock, calls } = setup(t, { answer: () => 1 })
  updater.init()

  await updater.check(true)
  await settle()

  assert.equal(calls.downloads, 0)
  assert.equal(lock.isBusy(), false)
})

test('while an update runs, nothing else starts and a check says so', async (t) => {
  const { updater, lock, boxes, calls } = await accepted(t)
  const before = boxes.length

  await updater.check(false)
  assert.equal(boxes.length, before)
  await updater.check(true)

  assert.equal(said(boxes).at(-1), T18)
  assert.equal(lock.begin(), null)
  assert.equal(calls.checks, 1)
})

test('a failed download frees the lock', async (t) => {
  const { lock, download } = await accepted(t)

  download.reject(new Error('net::ERR_CONNECTION_RESET'))
  await settle()

  assert.equal(lock.isBusy(), false)
})

test('an installer the gate refused frees the lock before the message', async (t) => {
  await t.test('refused while downloading', async (t) => {
    const { lock, boxes, download } = await accepted(t, { gate: { installerRefusal: 'bad signature' } })

    download.reject(new Error('not signed'))
    await settle()

    assert.equal(boxes.at(-1).message, messages.update.refused)
    assert.equal(boxes.at(-1).held, false)
    assert.equal(lock.isBusy(), false)
  })

  await t.test('refused once downloaded', async (t) => {
    const { autoUpdater, lock, boxes, calls } = await accepted(t, { gate: { refuses: true } })

    autoUpdater.emit('update-downloaded', { version: '2.0.0' })
    await settle()

    assert.equal(boxes.at(-1).message, messages.update.refused)
    assert.equal(boxes.at(-1).held, false)
    assert.equal(lock.isBusy(), false)
    assert.equal(calls.installs, 0)
  })
})

test('an error event frees the lock of the update', async (t) => {
  const { autoUpdater, lock } = await accepted(t)

  autoUpdater.emit('error', new Error('boom'))

  assert.equal(lock.isBusy(), false)
})

test('a failure of the update never frees the lock of a copy', async (t) => {
  const { updater, autoUpdater, lock, calls } = setup(t, { gate: { refuses: true } })
  updater.init()
  lock.begin()

  autoUpdater.emit('error', new Error('boom'))
  autoUpdater.emit('update-downloaded', { version: '2.0.0' })
  await settle()

  assert.equal(calls.installs, 0)
  assert.equal(lock.isBusy(), true)
})

test('after an update fails the updater is free to check again', async (t) => {
  const downloaded = ({ autoUpdater }) => autoUpdater.emit('update-downloaded', { version: '2.0.0' })
  const stopFails = async () => {
    throw new Error('stop failed')
  }
  for (const [name, options, fail] of [
    ['the download failed', {}, ({ download }) => download.reject(new Error('net'))],
    ['an error event', {}, ({ autoUpdater }) => autoUpdater.emit('error', new Error('boom'))],
    ['the downloaded installer was refused', { gate: { refuses: true } }, downloaded],
    ['the install failed', { beforeInstall: stopFails }, downloaded],
  ]) {
    await t.test(name, async (t) => {
      const shell = await accepted(t, options)

      fail(shell)
      await settle()
      await shell.updater.check(true)
      await settle()

      assert.equal(shell.calls.checks, 2, shell.boxes.at(-1).message)
    })
  }
})

test('an install that fails frees the lock', async (t) => {
  await t.test('the API did not stop', async (t) => {
    const beforeInstall = async () => {
      throw new Error('stop failed')
    }
    const { autoUpdater, lock } = await accepted(t, { beforeInstall })

    autoUpdater.emit('update-downloaded', { version: '2.0.0' })
    await settle()

    assert.equal(lock.isBusy(), false)
  })

  await t.test('the installer did not start', async (t) => {
    const { autoUpdater, lock } = await accepted(t)
    autoUpdater.quitAndInstall = () => {
      throw new Error('spawn failed')
    }

    autoUpdater.emit('update-downloaded', { version: '2.0.0' })
    await settle()

    assert.equal(lock.isBusy(), false)
  })
})

test('a download that throws at once frees the lock and the updater', async (t) => {
  const { updater, autoUpdater, lock, log, calls } = setup(t)
  autoUpdater.downloadUpdate = () => {
    throw new Error('no provider')
  }
  updater.init()

  await updater.check(true)
  await settle()

  assert.equal(lock.isBusy(), false)
  assert.ok(log.includes('UPDATE available handler failed no provider'), log.join('\n'))

  await updater.check(true)
  await settle()
  assert.equal(calls.checks, 2)
})

test('a handler that throws while dealing with a failure still frees the lock', async (t) => {
  const broken = () => {
    throw new Error('gate broke')
  }

  await t.test('the download failure', async (t) => {
    const { lock, download, log } = await accepted(t, { gate: { override: { consumeInstallerRefusal: broken } } })

    download.reject(new Error('net'))
    await settle()

    assert.equal(lock.isBusy(), false)
    assert.ok(log.includes('UPDATE download failure not handled gate broke'), log.join('\n'))
  })

  await t.test('the error event', async (t) => {
    const { autoUpdater, lock } = await accepted(t, { gate: { override: { reset: broken } } })

    assert.throws(() => autoUpdater.emit('error', new Error('boom')), /gate broke/)

    assert.equal(lock.isBusy(), false)
  })
})

test('the lock stays with an update whose installer started: the app is closing', async (t) => {
  const { autoUpdater, lock, calls } = await accepted(t)

  autoUpdater.emit('update-downloaded', { version: '2.0.0' })
  await settle()

  assert.equal(calls.installs, 1)
  assert.equal(lock.isBusy(), true)
})
