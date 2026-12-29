'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { requirePostgresStopped } = require('../src/processes')
const { readRecord, writeRecord } = require('../src/restoreRecord')
const { createRestoreSwap, defaultRequireStopped } = require('../src/restoreSwap')
const { readState, writeState } = require('../src/state')

// Real folders, with a fake process around them. Every change on disk, of the version and of the
// offline data is one step; `cut(n)` kills the process after n steps: from then on nothing has any
// effect and everything throws, so no `catch` in the module can repair what it left.

const DATA = {
  before: { PG_VERSION: '16\n', 'global/pg_control': 'control \x00\xff', 'base/1/1234': 'rows of before', 'pg_notify/': '' },
  restored: { PG_VERSION: '16\n', 'global/pg_control': 'control of the copy', 'base/1/1234': 'restored rows' },
  older: { PG_VERSION: '16\n', 'global/pg_control': 'older control', 'base/1/99': 'rows of an earlier restore' },
}
const PREVIOUS = '1.2.0'
const RUNNING = '1.3.0'
const CREATED_AT = '2026-01-01T10:00:00Z'
const NOW = new Date(2026, 0, 2, 3, 4, 5).getTime() // local time, as in the names

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-swap-test-'))
test.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }))

// One folder for every case, so that equal states of the disk have equal content.
const dir = path.join(root, 'Finora')
const paths = {
  pgdata: path.join(dir, 'pgdata'),
  beforeRestore: path.join(dir, 'pgdata-before-restore'),
  restoreWork: path.join(dir, 'restore-work'),
  unpacked: path.join(dir, 'restore-work', 'pgdata'),
  safetyDir: path.join(dir, 'restore-safety'),
  recordFile: path.join(dir, 'restore-record.json'),
  stateFile: path.join(dir, 'shell-state.json'),
}
const DATA_FOLDERS = [paths.pgdata, paths.beforeRestore, paths.unpacked]
const EARLIER = path.join(paths.safetyDir, 'earlier.finora') // the safety copy of an earlier restore
const GONE = path.join(paths.safetyDir, 'gone.finora') // never there

function put(folder, tree) {
  fs.mkdirSync(folder, { recursive: true })
  for (const [name, content] of Object.entries(tree)) {
    const target = path.join(folder, name)
    fs.mkdirSync(name.endsWith('/') ? target : path.dirname(target), { recursive: true })
    if (!name.endsWith('/')) fs.writeFileSync(target, content, 'latin1')
  }
}

/** { 'a/b': bytes, 'empty/': '' } of a folder, or null when it is not there. */
function tree(folder, prefix = '') {
  if (!fs.existsSync(folder)) return null
  const found = {}
  for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
    const name = prefix + entry.name
    if (!entry.isDirectory()) found[name] = fs.readFileSync(path.join(folder, entry.name), 'latin1')
    else {
      const inside = tree(path.join(folder, entry.name), `${name}/`)
      Object.assign(found, Object.keys(inside).length ? inside : { [`${name}/`]: '' })
    }
  }
  return found
}

const print = (value) => JSON.stringify(value && Object.fromEntries(Object.entries(value).sort()))
const same = (folder, data) => print(tree(folder)) === print(DATA[data])

function removeHalf(folder) {
  const names = Object.keys(tree(folder)).filter((name) => !name.endsWith('/'))
  for (const name of names.slice(0, Math.ceil(names.length / 2))) fs.rmSync(path.join(folder, name))
}

const record = (state, extra = {}) => ({
  state,
  hadData: true,
  keep: false,
  previousState: { lastRunVersion: PREVIOUS },
  createdAt: CREATED_AT,
  safetyCopy: null,
  ...extra,
})

/** A Finora directory and the process working on it. */
function world({ data = 'before', before, halfBefore = false, record: initial, ...options } = {}) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  fs.mkdirSync(dir)
  if (data) put(paths.pgdata, DATA[data])
  if (before) put(paths.beforeRestore, DATA[before])
  if (halfBefore) removeHalf(paths.beforeRestore)
  if (initial) writeRecord(paths.recordFile, initial)
  if (initial?.safetyCopy === EARLIER) put(paths.safetyDir, { 'earlier.finora': print(DATA.older) })
  writeState(paths.stateFile, { lastRunVersion: initial?.state === 'started' ? RUNNING : PREVIOUS })
  put(paths.unpacked, DATA.restored)

  let left = Infinity
  let dead = false
  const alive = () => {
    if (dead) throw new Error('the process was killed')
  }
  const step = () => {
    if (left === 0) dead = true
    alive()
    left -= 1
  }

  const w = {
    offline: 'all',
    now: NOW,
    starts: [],
    stops: 0,
    copies: 0,
    logs: [],
    events: [], // what was done, in order; "flush" is the flush of the record
    violations: [],
    confirmed: false, // whether "confirmed" ever reached the disk
    healthy: true,
    beforeStarts: true,
    copyError: null,
    inUse: () => false,
    fault: () => {},
    cut(steps) {
      left = steps
      dead = false
    },
    revive: () => w.cut(Infinity),
    get dead() {
      return dead
    },
  }

  const stateOnDisk = () => readRecord(paths.recordFile).record?.state
  const demand = (condition, what) => {
    if (!condition) w.violations.push(what)
  }
  /** What must hold at every rename and removal. */
  function watch(operation, from, to) {
    w.fault(operation, from, to)
    if (DATA_FOLDERS.includes(from) && fs.existsSync(from)) {
      demand(w.checked === from, `${operation} of ${path.basename(from)} without the PostgreSQL check`)
      w.checked = null
    }
    if (from === paths.beforeRestore && to !== paths.pgdata) {
      const state = stateOnDisk()
      const unrecorded = operation === 'rename' && !fs.existsSync(paths.recordFile)
      demand(state === 'erased' || unrecorded, `${operation} of the folder of before with record ${state}`)
    }
    if (operation === 'rm' && from === paths.beforeRestore && fs.existsSync(from)) {
      const copy = readRecord(paths.recordFile).record?.safetyCopy
      demand(Boolean(copy) && fs.existsSync(copy) && fs.statSync(copy).isFile(), 'folder of before removed without its copy')
    }
    if (operation === 'rm' && from.startsWith(paths.safetyDir)) {
      demand(from.endsWith('.partial'), `removal of ${path.basename(from)} in the safety folder`)
    }
  }

  const recordHandles = new Set()
  const disk = {
    openSync(file, flags) {
      step()
      const handle = fs.openSync(file, flags)
      recordHandles.delete(handle)
      if (file === paths.recordFile && flags === 'r+') recordHandles.add(handle)
      return handle
    },
    writeFileSync: (...args) => (step(), fs.writeFileSync(...args)),
    // Durability is not what a killed process tests; the order of the flushes is, below.
    fsyncSync(handle) {
      step()
      if (recordHandles.has(handle)) w.events.push('flush')
    },
    closeSync: (handle) => {
      fs.closeSync(handle)
      alive()
    },
    mkdirSync: (...args) => (step(), fs.mkdirSync(...args)),
    renameSync(from, to) {
      alive()
      watch('rename', from, to)
      const next = to === paths.recordFile ? JSON.parse(fs.readFileSync(from, 'utf8')).state : null
      step()
      fs.renameSync(from, to)
      if (next === 'confirmed') w.confirmed = true
      if (next) w.events.push(`write ${next}`)
      else if (DATA_FOLDERS.includes(from)) w.events.push(`rename ${path.basename(from)}`)
    },
    rmSync(target, options) {
      alive()
      watch('rm', target)
      if (!fs.existsSync(target)) return
      if (DATA_FOLDERS.includes(target) || target === paths.recordFile) w.events.push(`rm ${path.basename(target)}`)
      if (fs.statSync(target).isDirectory()) {
        step()
        removeHalf(target)
      }
      step()
      fs.rmSync(target, options)
    },
    readFileSync: (...args) => (alive(), fs.readFileSync(...args)),
    lstatSync: (...args) => (alive(), fs.lstatSync(...args)),
    readdirSync: (...args) => (alive(), fs.readdirSync(...args)),
    statSync: (...args) => (alive(), fs.statSync(...args)),
  }

  w.options = {
    paths,
    runningVersion: RUNNING,
    disk,
    clock: {
      now: () => w.now,
      sleep: async (ms) => {
        w.now += ms
      },
    },
    log: (line) => w.logs.push(line),
    writeState: (state) => (step(), writeState(paths.stateFile, state), w.events.push('version')),
    async makeSafetyCopy(destination) {
      step()
      w.copies += 1
      fs.writeFileSync(`${destination}.partial`, print(tree(paths.pgdata)))
      if (w.copyError) throw w.copyError
      step()
      fs.renameSync(`${destination}.partial`, destination)
    },
    async startApi({ restored }) {
      alive()
      w.starts.push(restored ? 'restored' : 'before')
      w.events.push('start')
      demand(!restored || same(paths.pgdata, 'restored'), 'restored start without the restored data')
      if (!(restored ? w.healthy : w.beforeStarts)) throw new Error('the API ended')
    },
    async stopApi() {
      alive()
      w.stops += 1
    },
    async eraseOfflineData() {
      demand(stateOnDisk() === 'confirmed', `erasing with record ${stateOnDisk()}`)
      step()
      w.events.push('erase')
      w.offline = 'half'
      step()
      w.offline = 'none'
    },
    requireStopped(folder) {
      alive()
      if (w.inUse(folder)) throw Object.assign(new Error('the data lock is not free'), { code: 'DATA_IN_USE' })
      w.checked = folder
    },
    ...options,
  }
  w.swap = createRestoreSwap(w.options)
  return w
}

/** What the app does with "Restaurar", to the closing of the result box. */
async function restore(w, { fromErrorWindow = false } = {}) {
  const result =
    (await w.swap.clearLeftover()) ??
    (await w.swap.beginRestore({ createdAt: CREATED_AT })) ??
    (await w.swap.runRestore({ fromErrorWindow }))
  await w.swap.acknowledge()
  return result
}

async function nextStart(w) {
  const result = await w.swap.recover()
  await w.swap.acknowledge()
  return result
}

/** Forward failures of one rename or removal: `times` of them, then it works. */
function failing(w, operation, matches, times = Infinity) {
  let left = times
  w.failures = 0
  w.fault = (done, from, to) => {
    if (done !== operation || !matches(from, to) || left === 0) return
    left -= 1
    w.failures += 1
    throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
  }
}

const folders = (folder) => (fs.existsSync(folder) ? fs.readdirSync(folder) : [])
const keptFolders = () => folders(paths.safetyDir).filter((name) => name.startsWith('pgdata-'))
const copies = () => folders(paths.safetyDir).filter((name) => name.endsWith('.finora'))
const partials = () => folders(paths.safetyDir).filter((name) => name.endsWith('.partial'))
const somewhereInSafety = (data) =>
  copies().some((name) => fs.readFileSync(path.join(paths.safetyDir, name), 'utf8') === print(DATA[data])) ||
  keptFolders().some((name) => same(path.join(paths.safetyDir, name), data))
const versionOnDisk = () => readState(paths.stateFile).lastRunVersion
const stateOnDisk = () => readRecord(paths.recordFile).record?.state ?? readRecord(paths.recordFile).status

// ---------------------------------------------------------------------------------------------
// Every interruption, from every start and with every outcome.

const STARTS = {
  'with data': {},
  'without a data folder': { data: null },
  'with a left-over folder': { before: 'older', record: record('erased', { safetyCopy: EARLIER }) },
  'with a half removed left-over folder': {
    before: 'older',
    halfBefore: true,
    record: record('erased', { safetyCopy: EARLIER }),
  },
  'with a left-over folder to keep': { before: 'older', record: record('erased', { keep: true }) },
  'with a left-over folder that has no record': { before: 'older' },
}

const COPY = {
  'the safety copy works': {},
  'the safety copy fails': { copyFails: true },
  'the safety copy fails, asked in the start-error window': { copyFails: true, fromErrorWindow: true },
}

/** The data of before is whole somewhere; offline data goes only after "confirmed". */
function always(w, start, label) {
  assert.deepEqual(w.violations, [], label)
  if (start.data !== null) {
    assert.ok(same(paths.pgdata, 'before') || same(paths.beforeRestore, 'before') || somewhereInSafety('before'), label)
  }
  if (w.offline !== 'all') assert.ok(['missing', 'confirmed', 'erased'].includes(stateOnDisk()), label)
  // A left-over folder that must survive is never removed.
  if (start.before && (!start.record || start.record.keep)) {
    assert.ok(same(paths.beforeRestore, 'older') || somewhereInSafety('older'), label)
  }
}

/** The row of the recovery table that applies to what is on disk. */
function expectedText() {
  const found = readRecord(paths.recordFile).record
  if (!found || found.shown) return null
  if (found.state === 'started' || found.state === 'undone') return found.hadData ? 'T11' : 'T11b'
  return found.keep ? 'T12b' : 'T12'
}

/** The next start, not interrupted, and what must hold after it. */
async function settle(w, start, label) {
  w.revive()
  const text = expectedText()
  const result = await nextStart(w)
  assert.equal(result.text, text, label)
  assert.equal(result.apiMayStart, true, label)

  always(w, start, label)
  assert.equal(stateOnDisk(), 'missing', label)
  if (start.before && !start.record && fs.existsSync(paths.beforeRestore)) {
    assert.ok(same(paths.beforeRestore, 'older'), label) // cut before it was moved away
  } else {
    assert.equal(fs.existsSync(paths.beforeRestore), false, label)
  }
  assert.equal(fs.existsSync(paths.restoreWork), false, label)
  assert.deepEqual(partials(), [], label)

  if (w.confirmed) {
    assert.ok(same(paths.pgdata, 'restored'), label)
    assert.equal(w.offline, 'none', label)
    assert.equal(versionOnDisk(), RUNNING, label)
    if (start.data !== null) assert.ok(somewhereInSafety('before'), label)
  } else {
    if (start.data === null) assert.equal(fs.existsSync(paths.pgdata), false, label)
    else assert.ok(same(paths.pgdata, 'before'), label)
    assert.equal(w.offline, 'all', label)
    assert.equal(versionOnDisk(), PREVIOUS, label)
  }
}

const explored = new Set() // disk states whose recovery was already interrupted at every step

/** Every folder and file of the Finora directory, to put the same disk back. */
const save = () =>
  fs.readdirSync(dir, { recursive: true }).map((name) => {
    const target = path.join(dir, name)
    return [name, fs.statSync(target).isDirectory() ? null : fs.readFileSync(target)]
  })

function load(snapshot) {
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 })
  fs.mkdirSync(dir)
  for (const [name, content] of snapshot) {
    const target = path.join(dir, name)
    fs.mkdirSync(content === null ? target : path.dirname(target), { recursive: true })
    if (content !== null) fs.writeFileSync(target, content)
  }
}

/**
 * What the recovery can see of the disk. It never reads the temp file of the record or of the
 * state, only removes restore-work, and never enters a folder an earlier restore kept, so their
 * content does not make another case.
 */
function seenByRecovery() {
  const unread = (name, content) =>
    name.endsWith('.tmp') ||
    name.startsWith('restore-work/') ||
    (name.startsWith('restore-safety/pgdata-') && Object.values(DATA.older).includes(content))
  const files = Object.entries(tree(dir)).filter(([name, content]) => !unread(name, content))
  return [files.sort(), fs.existsSync(paths.restoreWork)]
}

async function interruptEverywhere(startName, copyName, healthy) {
  const start = STARTS[startName]
  const { copyFails, fromErrorWindow } = COPY[copyName]
  const interrupted = async (cut) => {
    const w = world(start)
    w.healthy = healthy
    if (copyFails) w.copyError = new Error('a file of the data folder cannot be read')
    w.cut(cut)
    await restore(w, { fromErrorWindow }).catch((error) => assert.ok(w.dead, error.stack))
    return w
  }
  /** A new process over the disk as the dead one left it, without running the restore again. */
  const reopen = (snapshot, offline, confirmed) => {
    const w = world(start)
    load(snapshot)
    return Object.assign(w, { offline, confirmed })
  }

  for (let cut = 0; ; cut += 1) {
    assert.ok(cut < 200, 'the sequence does not end')
    const label = `${startName}; ${copyName}; healthy=${healthy}; cut=${cut}`
    let w = await interrupted(cut)
    const finished = !w.dead
    always(w, start, label)

    const key = JSON.stringify([start.data, seenByRecovery(), w.offline, w.confirmed])
    if (!explored.has(key)) {
      explored.add(key)
      const { offline, confirmed } = w
      const snapshot = save()
      for (let second = 0; ; second += 1) {
        w = reopen(snapshot, offline, confirmed)
        w.cut(second)
        await nextStart(w).catch((error) => assert.ok(w.dead, error.stack))
        const recovered = !w.dead
        always(w, start, `${label}; recovery cut=${second}`)
        await settle(w, start, `${label}; recovery cut=${second}`)
        if (recovered) break
      }
    } else {
      await settle(w, start, label)
    }
    if (finished) return
  }
}

for (const startName of Object.keys(STARTS)) {
  test(`every interruption ends with whole data: ${startName}`, async () => {
    const copyNames = STARTS[startName].data === null ? [Object.keys(COPY)[0]] : Object.keys(COPY)
    for (const copyName of copyNames) {
      for (const healthy of [true, false]) await interruptEverywhere(startName, copyName, healthy)
    }
  })
}

// ---------------------------------------------------------------------------------------------
// Results of the restore and their values.

const SAFETY_NAME = 'Finora-antes-de-restaurar-2026-01-02-030405'

test('a restore that works: the data, the version, the safety copy and T12', async () => {
  const w = world()
  writeState(paths.stateFile, { lastRunVersion: PREVIOUS, other: 'kept' })
  const result = await restore(w)
  const safetyCopy = path.join(paths.safetyDir, `${SAFETY_NAME}.finora`)
  assert.deepEqual(result, { text: 'T12', createdAt: CREATED_AT, safetyCopy, apiMayStart: true, menu: false })
  assert.ok(same(paths.pgdata, 'restored'))
  assert.equal(fs.readFileSync(safetyCopy, 'utf8'), print(DATA.before))
  assert.deepEqual(readState(paths.stateFile), { lastRunVersion: RUNNING, other: 'kept' })
  assert.deepEqual(w.starts, ['restored'])
  assert.equal(w.offline, 'none')
  assert.equal(stateOnDisk(), 'missing')
  assert.equal(fs.existsSync(paths.beforeRestore), false)
  assert.equal(fs.existsSync(paths.restoreWork), false)
  assert.deepEqual(w.violations, [])
})

test('the safety copy takes a free name', async () => {
  const w = world()
  put(paths.safetyDir, { [`${SAFETY_NAME}.finora`]: 'first', [`${SAFETY_NAME}-2.finora`]: 'second' })
  const result = await restore(w)
  assert.equal(path.basename(result.safetyCopy), `${SAFETY_NAME}-3.finora`)
  assert.equal(fs.readFileSync(path.join(paths.safetyDir, `${SAFETY_NAME}.finora`), 'utf8'), 'first')
})

test('a folder kept because the safety copy failed gives T12b with its place', async () => {
  const w = world()
  w.copyError = new Error('unreadable file')
  const result = await restore(w, { fromErrorWindow: true })
  const keptDir = path.join(paths.safetyDir, 'pgdata-2026-01-02-030405')
  assert.deepEqual(result, { text: 'T12b', createdAt: CREATED_AT, keptDir, apiMayStart: true, menu: false })
  assert.ok(same(keptDir, 'before'))
})

test('with no data folder there is no safety copy and no second line', async () => {
  const w = world({ data: null })
  const result = await restore(w)
  assert.deepEqual(result, { text: 'T12', createdAt: CREATED_AT, safetyCopy: null, apiMayStart: true, menu: false })
  assert.equal(w.copies, 0)
})

test('a failed safety copy: nothing restored, T10 with the reason, the data of before opened', async () => {
  for (const [error, values] of [
    [Object.assign(new Error('no space'), { code: 'ENOSPC' }), { reason: 'noSpace', drive: path.parse(dir).root }],
    [new Error('cannot read'), { reason: 'log' }],
  ]) {
    const w = world()
    w.copyError = error
    const result = await restore(w)
    assert.deepEqual(result, { text: 'T10', ...values, apiMayStart: true, menu: false })
    assert.deepEqual(w.starts, ['before'])
    assert.ok(same(paths.pgdata, 'before'))
    assert.equal(versionOnDisk(), PREVIOUS)
    assert.equal(stateOnDisk(), 'missing')
    assert.deepEqual(partials(), [])
    assert.equal(fs.existsSync(paths.restoreWork), false)
  }
})

test('a restored app that does not start: put back, started, T11 or T11b', async () => {
  for (const [data, text] of [['before', 'T11'], [null, 'T11b']]) {
    const w = world({ data })
    w.healthy = false
    const result = await restore(w)
    assert.deepEqual(result, { text, interrupted: false, apiMayStart: true, menu: false })
    assert.deepEqual(w.starts, ['restored', 'before'])
    assert.ok(w.stops >= 1)
    assert.equal(versionOnDisk(), PREVIOUS)
    if (data) assert.ok(same(paths.pgdata, 'before'))
    else assert.equal(fs.existsSync(paths.pgdata), false)
    assert.equal(w.offline, 'all')
    assert.equal(fs.existsSync(paths.restoreWork), false)
  }
})

test('a restored app that is not healthy in time is stopped and the data put back', async () => {
  const startApi = ({ restored }) => (restored ? new Promise(() => {}) : Promise.resolve())
  const w = world({ startApi, startTimeoutMs: 20 })
  const result = await restore(w)
  assert.equal(result.text, 'T11')
  assert.ok(w.stops >= 1)
  assert.ok(same(paths.pgdata, 'before'))
})

test('data of before that do not start either: T14 or T14b with the menu, nothing deleted', async () => {
  let w = world()
  w.healthy = false
  w.beforeStarts = false
  let result = await restore(w)
  const safetyCopy = path.join(paths.safetyDir, `${SAFETY_NAME}.finora`)
  assert.deepEqual(result, { text: 'T14', safetyCopy, apiMayStart: false, menu: true })
  assert.ok(same(paths.pgdata, 'before'))
  assert.ok(fs.existsSync(safetyCopy))

  w = world()
  w.copyError = new Error('unreadable file')
  w.beforeStarts = false
  result = await restore(w)
  assert.deepEqual(result, { text: 'T14b', safetyCopy: null, apiMayStart: false, menu: true })
  assert.ok(same(paths.pgdata, 'before'))
})

test('the next start after an interruption says so, and never starts the API itself', async () => {
  for (const [hadData, text] of [[true, 'T11'], [false, 'T11b']]) {
    const disk = hadData ? { data: 'restored', before: 'before' } : { data: null }
    const w = world({ ...disk, record: record('started', { hadData }) })
    const result = await w.swap.recover()
    assert.deepEqual(result, { text, interrupted: true, apiMayStart: true, menu: false })
    assert.deepEqual(w.starts, [])
    assert.equal(versionOnDisk(), PREVIOUS)
    // Not acknowledged: the same text once more, then the record goes.
    assert.deepEqual(await w.swap.recover(), result)
    await w.swap.acknowledge()
    assert.equal(stateOnDisk(), 'missing')
  }
})

test('the result of a failed restore that was not shown is not called an interruption', async () => {
  const w = world()
  w.healthy = false
  await w.swap.beginRestore({ createdAt: CREATED_AT })
  await w.swap.runRestore()
  assert.equal(stateOnDisk(), 'undone')
  assert.equal((await w.swap.recover()).interrupted, false)
})

// ---------------------------------------------------------------------------------------------
// The record before the restore.

test('the started record holds what the recovery needs', async () => {
  const w = world()
  assert.equal(await w.swap.beginRestore({ createdAt: CREATED_AT }), null)
  assert.deepEqual(readRecord(paths.recordFile).record, record('started'))
})

test('no started record while a folder of before exists or a restore is unfinished', async () => {
  for (const [options, apiMayStart] of [
    [{ before: 'older', record: record('erased') }, true],
    [{ record: record('confirmed') }, false],
    [{ record: record('started') }, true],
  ]) {
    const w = world(options)
    const initial = readRecord(paths.recordFile)
    const result = await w.swap.beginRestore({ createdAt: CREATED_AT })
    assert.deepEqual(result, { text: 'T11', interrupted: false, apiMayStart, menu: false })
    assert.deepEqual(readRecord(paths.recordFile), initial)
    assert.equal(fs.existsSync(paths.restoreWork), false)
  }
})

test('the left-over folder of an earlier restore is removed, or moved when it must stay', async () => {
  let w = world({ before: 'older', record: record('erased', { safetyCopy: EARLIER }) })
  assert.equal(await w.swap.clearLeftover(), null)
  assert.equal(fs.existsSync(paths.beforeRestore), false)
  assert.deepEqual(keptFolders(), [])
  assert.deepEqual(w.violations, [])

  for (const initial of [record('erased', { keep: true }), undefined]) {
    w = world({ before: 'older', record: initial })
    assert.equal(await w.swap.clearLeftover(), null)
    assert.equal(fs.existsSync(paths.beforeRestore), false)
    assert.deepEqual(keptFolders(), ['pgdata-2026-01-02-030405'])
    assert.ok(somewhereInSafety('older'))
    assert.ok(same(paths.pgdata, 'before'))
    assert.deepEqual(w.violations, [])
  }
})

test('a folder of before that is not a finished left-over is not touched', async () => {
  for (const options of [
    { before: 'older', record: record('started') },
    { before: 'older', record: record('confirmed') },
    { before: 'older', data: null },
    { before: 'older', data: null, record: record('erased') },
  ]) {
    const w = world(options)
    assert.equal((await w.swap.clearLeftover()).text, 'T11')
    assert.ok(same(paths.beforeRestore, 'older'))
  }
  const w = world({ before: 'older' })
  fs.writeFileSync(paths.recordFile, 'not json')
  assert.equal((await w.swap.clearLeftover()).text, 'T11')
  assert.ok(same(paths.beforeRestore, 'older'))
})

// ---------------------------------------------------------------------------------------------
// Renames and removals that fail.

const from = (folder) => (source) => source === folder

test('a rename or removal that fails 3 times and then works changes nothing', async () => {
  const cases = [
    ['rename', paths.pgdata, {}, 'T12'],
    ['rename', paths.unpacked, {}, 'T12'],
    ['rm', paths.beforeRestore, {}, 'T12'],
    ['rm', paths.pgdata, { healthy: false }, 'T11'],
    ['rename', paths.beforeRestore, { healthy: false }, 'T11'],
    ['rename', paths.beforeRestore, { copyError: new Error('x'), fromErrorWindow: true }, 'T12b'],
    ['rename', `${paths.recordFile}.tmp`, {}, 'T12'],
    ['rm', paths.restoreWork, {}, 'T12'],
  ]
  for (const [operation, folder, { fromErrorWindow, ...changes }, text] of cases) {
    const w = world()
    Object.assign(w, changes)
    failing(w, operation, from(folder), 3)
    const result = await restore(w, { fromErrorWindow })
    const label = `${operation} ${path.basename(folder)} ${text}`
    assert.equal(w.failures, 3, label)
    assert.equal(result.text, text, label)
    assert.ok(w.now > NOW, label)
    assert.deepEqual(w.violations, [], label)
  }
})

test('a forward rename that never works: T11 and the data of before untouched', async () => {
  for (const folder of [paths.pgdata, paths.unpacked]) {
    const w = world()
    failing(w, 'rename', from(folder))
    const result = await restore(w)
    assert.equal(result.text, 'T11')
    assert.ok(w.now - NOW >= 10_000, 'tried for 10 seconds')
    assert.ok(w.now - NOW < 12_000)
    assert.ok(same(paths.pgdata, 'before'))
    assert.equal(versionOnDisk(), PREVIOUS)
    assert.deepEqual(w.starts, ['before'])
  }
})

test('a put-back that cannot rename or remove: T14, no menu, nothing of before removed', async () => {
  for (const [operation, folder] of [['rename', paths.beforeRestore], ['rm', paths.pgdata]]) {
    const w = world()
    w.healthy = false
    failing(w, operation, from(folder))
    const safetyCopy = path.join(paths.safetyDir, `${SAFETY_NAME}.finora`)
    const stuck = { text: 'T14', safetyCopy, apiMayStart: false, menu: false }
    assert.deepEqual(await restore(w), stuck, operation)
    assert.ok(same(paths.beforeRestore, 'before'), operation)
    assert.deepEqual(w.starts, ['restored'], operation)
    assert.deepEqual(await nextStart(w), stuck, operation)
    assert.ok(same(paths.beforeRestore, 'before'), operation)

    w.fault = () => {}
    assert.equal((await nextStart(w)).text, 'T11', operation)
    assert.ok(same(paths.pgdata, 'before'), operation)
  }
})

test('a folder of before that cannot be removed: T12, and tried again at the next start', async () => {
  const w = world()
  failing(w, 'rm', from(paths.beforeRestore))
  assert.equal((await restore(w)).text, 'T12')
  assert.ok(same(paths.beforeRestore, 'before'))
  assert.equal(stateOnDisk(), 'erased')
  assert.equal((await nextStart(w)).text, null) // T12 was seen
  assert.equal(stateOnDisk(), 'erased')
  w.fault = () => {}
  assert.equal((await nextStart(w)).text, null)
  assert.equal(fs.existsSync(paths.beforeRestore), false)
  assert.equal(stateOnDisk(), 'missing')
})

test('a folder to keep that cannot be moved stays where it is, and T12b says where', async () => {
  const w = world()
  w.copyError = new Error('unreadable file')
  failing(w, 'rename', from(paths.beforeRestore))
  const result = await restore(w, { fromErrorWindow: true })
  assert.equal(result.text, 'T12b')
  assert.equal(result.keptDir, paths.beforeRestore)
  assert.ok(same(paths.beforeRestore, 'before'))
  w.fault = () => {}
  assert.equal((await nextStart(w)).text, null) // T12b was seen; the move is made quietly
  assert.ok(somewhereInSafety('before'))
  assert.equal(fs.existsSync(paths.beforeRestore), false)
})

test('a left-over folder that cannot be removed or moved: no restore, T11', async () => {
  for (const [operation, initial] of [
    ['rm', record('erased', { safetyCopy: EARLIER })],
    ['rename', record('erased', { keep: true })],
    ['rename', undefined],
  ]) {
    const w = world({ before: 'older', record: initial })
    failing(w, operation, from(paths.beforeRestore))
    assert.equal((await restore(w)).text, 'T11')
    assert.ok(same(paths.beforeRestore, 'older'))
    assert.ok(same(paths.pgdata, 'before'))
    assert.deepEqual(w.starts, [])
  }
})

// ---------------------------------------------------------------------------------------------
// Confirming and erasing.

/** Fails the replacing of the record with one of this state, before or after it happens. */
function failWriteOf(w, state, { replaced = false } = {}) {
  const rename = w.options.disk.renameSync
  w.options.disk.renameSync = (source, target) => {
    const match = target === paths.recordFile && JSON.parse(fs.readFileSync(source, 'utf8')).state === state
    if (match && replaced) rename(source, target)
    if (match) throw new Error('EIO')
    rename(source, target)
  }
}

test('when writing "confirmed" fails, the record on disk decides', async () => {
  let w = world()
  failWriteOf(w, 'confirmed')
  assert.equal((await restore(w)).text, 'T11')
  assert.ok(same(paths.pgdata, 'before'))
  assert.equal(w.offline, 'all')

  w = world()
  failWriteOf(w, 'confirmed', { replaced: true })
  assert.equal((await restore(w)).text, 'T12')
  assert.ok(same(paths.pgdata, 'restored'))
  assert.equal(w.offline, 'none')
})

test('offline data that cannot be erased: T16, the folder of before stays, retried at the next start', async () => {
  for (const eraseOfflineData of [async () => { throw new Error('busy') }, () => new Promise(() => {})]) {
    const w = world({ eraseOfflineData, eraseTimeoutMs: 20 })
    const result = await restore(w)
    assert.deepEqual(result, { text: 'T16', apiMayStart: false, menu: false })
    assert.equal(stateOnDisk(), 'confirmed')
    assert.ok(same(paths.beforeRestore, 'before'))
    assert.equal(w.stops, 1)
    assert.deepEqual(await nextStart(w), result)
  }
  const w = world({ before: 'before', data: 'restored', record: record('confirmed', { safetyCopy: EARLIER }) })
  assert.equal((await nextStart(w)).text, 'T12')
  assert.equal(w.offline, 'none')
})

test('when writing "erased" fails: T16, and the folder of before stays', async () => {
  const w = world()
  failWriteOf(w, 'erased')
  assert.equal((await restore(w)).text, 'T16')
  assert.equal(stateOnDisk(), 'confirmed')
  assert.ok(same(paths.beforeRestore, 'before'))
})

test('a confirmed restore with no data folder keeps the folder of before', async () => {
  for (const state of ['confirmed', 'erased']) {
    const w = world({ data: null, before: 'before', record: record(state) })
    const result = await nextStart(w)
    assert.deepEqual(result, { text: 'T14b', safetyCopy: null, apiMayStart: false, menu: false })
    assert.ok(same(paths.beforeRestore, 'before'))
    assert.equal(w.offline, 'all')
  }
})

test('a data folder that should be there and is not is never a first use', async () => {
  for (const state of ['started', 'undone', 'erased']) {
    const w = world({ data: null, record: record(state) })
    for (const start of ['first', 'second']) {
      const result = await nextStart(w) // shown and acknowledged, and still not over
      assert.equal(result.text, 'T14b', `${state} ${start}`)
      assert.equal(result.apiMayStart, false, `${state} ${start}`)
      assert.equal(stateOnDisk(), state)
    }
  }
})

// ---------------------------------------------------------------------------------------------
// A record that cannot be read, or is not there.

test('an unreadable record with a folder of before: nothing is touched, the API must not start', async () => {
  const w = world({ data: 'restored', before: 'before' })
  fs.writeFileSync(paths.recordFile, '{"state":')
  const untouched = print(tree(dir))
  assert.deepEqual(await nextStart(w), { text: 'T14b', safetyCopy: null, apiMayStart: false, menu: false })
  assert.equal(print(tree(dir)), untouched)
})

test('an unreadable record without a folder of before is removed and the data opens', async () => {
  const w = world()
  fs.writeFileSync(paths.recordFile, '{"state":')
  assert.deepEqual(await nextStart(w), { text: null, apiMayStart: true, menu: false })
  assert.equal(stateOnDisk(), 'missing')
  assert.ok(same(paths.pgdata, 'before'))
})

test('no record: restore-work and partial safety copies go, everything else stays', async () => {
  const w = world({ before: 'older' })
  put(paths.safetyDir, {
    'a.finora': 'copy',
    'b.finora.partial': 'half',
    'pgdata-2025-01-01-000000/PG_VERSION': '16\n',
  })
  assert.deepEqual(await nextStart(w), { text: null, apiMayStart: true, menu: false })
  assert.equal(fs.existsSync(paths.restoreWork), false)
  assert.deepEqual(folders(paths.safetyDir).sort(), ['a.finora', 'pgdata-2025-01-01-000000'])
  assert.ok(same(paths.beforeRestore, 'older'))
  assert.ok(same(paths.pgdata, 'before'))
})

test('no record, a folder of before and no data folder: not a first use, T14b', async () => {
  const w = world({ data: null, before: 'before' })
  const untouched = print(tree(dir))
  assert.deepEqual(await nextStart(w), { text: 'T14b', safetyCopy: null, apiMayStart: false, menu: false })
  assert.equal(print(tree(dir)), untouched)
})

test('no record and no folder at all is a first use', async () => {
  const w = world({ data: null })
  assert.deepEqual(await nextStart(w), { text: null, apiMayStart: true, menu: false })
})

// ---------------------------------------------------------------------------------------------
// PostgreSQL stopped and the data lock free.

const IN_USE = { text: 'dataInUse', apiMayStart: false, menu: false }

test('data in use before the safety copy: no copy, nothing touched, no record left', async () => {
  const w = world()
  w.inUse = (folder) => folder === paths.pgdata
  assert.deepEqual(await restore(w), IN_USE)
  assert.equal(w.copies, 0)
  assert.ok(same(paths.pgdata, 'before'))
  assert.equal(versionOnDisk(), PREVIOUS)
  assert.equal(stateOnDisk(), 'missing')
  assert.deepEqual(w.starts, [])
})

test('data in use at the first rename: the version is undone and the record removed', async () => {
  const w = world()
  let checks = 0
  w.inUse = (folder) => folder === paths.pgdata && (checks += 1) > 1
  assert.deepEqual(await restore(w), IN_USE)
  assert.ok(same(paths.pgdata, 'before'))
  assert.equal(versionOnDisk(), PREVIOUS)
  assert.equal(stateOnDisk(), 'missing')
})

test('a data copy that finds the data in use says so', async () => {
  const w = world()
  w.copyError = Object.assign(new Error('in use'), { code: 'DATA_IN_USE' })
  assert.deepEqual(await restore(w, { fromErrorWindow: true }), IN_USE)
  assert.ok(same(paths.pgdata, 'before'))
})

test('data in use in a put-back, a recovery or a left-over: nothing is touched', async () => {
  let w = world()
  w.healthy = false
  w.inUse = (folder) => folder === paths.beforeRestore
  assert.deepEqual(await restore(w), IN_USE)
  assert.ok(same(paths.beforeRestore, 'before'))
  assert.ok(same(paths.pgdata, 'restored'))
  assert.deepEqual(w.starts, ['restored'])

  for (const [options, folder] of [
    [{ data: 'restored', before: 'before', record: record('started') }, paths.beforeRestore],
    [{ data: 'restored', before: 'before', record: record('started') }, paths.pgdata],
    [{ data: 'restored', before: 'before', record: record('erased', { safetyCopy: 'a copy' }) }, paths.beforeRestore],
    [{ before: 'older', record: record('erased') }, paths.beforeRestore],
    [{ before: 'older', record: record('erased', { keep: true }) }, paths.beforeRestore],
    [{ before: 'older', record: record('erased', { safetyCopy: EARLIER }) }, paths.beforeRestore],
    [{ before: 'older' }, paths.beforeRestore],
  ]) {
    w = world(options)
    w.inUse = (checked) => checked === folder
    const untouched = print(tree(dir))
    if (options.record) {
      assert.deepEqual(await w.swap.recover(), IN_USE)
      assert.equal(print(tree(dir)), untouched)
    }
    if (options.record?.state !== 'started') {
      assert.deepEqual(await w.swap.clearLeftover(), IN_USE)
      assert.equal(print(tree(dir)), untouched)
    }
  }
})

/** The data lock is not free for `ms` from the first look at it for which `from()` is true. */
function lockHeld(w, ms, from = () => true) {
  let since
  w.inUse = () => from() && w.now - (since ??= w.now) < ms
}

/** As lockHeld, for the data folder alone: a look at another folder finds the lock free. */
function lockHeldOnData(w, ms, from) {
  let since
  w.inUse = (folder) => folder === paths.pgdata && from() && w.now - (since ??= w.now) < ms
}

test('a data lock still held after the restored API stopped is waited for: T11 in the same run', async () => {
  const w = world()
  w.healthy = false
  // Only the removal of the restored data meets the lock: it must wait by itself.
  lockHeldOnData(w, 3_000, () => w.stops > 0)
  assert.deepEqual(await restore(w), { text: 'T11', interrupted: false, apiMayStart: true, menu: false })
  assert.deepEqual(w.starts, ['restored', 'before'])
  assert.ok(same(paths.pgdata, 'before'))
  assert.ok(w.now - NOW >= 3_000)
  assert.deepEqual(w.violations, [])
})

test('a data lock taken after the safety copy is waited for by the rename', async () => {
  const w = world()
  lockHeldOnData(w, 3_000, () => w.copies > 0)
  assert.equal((await restore(w)).text, 'T12')
  assert.ok(same(paths.pgdata, 'restored'))
  assert.ok(w.now - NOW >= 3_000)
  assert.deepEqual(w.violations, [])
})

test('a PostgreSQL check that refuses for another reason is not waited for', async () => {
  let looks = 0
  const w = world({
    requireStopped() {
      looks += 1
      throw new Error('PostgreSQL is still running and could not be stopped')
    },
  })
  assert.deepEqual(await restore(w), IN_USE)
  assert.equal(looks, 1)
  assert.equal(w.now - NOW, 0)
  assert.ok(same(paths.pgdata, 'before'))
  assert.equal(w.copies, 0)
})

test('a data lock that stays held after the restored API stopped: dataInUse after 10 s', async () => {
  const w = world()
  w.healthy = false
  lockHeld(w, Infinity, () => w.stops > 0)
  assert.deepEqual(await restore(w), IN_USE)
  assert.equal(w.now - NOW, 10_000)
  assert.ok(same(paths.pgdata, 'restored'))
  assert.ok(same(paths.beforeRestore, 'before'))
  assert.equal(stateOnDisk(), 'started')
  assert.deepEqual(w.starts, ['restored'])
})

test('a data lock held for a moment before a write is waited for', async () => {
  for (const [options, act, text] of [
    [{}, restore, 'T12'],
    [{ before: 'older' }, (w) => w.swap.clearLeftover(), null],
    [{ before: 'older', record: record('erased', { safetyCopy: EARLIER }) }, (w) => w.swap.clearLeftover(), null],
    [{ data: 'restored', before: 'before', record: record('started') }, nextStart, 'T11'],
    [{ data: 'restored', before: 'before', record: record('erased', { safetyCopy: EARLIER }) }, nextStart, 'T12'],
  ]) {
    const w = world(options)
    lockHeld(w, 3_000)
    const result = await act(w)
    assert.equal(result?.text ?? null, text)
    assert.ok(w.now - NOW >= 3_000, String(text))
    assert.deepEqual(w.violations, [])
  }
})

test('a data lock that stays held is looked at for 10 seconds and said once', async () => {
  for (const [options, act] of [
    [{}, restore],
    [{ before: 'older' }, (w) => w.swap.clearLeftover()],
    [{ data: 'restored', before: 'before', record: record('started') }, nextStart],
    [{ data: 'restored', before: 'before', record: record('erased', { safetyCopy: EARLIER }) }, nextStart],
  ]) {
    let looks = 0
    const w = world({
      ...options,
      requireStopped(folder, log) {
        looks += 1
        log('POSTGRES LEFT RUNNING')
        throw Object.assign(new Error('the data lock is not free'), { code: 'DATA_IN_USE' })
      },
    })
    const data = () => print({ pgdata: print(tree(paths.pgdata)), before: print(tree(paths.beforeRestore)) })
    const untouched = data()
    assert.deepEqual(await act(w), IN_USE)
    assert.equal(w.now - NOW, 10_000)
    assert.ok(looks > 1)
    assert.equal(data(), untouched)
    assert.equal(w.copies, 0)
    assert.equal(w.logs.filter((line) => line === 'POSTGRES LEFT RUNNING').length, 1)
    assert.equal(w.logs.filter((line) => line.startsWith('RESTORE DATA IN USE')).length, 1)
  }
})

test('the PostgreSQL check is the strict one of the cold backup by default', () => {
  assert.equal(defaultRequireStopped, requirePostgresStopped)
})

// ---------------------------------------------------------------------------------------------
// Repeated and half done operations.

test('an interrupted run is not run again: that is for the recovery', async () => {
  for (const data of [null, 'restored']) {
    const w = world({ data, before: 'before', record: record('started') })
    w.copyError = new Error('nothing to copy')
    const untouched = print(tree(dir))
    assert.deepEqual(await w.swap.runRestore(), { text: 'T14b', safetyCopy: null, apiMayStart: false, menu: false })
    assert.equal(print(tree(dir)), untouched)
    assert.deepEqual(w.starts, [])
  }
})

test('the record stays while the version of before could not be written back', async () => {
  let writes = 0
  const w = world({
    writeState(state) {
      writes += 1
      if (writes > 1) throw new Error('EPERM')
      writeState(paths.stateFile, state)
    },
  })
  let checks = 0
  w.inUse = (folder) => folder === paths.pgdata && (checks += 1) > 1
  assert.deepEqual(await restore(w), IN_USE)
  assert.equal(stateOnDisk(), 'started')
  assert.ok(same(paths.pgdata, 'before'))
})

test('a cleanup or a record removal that never works changes no result', async () => {
  for (const folder of [paths.restoreWork, paths.recordFile]) {
    const w = world()
    failing(w, 'rm', from(folder))
    assert.equal((await restore(w)).text, 'T12', path.basename(folder))
    assert.ok(w.failures > 1, 'tried again')
    assert.ok(same(paths.pgdata, 'restored'))
  }
  const w = world()
  fs.writeFileSync(paths.recordFile, 'not json')
  failing(w, 'rm', from(paths.recordFile))
  assert.equal((await nextStart(w)).text, 'T14b')
  assert.ok(same(paths.pgdata, 'before'))
})

// ---------------------------------------------------------------------------------------------
// The record is on the disk before the next step on disk.

const diskError = (code) => Object.assign(new Error(code), { code })

/** Fails the flush of the record while it has this state: the new record is already in place. */
function failFlush(w, state, times = Infinity) {
  const { openSync, fsyncSync } = w.options.disk
  const handles = new Set()
  let left = times
  w.options.disk.openSync = (file, flags) => {
    const handle = openSync(file, flags)
    handles.delete(handle)
    if (file === paths.recordFile && flags === 'r+') handles.add(handle)
    return handle
  }
  w.options.disk.fsyncSync = (handle) => {
    if (handles.has(handle) && left > 0 && stateOnDisk() === state) {
      left -= 1
      throw diskError('EIO')
    }
    fsyncSync(handle)
  }
  return () => {
    left = 0
  }
}

test('the record is flushed right after each replacement, before anything else is done', async () => {
  for (const [options, changes, fromErrorWindow] of [
    [{}, {}],
    [{}, { healthy: false }],
    [{}, { copyError: new Error('unreadable file') }, true],
    [{ data: null }, {}],
    [{ data: null }, { healthy: false }],
    [{ before: 'older', record: record('erased', { keep: true }) }, {}],
  ]) {
    const w = world(options)
    Object.assign(w, changes)
    await restore(w, { fromErrorWindow })
    const writes = w.events.flatMap((event, index) => (event.startsWith('write ') ? [index] : []))
    assert.ok(writes.length >= 2)
    for (const index of writes) assert.equal(w.events[index + 1], 'flush', w.events.join(', '))
  }
})

test('a record left by a process that died is flushed before anything is done with it', async () => {
  for (const options of [
    { data: 'restored', before: 'before', record: record('started') },
    { data: 'restored', record: record('started', { hadData: false }) },
    { record: record('undone') },
    { data: 'restored', before: 'before', record: record('confirmed', { safetyCopy: EARLIER }) },
    { data: 'restored', before: 'before', record: record('erased', { safetyCopy: EARLIER }) },
    { data: 'restored', before: 'before', record: record('erased', { keep: true }) },
    { data: 'restored', record: record('erased') },
  ]) {
    for (const entry of options.record.state === 'erased' && options.before ? ['recover', 'clearLeftover'] : ['recover']) {
      const w = world(options)
      await w.swap[entry]()
      await w.swap.acknowledge()
      const step = w.events.findIndex((event) => /^(erase|rename |rm |version)/.test(event))
      const flush = w.events.indexOf('flush')
      assert.ok(flush >= 0 && (step < 0 || flush < step), `${entry} ${options.record.state}: ${w.events.join(', ')}`)
    }
  }
})

test('a "started" record that cannot be flushed is removed: the restore does not happen', async () => {
  for (const data of ['before', null]) {
    const w = world({ data })
    failFlush(w, 'started')
    const result = await w.swap.beginRestore({ createdAt: CREATED_AT })
    assert.deepEqual(result, { text: 'T11', interrupted: false, apiMayStart: true, menu: false })
    assert.equal(stateOnDisk(), 'missing')
    assert.equal(fs.existsSync(paths.restoreWork), false)
  }
})

test('a "started" record that can be neither flushed nor removed: the API must not start', async () => {
  for (const [data, text] of [['before', 'T11'], [null, 'T11b']]) {
    const w = world({ data })
    const repair = failFlush(w, 'started')
    failing(w, 'rm', from(paths.recordFile))
    const result = await w.swap.beginRestore({ createdAt: CREATED_AT })
    assert.deepEqual(result, { text: 'T11', interrupted: false, apiMayStart: false, menu: false })
    assert.equal(stateOnDisk(), 'started')
    repair()
    w.fault = () => {}
    assert.equal((await nextStart(w)).text, text)
  }
})

test('the safety copy that cannot be recorded on disk: nothing is renamed', async () => {
  const w = world()
  await w.swap.beginRestore({ createdAt: CREATED_AT })
  const repair = failFlush(w, 'started')
  const result = await w.swap.runRestore()
  assert.equal(result.apiMayStart, false)
  assert.equal(result.text, 'T14')
  assert.ok(same(paths.pgdata, 'before'))
  assert.equal(fs.existsSync(paths.beforeRestore), false)
  repair()
  assert.equal((await nextStart(w)).text, 'T11')
})

test('a "confirmed" record that cannot be flushed: nothing is erased, T16', async () => {
  let w = world()
  const repair = failFlush(w, 'confirmed')
  const unerased = { text: 'T16', apiMayStart: false, menu: false }
  assert.deepEqual(await restore(w), unerased)
  assert.equal(w.offline, 'all')
  assert.ok(same(paths.beforeRestore, 'before'))
  assert.equal(stateOnDisk(), 'confirmed')
  assert.deepEqual(await nextStart(w), unerased)
  assert.equal(w.offline, 'all')
  repair()
  assert.equal((await nextStart(w)).text, 'T12')
  assert.equal(w.offline, 'none')

  w = world()
  failFlush(w, 'confirmed', 3)
  assert.equal((await restore(w)).text, 'T12')
  assert.equal(w.offline, 'none')
})

test('an "erased" record that cannot be flushed: the folder of before is neither removed nor moved', async () => {
  let w = world()
  const repair = failFlush(w, 'erased')
  assert.equal((await restore(w)).text, 'T12')
  assert.ok(same(paths.beforeRestore, 'before'))
  repair()
  assert.equal((await nextStart(w)).text, null)
  assert.equal(fs.existsSync(paths.beforeRestore), false)

  for (const [extra, text] of [[{ safetyCopy: EARLIER }, 'T12'], [{ keep: true }, 'T12b']]) {
    w = world({ data: 'restored', before: 'before', record: record('erased', extra) })
    failFlush(w, 'erased')
    assert.equal((await w.swap.recover()).text, text)
    assert.ok(same(paths.beforeRestore, 'before'))
    assert.equal((await w.swap.clearLeftover()).text, 'T11')
    assert.ok(same(paths.beforeRestore, 'before'))
  }
})

test('when the move cannot be written, the answer is what the record on disk says', async () => {
  const w = world({ data: 'restored', before: 'before', record: record('erased', { safetyCopy: EARLIER }) })
  // The copy cannot be checked, so the folder is to be kept; then only the new record fails.
  const { statSync, renameSync } = w.options.disk
  w.options.disk.statSync = (target) => {
    if (target === EARLIER) throw diskError('EBUSY')
    return statSync(target)
  }
  let repair = () => {}
  w.options.disk.renameSync = (source, target) => {
    if (target === paths.recordFile) repair = failFlush(w, 'erased')
    renameSync(source, target)
  }
  const result = await w.swap.recover()
  repair()
  assert.equal(readRecord(paths.recordFile).record.keep, true)
  assert.equal(result.text, 'T12b')
  assert.equal(result.keptDir, paths.beforeRestore)
  assert.ok(same(paths.beforeRestore, 'before'))
})

test('an "undone" record that cannot be flushed: the put-back is not over', async () => {
  for (const [data, text, after] of [['before', 'T14', 'T11'], [null, 'T14b', 'T11b']]) {
    const w = world({ data })
    w.healthy = false
    const repair = failFlush(w, 'undone')
    for (const result of [await restore(w), await nextStart(w)]) {
      assert.equal(result.text, text)
      assert.equal(result.apiMayStart, false)
      assert.equal(result.menu, false)
      assert.equal(stateOnDisk(), 'undone')
    }
    assert.deepEqual(w.starts, ['restored'])
    repair()
    assert.equal((await nextStart(w)).text, after)
    if (data) assert.ok(same(paths.pgdata, 'before'))
    else assert.equal(fs.existsSync(paths.pgdata), false)
  }
})

// ---------------------------------------------------------------------------------------------
// The safety copy must be there before the folder of before goes.

/** Makes looking at this file fail, as a drive or a scanner can. */
function uncheckable(w, file) {
  const { statSync } = w.options.disk
  w.options.disk.statSync = (target, ...rest) => {
    if (target === file) throw diskError('EPERM')
    return statSync(target, ...rest)
  }
}

const NO_COPY = {
  'is gone': { safetyCopy: GONE },
  'was never recorded': { safetyCopy: null },
  'is not a file': { safetyCopy: paths.safetyDir },
  'cannot be checked': { safetyCopy: EARLIER },
}
const KEPT = path.join(paths.safetyDir, 'pgdata-2026-01-02-030405')

test('without a safety copy that is there, the folder of before is moved, never removed', async () => {
  for (const [name, { safetyCopy }] of Object.entries(NO_COPY)) {
    for (const state of ['erased', 'confirmed']) {
      for (const entry of state === 'erased' ? ['recover', 'clearLeftover'] : ['recover']) {
        const w = world({ data: 'restored', before: 'before', record: record(state, { safetyCopy }) })
        if (name === 'cannot be checked') uncheckable(w, EARLIER)
        const result = await w.swap[entry]()
        // A copy that cannot be checked is tried for 10 seconds, and the folder is named after that.
        const kept = name === 'cannot be checked' ? path.join(paths.safetyDir, 'pgdata-2026-01-02-030415') : KEPT
        const moved = { text: 'T12b', createdAt: CREATED_AT, keptDir: kept, apiMayStart: true, menu: false }
        assert.deepEqual(result, entry === 'recover' ? moved : null, `${name} ${state} ${entry}`)
        assert.ok(same(kept, 'before'), name)
        assert.equal(fs.existsSync(paths.beforeRestore), false, name)
        assert.equal(readRecord(paths.recordFile).record.keep, true, name)
        assert.deepEqual(w.violations, [], name)
      }
    }
  }
})

test('a folder of before without a copy that cannot be moved stays, and is never removed later', async () => {
  const w = world({ data: 'restored', before: 'before', record: record('erased', { safetyCopy: GONE }) })
  failing(w, 'rename', from(paths.beforeRestore))
  const result = await w.swap.recover()
  assert.equal(result.text, 'T12b')
  assert.equal(result.keptDir, paths.beforeRestore)
  assert.equal((await w.swap.clearLeftover()).text, 'T11')
  assert.ok(same(paths.beforeRestore, 'before'))
  // Once it was said to be kept, it is kept, also if a file with that name turns up.
  put(paths.safetyDir, { 'gone.finora': 'something else' })
  w.fault = () => {}
  assert.equal(await w.swap.clearLeftover(), null)
  assert.ok(same(KEPT, 'before'))
})

test('a safety copy that cannot be looked at for a moment counts: the folder of before is removed', async () => {
  const w = world()
  const { statSync } = w.options.disk
  let failed = 0
  w.options.disk.statSync = (target, ...rest) => {
    if (target.endsWith('.finora') && failed === 0) {
      failed += 1
      throw diskError('EPERM')
    }
    return statSync(target, ...rest)
  }
  const result = await restore(w)
  const safetyCopy = path.join(paths.safetyDir, `${SAFETY_NAME}.finora`)
  assert.deepEqual(result, { text: 'T12', createdAt: CREATED_AT, safetyCopy, apiMayStart: true, menu: false })
  assert.equal(failed, 1)
  assert.equal(fs.existsSync(paths.beforeRestore), false)
  assert.deepEqual(keptFolders(), [])
})

test('a safety copy that goes while the restore runs: the folder of before is kept', async () => {
  const w = world({
    async eraseOfflineData() {
      for (const name of copies()) fs.rmSync(path.join(paths.safetyDir, name))
    },
  })
  const result = await restore(w)
  assert.equal(result.text, 'T12b')
  assert.ok(same(result.keptDir, 'before'))
})

test('a safety copy that is gone after the folder of before is not named', async () => {
  const w = world({ data: 'restored', record: record('erased', { safetyCopy: GONE }) })
  const result = await nextStart(w)
  assert.deepEqual(result, { text: 'T12', createdAt: CREATED_AT, safetyCopy: null, apiMayStart: true, menu: false })
})

test('T14 only names a safety copy that is there, else T14b', async () => {
  for (const [name, { safetyCopy }] of [...Object.entries(NO_COPY), ['is there', { safetyCopy: EARLIER }]]) {
    const w = world({ data: 'restored', before: 'before', record: record('started', { safetyCopy }) })
    if (name === 'cannot be checked') uncheckable(w, EARLIER)
    failing(w, 'rename', from(paths.beforeRestore))
    const named = name === 'is there'
    assert.deepEqual(
      await w.swap.recover(),
      { text: named ? 'T14' : 'T14b', safetyCopy: named ? safetyCopy : null, apiMayStart: false, menu: false },
      name,
    )
  }
  const w = world({
    async startApi() {
      for (const name of copies()) fs.rmSync(path.join(paths.safetyDir, name))
      throw new Error('the API ended')
    },
  })
  assert.deepEqual(await restore(w), { text: 'T14b', safetyCopy: null, apiMayStart: false, menu: true })
})

// ---------------------------------------------------------------------------------------------
// The version of before is written once, by the put-back.

test('the recovery of "undone" leaves the version as it is', async () => {
  for (const [hadData, text] of [[true, 'T11'], [false, 'T11b']]) {
    const w = world({ data: hadData ? 'before' : null, record: record('undone', { hadData }) })
    writeState(paths.stateFile, { lastRunVersion: RUNNING })
    assert.equal((await nextStart(w)).text, text)
    assert.equal(versionOnDisk(), RUNNING)
  }
  // The data of before opened in the new version, and the app ended with the result box open.
  const w = world({
    async startApi({ restored }) {
      if (restored) throw new Error('the API ended')
      writeState(paths.stateFile, { lastRunVersion: RUNNING })
    },
  })
  await w.swap.beginRestore({ createdAt: CREATED_AT })
  assert.equal((await w.swap.runRestore({ fromErrorWindow: true })).text, 'T11')
  assert.equal((await w.swap.recover()).text, 'T11')
  assert.equal(versionOnDisk(), RUNNING)
})

// ---------------------------------------------------------------------------------------------
// The safety folder, the state file and the record when they cannot be read.

test('a safety folder that cannot be looked into is a failed safety copy', async () => {
  for (const fromErrorWindow of [false, true]) {
    const w = world()
    const { lstatSync } = w.options.disk
    w.options.disk.lstatSync = (target) => {
      if (path.dirname(target) === paths.safetyDir) throw diskError('EPERM')
      return lstatSync(target)
    }
    const result = await restore(w, { fromErrorWindow })
    if (fromErrorWindow) {
      const stays = { text: 'T12b', createdAt: CREATED_AT, keptDir: paths.beforeRestore }
      assert.deepEqual(result, { ...stays, apiMayStart: true, menu: false })
      assert.ok(same(paths.beforeRestore, 'before'))
      assert.ok(same(paths.pgdata, 'restored'))
    } else {
      assert.deepEqual(result, { text: 'T10', reason: 'log', apiMayStart: true, menu: false })
      assert.ok(same(paths.pgdata, 'before'))
      assert.deepEqual(w.starts, ['before'])
    }
  }
})

/** Fails the reading of one file: `times` of them, then it works. */
function busy(w, file, times = Infinity, code = 'EBUSY') {
  const { readFileSync } = w.options.disk
  let left = times
  w.options.disk.readFileSync = (target, ...rest) => {
    if (target === file && left > 0) {
      left -= 1
      throw diskError(code)
    }
    return readFileSync(target, ...rest)
  }
}

test('a state file that cannot be read is tried again, and never taken for empty', async () => {
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    let w = world()
    busy(w, paths.stateFile, 3, code)
    assert.equal(await w.swap.beginRestore({ createdAt: CREATED_AT }), null, code)
    assert.deepEqual(readRecord(paths.recordFile).record.previousState, { lastRunVersion: PREVIOUS }, code)

    w = world()
    busy(w, paths.stateFile, Infinity, code)
    const result = await w.swap.beginRestore({ createdAt: CREATED_AT })
    assert.deepEqual(result, { text: 'T11', interrupted: false, apiMayStart: true, menu: false }, code)
    assert.ok(w.now - NOW >= 10_000, code)
    assert.equal(stateOnDisk(), 'missing', code)
  }
})

test('a damaged or missing state file goes on as empty', async () => {
  for (const content of ['{"lastRun', '[]', 'null', '"1.2.0"', undefined]) {
    const w = world()
    if (content === undefined) fs.rmSync(paths.stateFile)
    else fs.writeFileSync(paths.stateFile, content)
    assert.equal(await w.swap.beginRestore({ createdAt: CREATED_AT }), null, content)
    assert.deepEqual(readRecord(paths.recordFile).record.previousState, {}, content)
    assert.equal(w.now, NOW, content)
  }
})

test('a record that is there but cannot be read is tried for 10 seconds before it is unreadable', async () => {
  const unfinished = { data: 'restored', before: 'before', record: record('started') }
  for (const code of ['EBUSY', 'EPERM', 'EACCES']) {
    let w = world(unfinished)
    busy(w, paths.recordFile, 3, code)
    assert.equal((await w.swap.recover()).text, 'T11', code)
    assert.ok(same(paths.pgdata, 'before'), code)

    w = world(unfinished)
    busy(w, paths.recordFile, Infinity, code)
    const untouched = print(tree(dir))
    assert.equal((await w.swap.recover()).text, 'T14b', code)
    assert.ok(w.now - NOW >= 10_000, code)
    assert.equal(print(tree(dir)), untouched, code)
  }
  const w = world()
  fs.writeFileSync(paths.recordFile, 'not a record')
  await w.swap.recover()
  assert.equal(w.now, NOW, 'bad content is unreadable at once')
})

test('a passing read error of the record changes no result', async () => {
  let w = world()
  busy(w, paths.recordFile, 3)
  assert.equal(await w.swap.beginRestore({ createdAt: CREATED_AT }), null)
  busy(w, paths.recordFile, 3)
  assert.equal((await w.swap.runRestore()).text, 'T12')
  busy(w, paths.recordFile, 3)
  await w.swap.acknowledge()
  assert.equal(stateOnDisk(), 'missing')

  w = world({ before: 'older', record: record('erased', { safetyCopy: EARLIER }) })
  busy(w, paths.recordFile, 3)
  assert.equal(await w.swap.clearLeftover(), null)
  assert.equal(fs.existsSync(paths.beforeRestore), false)

  // With no data folder before, giving up on the record would later open the unconfirmed data.
  w = world({
    data: null,
    async startApi({ restored }) {
      if (!restored) return
      busy(w, paths.recordFile, 3)
      throw new Error('the API ended')
    },
  })
  assert.equal((await restore(w)).text, 'T11b')
  assert.equal(fs.existsSync(paths.pgdata), false)
})

// ---------------------------------------------------------------------------------------------
// What a refusal says about starting the API.

test('a refusal lets the API start only when what is on disk can be opened', async () => {
  for (const [options, apiMayStart] of [
    [{ record: record('confirmed') }, false],
    [{ record: record('confirmed'), before: 'before' }, false],
    [{ record: record('started'), before: 'before' }, false],
    [{ record: record('started', { hadData: false }), data: 'restored' }, false],
    [{ record: record('erased'), before: 'older', data: null }, false],
    [{ before: 'older', data: null }, false],
    [{ record: record('erased'), before: 'older' }, true],
  ]) {
    for (const entry of ['beginRestore', 'clearLeftover']) {
      const w = world(options)
      // An erased or unrecorded left-over is what clearLeftover deals with: make that fail.
      if (entry === 'clearLeftover') failing(w, 'rename', from(paths.beforeRestore))
      const result = await w.swap[entry]({ createdAt: CREATED_AT })
      if (result === null) continue // nothing to clear
      assert.equal(result.text, 'T11')
      assert.equal(result.apiMayStart, apiMayStart, `${entry} ${JSON.stringify(options)}`)
    }
  }
  for (const entry of ['beginRestore', 'clearLeftover']) {
    const w = world({ before: 'older', record: record('confirmed') })
    busy(w, paths.recordFile)
    assert.equal((await w.swap[entry]({ createdAt: CREATED_AT })).apiMayStart, false, entry)
  }
})

// ---------------------------------------------------------------------------------------------
// T12 is shown once.

const LEFT = [
  [{ safetyCopy: EARLIER }, 'rm', 'T12'],
  [{ keep: true }, 'rename', 'T12b'],
]
const restoredWith = (extra) => ({ data: 'restored', before: 'before', record: record('erased', extra) })

test('T12 is shown once while the folder of before cannot be dealt with', async () => {
  for (const [extra, operation, text] of LEFT) {
    const w = world(restoredWith(extra))
    failing(w, operation, from(paths.beforeRestore))
    const texts = []
    for (let start = 0; start < 3; start += 1) texts.push((await nextStart(w)).text)
    assert.deepEqual(texts, [text, null, null])
    assert.ok(w.failures > 100, 'tried at every start')
    assert.equal(stateOnDisk(), 'erased')
    w.fault = () => {}
    assert.equal((await nextStart(w)).text, null)
    assert.equal(fs.existsSync(paths.beforeRestore), false)
    assert.equal(stateOnDisk(), 'missing')
  }
})

test('a start that ended before the result was shown shows it at the next one', async () => {
  for (const [extra, operation, text] of LEFT) {
    const w = world(restoredWith(extra))
    failing(w, operation, from(paths.beforeRestore))
    assert.equal((await w.swap.recover()).text, text)
    assert.equal((await w.swap.recover()).text, text)
    await w.swap.acknowledge()
    assert.equal((await w.swap.recover()).text, null)
  }
})

test('closing another result does not count as having seen T12', async () => {
  let w = world(restoredWith({ safetyCopy: EARLIER }))
  w.inUse = (folder) => folder === paths.beforeRestore
  assert.equal((await nextStart(w)).text, 'dataInUse')
  w.inUse = () => false
  assert.equal((await nextStart(w)).text, 'T12')

  w = world(restoredWith({ safetyCopy: EARLIER }))
  failing(w, 'rm', from(paths.beforeRestore))
  assert.equal((await w.swap.clearLeftover()).text, 'T11')
  await w.swap.acknowledge()
  assert.equal((await nextStart(w)).text, 'T12')

  w = world(restoredWith({ safetyCopy: EARLIER }))
  failing(w, 'rm', from(paths.beforeRestore))
  await w.swap.recover() // T12, and the process ends before it is seen
  w.inUse = (folder) => folder === paths.beforeRestore
  assert.equal((await nextStart(w)).text, 'dataInUse')
  w.inUse = () => false
  assert.equal((await nextStart(w)).text, 'T12')
})

// ---------------------------------------------------------------------------------------------
// Order of the flushes.

test('the version is flushed to disk before the data folder is renamed', async () => {
  const w = world()
  const order = []
  const { openSync, fsyncSync, renameSync } = w.options.disk
  w.options.disk.openSync = (file, flags) => {
    order.push(`open ${path.basename(file)}`)
    return openSync(file, flags)
  }
  w.options.disk.fsyncSync = (handle) => {
    order.push('flush')
    fsyncSync(handle)
  }
  w.options.disk.renameSync = (source, target) => {
    order.push(`rename ${path.basename(source)}`)
    renameSync(source, target)
  }
  await restore(w)
  const state = order.indexOf('open shell-state.json')
  assert.ok(state >= 0)
  assert.equal(order[state + 1], 'flush')
  assert.ok(state < order.indexOf('rename pgdata'))
})
