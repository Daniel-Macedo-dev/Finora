'use strict'

// The restore with the real sequence and the real safety copy, on temporary folders. The API, the
// window's session and the windows are stand-ins. No data folder here has a postmaster.pid, so no
// process is ever listed or signalled.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')

const { createdAtText } = require('../src/backupFormat')
const { listSafetyCopies, makeBackup } = require('../src/backupMake')
const messages = require('../src/messages')
const { readRecord, writeRecord } = require('../src/restoreRecord')
const { createRestoreRun } = require('../src/restoreRun')
const { readState, writeState } = require('../src/state')

const VERSION = '1.0.0'
const PROFILE = 'C:\\Users\\x\\AppData\\Roaming\\Finora'
const CREATED = new Date(2026, 11, 27, 14, 5) // local time, as it is shown
const CREATED_AT = createdAtText(CREATED)
const DATE = '27/12/2026 às 14h05'
const ERASED = ['clearStorageData', 'clearCache', 'clearAuthCache', 'clearCodeCaches']
const SESSION = [['http://127.0.0.1:57431', 'FINORA_SESSION']]

function putData(folder, content) {
  fs.mkdirSync(path.join(folder, 'global'), { recursive: true })
  fs.writeFileSync(path.join(folder, 'PG_VERSION'), '16\n')
  fs.writeFileSync(path.join(folder, 'global', 'pg_control'), content)
}
const control = (folder) => fs.readFileSync(path.join(folder, 'global', 'pg_control'), 'utf8')

/** A Finora directory with data and an unpacked copy, and the restore run over it. */
function world(t, { data = 'before', ...overrides } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-run-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }))
  const paths = {
    pgdata: path.join(dir, 'pgdata'),
    logsDir: path.join(dir, 'logs'),
    stateFile: path.join(dir, 'shell-state.json'),
    beforeRestore: path.join(dir, 'pgdata-before-restore'),
    restoreWork: path.join(dir, 'restore-work'),
    unpacked: path.join(dir, 'restore-work', 'pgdata'),
    safetyDir: path.join(dir, 'restore-safety'),
    recordFile: path.join(dir, 'restore-record.json'),
  }
  if (data) putData(paths.pgdata, data)
  putData(paths.unpacked, 'restored')
  writeState(paths.stateFile, { lastRunVersion: VERSION })

  const w = {
    dir,
    paths,
    events: [],
    boxes: [],
    errors: [],
    logs: [],
    erased: [], // what the session was asked to clear, with the arguments
    removed: [], // every cookie removed, as [url, name]
    opens: true,
    apiStart: async () => {},
    erasing: async () => {},
    removing: async () => {},
  }
  const clear =
    (name) =>
    async (...args) => {
      w.erased.push([name, ...args])
      await new Promise((resolve) => setImmediate(resolve))
      await w.erasing(name)
      w.events.push(`erased ${name}`)
    }
  w.run = createRestoreRun({
    paths,
    appVersion: VERSION,
    profileDir: PROFILE,
    log: (line) => {
      w.logs.push(line)
      if (line.startsWith('COPY OK')) w.events.push('safety copy')
    },
    api: {
      start: async ({ restored }) => {
        w.events.push(`start ${restored ? 'restored' : 'before'}`)
        await w.apiStart(restored)
      },
      stop: async () => w.events.push('api stop'),
    },
    session: {
      ...Object.fromEntries(ERASED.map((name) => [name, clear(name)])),
      flushStorageData: () => w.events.push('flush storage'),
      cookies: {
        flushStore: async () => w.events.push('flush cookies'),
        remove: async (url, name) => {
          await new Promise((resolve) => setImmediate(resolve)) // done only if it is awaited
          w.events.push('cookie removed')
          w.removed.push([url, name])
          await w.removing()
        },
      },
    },
    ui: {
      closeMain: () => w.events.push('close app window'),
      openMain: async () => {
        w.events.push('open app window')
        return w.opens
      },
      showBox: async (text) => {
        w.events.push('box')
        w.boxes.push(text)
        await new Promise((resolve) => setImmediate(resolve)) // the person reads it
        w.stateAtClose = w.state()
      },
      showError: (text) => {
        w.events.push('error window')
        w.errors.push(text)
      },
    },
    ...overrides,
  })
  w.restore = (options) => w.run.run({ createdAt: CREATED_AT, ...options })
  w.state = () => readRecord(paths.recordFile).record?.state ?? readRecord(paths.recordFile).status
  w.safetyFiles = () => (fs.existsSync(paths.safetyDir) ? fs.readdirSync(paths.safetyDir).sort() : [])
  return w
}

test('a good restore: the order, the erasing of the whole profile, and T12 with the date and the path', async (t) => {
  const w = world(t)
  const { renameSync } = fs
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === w.paths.recordFile) w.events.push(`record ${JSON.parse(fs.readFileSync(from, 'utf8')).state}`)
    if (to === w.paths.stateFile) w.events.push('version')
    if ([w.paths.pgdata, w.paths.unpacked].includes(from)) w.events.push(`rename ${path.relative(w.dir, from)}`)
    return renameSync(from, to)
  })

  const result = await w.restore()

  assert.deepEqual(w.events, [
    'record started',
    'close app window',
    'api stop',
    'safety copy',
    'record started', // with the path of the safety copy
    'version',
    'rename pgdata',
    `rename ${path.join('restore-work', 'pgdata')}`,
    'start restored',
    'record confirmed',
    ...ERASED.map((name) => `erased ${name}`),
    'flush storage',
    'flush cookies',
    'record erased',
    'open app window',
    'box',
  ])
  // Every storage and every origin: no options.
  assert.deepEqual(w.erased, [['clearStorageData'], ['clearCache'], ['clearAuthCache'], ['clearCodeCaches', {}]])
  assert.equal(result.text, 'T12')
  assert.ok(w.boxes[0].includes(`Os dados de ${DATE} foram restaurados.`), w.boxes[0])
  assert.ok(w.boxes[0].includes(result.safetyCopy), w.boxes[0])
  assert.equal(control(w.paths.pgdata), 'restored')
  assert.equal(w.stateAtClose, 'erased', 'not seen before the box is closed')
  assert.equal(w.state(), 'missing', 'seen, so the record goes')
})

/** Makes writing the safety copy fail as a full drive does. */
function fullDrive(t) {
  const { open } = fsp
  t.mock.method(fsp, 'open', (file, flags, ...rest) => {
    if (flags === 'wx') return Promise.reject(Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }))
    return open(file, flags, ...rest)
  })
}

test('a safety copy that fails for lack of space: T10, nothing restored', async (t) => {
  const w = world(t)
  fullDrive(t)

  const result = await w.restore()

  assert.equal(result.text, 'T10')
  assert.ok(w.boxes[0].includes(`Faltou espaço em ${path.parse(w.dir).root}`), w.boxes[0])
  assert.deepEqual(w.events, ['close app window', 'api stop', 'start before', 'cookie removed', 'open app window', 'box'])
  assert.deepEqual(w.removed, SESSION)
  assert.equal(control(w.paths.pgdata), 'before')
  assert.deepEqual(w.erased, [])
})

test('a session cookie that cannot be removed is logged and the app window opens all the same', async (t) => {
  const w = world(t)
  fullDrive(t)
  w.removing = async () => Promise.reject(new Error('EIO'))

  await w.restore()

  assert.deepEqual(w.events.slice(-3), ['cookie removed', 'open app window', 'box'])
  assert.deepEqual(w.logs.filter((line) => line.startsWith('SESSION COOKIE')), ['SESSION COOKIE NOT REMOVED EIO'])
})

test('asked in the error window, a safety copy that fails does not stop the restore: T12b', async (t) => {
  const w = world(t)
  fullDrive(t)

  const result = await w.restore({ fromErrorWindow: true })

  assert.equal(result.text, 'T12b')
  assert.ok(w.boxes[0].includes(result.keptDir), w.boxes[0])
  assert.equal(control(result.keptDir), 'before')
  assert.equal(control(w.paths.pgdata), 'restored')
})

test('a restored app that fails, ends or takes too long: T11, the data of before and the offline data', async (t) => {
  for (const [name, start, options] of [
    ['fails or ends', async () => Promise.reject(new Error('the API exited with code 1')), {}],
    ['is not healthy in time', () => new Promise(() => {}), { startTimeoutMs: 30 }],
  ]) {
    await t.test(name, async (t) => {
      const w = world(t, options)
      w.apiStart = (restored) => (restored ? start() : Promise.resolve())

      const result = await w.restore()

      assert.equal(result.text, 'T11')
      assert.deepEqual(w.events.slice(-6), [
        'start restored',
        'api stop',
        'start before',
        'cookie removed',
        'open app window',
        'box',
      ])
      assert.deepEqual(w.removed, SESSION)
      assert.equal(control(w.paths.pgdata), 'before')
      assert.deepEqual(w.erased, [])
      assert.equal(w.state(), 'missing')
    })
  }
})

test('data of before that do not start: T14, or dataInUse when the data lock refused them', async (t) => {
  for (const [code, expected] of [
    [undefined, 'T14'],
    ['DATA_IN_USE', 'dataInUse'],
  ]) {
    await t.test(expected, async (t) => {
      const w = world(t)
      w.apiStart = async (restored) => {
        throw Object.assign(new Error('the API exited'), { code: restored ? undefined : code })
      }

      const result = await w.restore()

      assert.equal(result.text, expected)
      assert.equal(result.apiMayStart, false)
      assert.deepEqual(w.events.slice(-2), ['api stop', 'error window'])
      const copy = path.join(w.paths.safetyDir, w.safetyFiles()[0])
      assert.equal(
        w.errors[0],
        expected === 'T14' ? messages.restore.cannotOpen(copy, w.paths.logsDir) : messages.dataInUse,
      )
      assert.equal(w.state(), 'undone', 'not acknowledged')
    })
  }
})

test('offline data that cannot be erased: T16 in the error window, the API stopped, and again', async (t) => {
  for (const [name, erasing, options] of [
    ['it fails', (what) => (what === 'clearCache' ? Promise.reject(new Error('busy')) : Promise.resolve()), {}],
    ['it does not end', (what) => (what === 'clearCache' ? new Promise(() => {}) : Promise.resolve()), { eraseTimeoutMs: 30 }],
  ]) {
    await t.test(name, async (t) => {
      const w = world(t, options)
      w.erasing = erasing

      const result = await w.restore()

      const text = messages.restore.offlineNotErased(PROFILE, w.paths.logsDir)
      assert.equal(result.text, 'T16')
      assert.deepEqual(w.errors, [text])
      assert.deepEqual(w.events.slice(-2), ['api stop', 'error window'])
      assert.ok(!w.events.includes('open app window') && !w.events.includes('box'))
      assert.equal(w.state(), 'confirmed')

      const next = await w.run.recover()
      assert.deepEqual([next.text, next.apiMayStart, next.message], ['T16', false, text])
    })
  }
})

test('a restore that does not happen leaves the app open, and says why', async (t) => {
  const w = world(t)
  writeRecord(w.paths.recordFile, record('started'))

  const result = await w.restore()

  assert.equal(result.text, 'T11')
  assert.deepEqual(w.events, ['box'])
  assert.deepEqual(w.removed, [], 'the person stays signed in')
})

/** Makes every write of the record fail; the tries on the disk then end at once. */
function recordCannotBeWritten(t, w) {
  const { renameSync } = fs
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === w.paths.recordFile) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
    return renameSync(from, to)
  })
}

test('asked in the error window and refused before the stop: the error window again, with the reason', async (t) => {
  for (const [name, setUp, state] of [
    ['the record cannot be written', recordCannotBeWritten, 'missing'],
    [
      'a folder of an earlier restore is there',
      (t, w) => {
        putData(w.paths.beforeRestore, 'earlier')
        writeRecord(w.paths.recordFile, record('undone'))
      },
      'undone',
    ],
  ]) {
    await t.test(name, async (t) => {
      let now = 0
      const w = world(t, { clock: { now: () => (now += 5_000), sleep: () => {} } })
      setUp(t, w)

      const result = await w.restore({ fromErrorWindow: true })

      assert.deepEqual([result.text, result.apiMayStart], ['T11', true])
      assert.deepEqual(w.events, ['api stop', 'error window'])
      assert.deepEqual(w.errors, [result.message])
      assert.equal(w.state(), state, 'not acknowledged')
      assert.equal(control(w.paths.pgdata), 'before')
    })
  }
})

test('refused before the stop, with data the app may not open: the API is stopped, then the error window', async (t) => {
  const w = world(t)
  putData(w.paths.beforeRestore, 'earlier')
  writeRecord(w.paths.recordFile, record('confirmed'))

  const result = await w.restore() // asked in the running app

  assert.deepEqual([result.text, result.apiMayStart], ['T11', false])
  assert.deepEqual(w.events, ['api stop', 'error window'])
  assert.equal(w.state(), 'confirmed')
})

test('an app window that cannot open: no box, and the result is not taken as seen', async (t) => {
  const w = world(t)
  w.opens = false

  await w.restore()

  assert.deepEqual(w.boxes, [])
  assert.equal(w.state(), 'erased')
})

function record(state, extra = {}) {
  return {
    state,
    hadData: true,
    keep: false,
    previousState: { lastRunVersion: VERSION },
    createdAt: CREATED_AT,
    safetyCopy: null,
    ...extra,
  }
}

test('the text for data of before that do not start names the safety copy only when it is there', (t) => {
  const w = world(t)
  const safetyCopy = path.join(w.dir, 'copy.finora')
  writeRecord(w.paths.recordFile, record('undone', { safetyCopy }))

  assert.equal(w.run.cannotOpen(), messages.restore.cannotOpen(null, w.paths.logsDir))
  fs.writeFileSync(safetyCopy, 'copy')
  assert.equal(w.run.cannotOpen(), messages.restore.cannotOpen(safetyCopy, w.paths.logsDir))
})

/* ---------- the old safety copies ---------- */

const OLD = [1, 2, 3, 4].map((day) => `Finora-antes-de-restaurar-2020-01-0${day}-000000.finora`)
const CHOSEN = 'the-chosen-one.finora' // as old as can be, with the createdAt of the restore

/** Real copies in the safety folder: four old ones and the one that is restored. */
async function withOldCopies(t, options) {
  const w = world(t, options)
  fs.mkdirSync(w.paths.safetyDir, { recursive: true })
  const make = (name, when) =>
    makeBackup({
      pgdata: w.paths.pgdata,
      target: path.join(w.paths.safetyDir, name),
      appVersion: VERSION,
      log: () => {},
      clock: () => when,
    })
  for (const [index, name] of OLD.entries()) await make(name, new Date(Date.UTC(2020, 0, index + 1)))
  await make(CHOSEN, CREATED)
  // Its date is the one of the restore; here that must also be an old one.
  w.createdAt = createdAtText(new Date(Date.UTC(2019, 5, 1)))
  await make(CHOSEN, new Date(w.createdAt))
  w.before = w.safetyFiles()
  return w
}

/** Of the copies that were there before the restore, the ones still there. */
const oldOnes = (w) => w.safetyFiles().filter((name) => w.before.includes(name))
const newestIsNow = (w) => w.restore({ createdAt: w.createdAt })

test('after a restore that worked, the old safety copies go: not the newest 3 nor the restored one', async (t) => {
  const w = await withOldCopies(t)

  const result = await newestIsNow(w)

  assert.equal(result.text, 'T12')
  assert.deepEqual(oldOnes(w), [OLD[2], OLD[3], CHOSEN].sort())
  assert.ok(fs.existsSync(result.safetyCopy))
  assert.equal((await listSafetyCopies(w.paths.safetyDir, VERSION)).length, 4)
})

test('the chosen file is kept while it is there; a chosen file that is gone keeps nothing else', async (t) => {
  let w = await withOldCopies(t)
  await w.restore({ createdAt: w.createdAt, copyPath: path.join(w.paths.safetyDir, OLD[0]) })
  assert.deepEqual(oldOnes(w), [OLD[0], OLD[2], OLD[3], CHOSEN].sort())

  w = await withOldCopies(t)
  await w.restore({ createdAt: w.createdAt, copyPath: path.join(w.dir, 'unplugged.finora') })
  assert.deepEqual(oldOnes(w), [OLD[2], OLD[3], CHOSEN].sort())
})

test('after a restore that kept the folder of before (T12b), the old safety copies go too', async (t) => {
  const w = await withOldCopies(t)
  fullDrive(t)

  const result = await w.restore({ createdAt: w.createdAt, fromErrorWindow: true })

  assert.equal(result.text, 'T12b')
  assert.deepEqual(oldOnes(w), [OLD[1], OLD[2], OLD[3], CHOSEN].sort())
})

test('after a restore that the next start finishes, the old safety copies go too', async (t) => {
  const w = await withOldCopies(t)
  writeRecord(w.paths.recordFile, record('erased', { createdAt: w.createdAt }))

  assert.equal((await w.run.recover()).text, 'T12')
  assert.deepEqual(oldOnes(w), [OLD[1], OLD[2], OLD[3], CHOSEN].sort())
})

test('the safety copy of the restore record stays, also when it cannot be seen for the result', async (t) => {
  let now = 0
  const w = await withOldCopies(t, { clock: { now: () => now, sleep: (ms) => void (now += ms) } })
  // One older than all the others: the rules still take it.
  const older = 'Finora-antes-de-restaurar-2019-01-01-000000.finora'
  fs.copyFileSync(path.join(w.paths.safetyDir, OLD[0]), path.join(w.paths.safetyDir, older))
  w.before = w.safetyFiles()
  const safetyCopy = path.join(w.paths.safetyDir, OLD[0])
  writeRecord(w.paths.recordFile, record('erased', { createdAt: w.createdAt, safetyCopy }))
  const { statSync } = fs
  t.mock.method(fs, 'statSync', (file, ...rest) => {
    const gaveUp = w.logs.some((line) => line.startsWith('RESTORE SAFETY COPY NOT FOUND'))
    if (file === safetyCopy && !gaveUp) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    return statSync(file, ...rest)
  })

  const result = await w.run.recover()

  assert.deepEqual([result.text, result.safetyCopy], ['T12', null])
  assert.deepEqual(oldOnes(w), [...OLD, CHOSEN].sort())
})

test('after a restore that did not work, no safety copy goes', async (t) => {
  for (const [name, setUp, text] of [
    ['the restored app fails', (w) => (w.apiStart = async (restored) => restored && Promise.reject(new Error('x'))), 'T11'],
    ['the offline data stays', (w) => (w.erasing = async () => Promise.reject(new Error('x'))), 'T16'],
  ]) {
    await t.test(name, async (t) => {
      const w = await withOldCopies(t)
      setUp(w)

      assert.equal((await newestIsNow(w)).text, text)
      assert.deepEqual(oldOnes(w), [...OLD, CHOSEN].sort())
    })
  }

  await t.test('an interrupted one, put back at the next start', async (t) => {
    const w = await withOldCopies(t)
    writeRecord(w.paths.recordFile, record('started', { createdAt: w.createdAt }))

    assert.equal((await w.run.recover()).text, 'T11')
    assert.deepEqual(oldOnes(w), [...OLD, CHOSEN].sort())
  })
})

test('a safety copy that cannot be deleted, or a folder that cannot be listed, is only logged', async (t) => {
  await t.test('one that cannot be deleted', async (t) => {
    const w = await withOldCopies(t)
    const { rm } = fsp
    t.mock.method(fsp, 'rm', (file, ...rest) =>
      String(file).endsWith(OLD[1]) ? Promise.reject(new Error('EPERM')) : rm(file, ...rest),
    )

    assert.equal((await newestIsNow(w)).text, 'T12')
    assert.deepEqual(oldOnes(w), [OLD[1], OLD[2], OLD[3], CHOSEN].sort())
    assert.equal(w.logs.filter((line) => line.startsWith('SAFETY COPY NOT DELETED')).length, 1)
    assert.equal(w.boxes.length, 1)
  })

  await t.test('a folder that cannot be listed', async (t) => {
    const w = await withOldCopies(t)
    const { readdir } = fsp
    t.mock.method(fsp, 'readdir', (folder, ...rest) =>
      folder === w.paths.safetyDir ? Promise.reject(new Error('EPERM')) : readdir(folder, ...rest),
    )

    assert.equal((await newestIsNow(w)).text, 'T12')
    assert.deepEqual(oldOnes(w), [...OLD, CHOSEN].sort())
    assert.equal(w.logs.filter((line) => line.startsWith('SAFETY COPIES NOT CHECKED')).length, 1)
    assert.equal(w.boxes.length, 1)
    assert.equal(readState(w.paths.stateFile).lastRunVersion, VERSION)
  })
})
