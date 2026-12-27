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
    if (operation === 'rm' && from.startsWith(paths.safetyDir)) {
      demand(from.endsWith('.partial'), `removal of ${path.basename(from)} in the safety folder`)
    }
  }

  const disk = {
    openSync: (...args) => (step(), fs.openSync(...args)),
    writeFileSync: (...args) => (step(), fs.writeFileSync(...args)),
    fsyncSync: () => step(), // durability is not what a killed process tests; the order is, below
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
    },
    rmSync(target, options) {
      alive()
      watch('rm', target)
      if (!fs.existsSync(target)) return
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
    readState: () => (alive(), readState(paths.stateFile)),
    writeState: (state) => (step(), writeState(paths.stateFile, state)),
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
  'with a left-over folder': { before: 'older', record: record('erased') },
  'with a half removed left-over folder': { before: 'older', halfBefore: true, record: record('erased') },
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
  if (!found) return null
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
  for (const options of [
    { before: 'older', record: record('erased') },
    { record: record('confirmed') },
    { record: record('started') },
  ]) {
    const w = world(options)
    const initial = readRecord(paths.recordFile)
    const result = await w.swap.beginRestore({ createdAt: CREATED_AT })
    assert.deepEqual(result, { text: 'T11', interrupted: false, apiMayStart: true, menu: false })
    assert.deepEqual(readRecord(paths.recordFile), initial)
    assert.equal(fs.existsSync(paths.restoreWork), false)
  }
})

test('the left-over folder of an earlier restore is removed, or moved when it must stay', async () => {
  let w = world({ before: 'older', record: record('erased') })
  assert.equal(await w.swap.clearLeftover(), null)
  assert.equal(fs.existsSync(paths.beforeRestore), false)
  assert.deepEqual(keptFolders(), [])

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
  assert.equal((await nextStart(w)).text, 'T12')
  assert.equal(stateOnDisk(), 'erased')
  w.fault = () => {}
  assert.equal((await nextStart(w)).text, 'T12')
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
  const later = await nextStart(w)
  assert.equal(later.text, 'T12b')
  assert.ok(same(later.keptDir, 'before'))
  assert.equal(path.dirname(later.keptDir), paths.safetyDir)
})

test('a left-over folder that cannot be removed or moved: no restore, T11', async () => {
  for (const [operation, initial] of [
    ['rm', record('erased')],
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
  const w = world({ before: 'before', data: 'restored', record: record('confirmed', { safetyCopy: 'a copy' }) })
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
