'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { readRecord, removeRecord, writeRecord } = require('../src/restoreRecord')

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-record-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'restore-record.json')
}

const full = (state, extra = {}) => ({
  state,
  hadData: true,
  keep: false,
  previousState: { lastRunVersion: '1.2.0' },
  createdAt: '2026-01-02T03:04:05Z',
  safetyCopy: null,
  ...extra,
})

// The temp file is written and flushed, renamed over the record, and the record is flushed.
const STEPS = ['openSync', 'writeFileSync', 'fsyncSync', 'closeSync', 'renameSync', 'openSync', 'fsyncSync', 'closeSync']
const REPLACED_AFTER = STEPS.indexOf('renameSync')

/**
 * A disk that behaves like a process killed after `cut` steps: that step and every later one do
 * nothing and throw. A cut write leaves half of its text behind.
 */
function dyingDisk(cut, calls = [], open = new Set()) {
  const disk = { readFileSync: fs.readFileSync }
  let done = 0
  let dead = false
  for (const name of new Set([...STEPS, 'rmSync'])) {
    disk[name] = (...args) => {
      if (!dead && done === cut) {
        dead = true
        if (name === 'writeFileSync') fs.writeFileSync(args[0], args[1].slice(0, args[1].length / 2))
      }
      // The handles of a dead process are closed by the system.
      if (name === 'closeSync') {
        fs.closeSync(...args)
        open.delete(args[0])
      }
      if (dead) throw new Error(`killed before ${name}`)
      done += 1
      calls.push(name)
      if (name === 'closeSync') return undefined
      const result = fs[name](...args)
      if (name === 'openSync') open.add(result)
      return result
    }
  }
  return disk
}

test('a written record is read back, with any extra field', (t) => {
  const file = scratch(t)
  const record = full('started', { safetyCopy: 'some/copy', keptDir: 'some/folder', interrupted: true, more: 1 })
  writeRecord(file, record)
  assert.deepEqual(readRecord(file), { status: 'ok', record })
})

test('each of the four states is accepted', (t) => {
  const file = scratch(t)
  for (const state of ['started', 'confirmed', 'erased', 'undone']) {
    writeRecord(file, full(state))
    assert.deepEqual(readRecord(file), { status: 'ok', record: full(state) })
  }
})

test('no file is "missing"', (t) => {
  assert.deepEqual(readRecord(scratch(t)), { status: 'missing' })
})

test('bad JSON, a wrong shape or an unknown state is "unreadable", never an exception', (t) => {
  const file = scratch(t)
  const bad = ['', '{"state":"star', 'null', '"started"', '[]', '{}', JSON.stringify(full('done'))]
  for (const text of bad) {
    fs.writeFileSync(file, text)
    assert.deepEqual(readRecord(file), { status: 'unreadable' }, JSON.stringify(text))
  }
})

test('a missing or wrong-typed field that the recovery depends on is "unreadable"', (t) => {
  const file = scratch(t)
  const wrong = {
    state: [undefined, 1],
    hadData: [undefined, 'true', null],
    keep: [undefined, 0, null],
    previousState: [undefined, null, '1.2.0', []],
    createdAt: [undefined, null, 5],
    safetyCopy: [undefined, 5, false],
    keptDir: [null, 5],
    interrupted: [null, 'yes'],
    shown: [null, 'yes', 1],
  }
  for (const [field, values] of Object.entries(wrong)) {
    for (const value of values) {
      fs.writeFileSync(file, JSON.stringify({ ...full('erased'), [field]: value }))
      assert.deepEqual(readRecord(file), { status: 'unreadable' }, `${field}=${JSON.stringify(value)}`)
    }
  }
})

test('a read error is "unreadable", not "missing"', (t) => {
  const file = scratch(t)
  fs.mkdirSync(file) // reading a folder fails
  assert.deepEqual(readRecord(file), { status: 'unreadable' })
  const disk = {
    readFileSync: () => {
      throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    },
  }
  assert.deepEqual(readRecord(file, disk), { status: 'unreadable' })
})

test('the text is flushed before it replaces the record, and the record after', (t) => {
  const file = scratch(t)
  const calls = []
  const paths = []
  const disk = dyingDisk(Infinity, calls)
  const { openSync } = disk
  disk.openSync = (target, flags) => {
    paths.push([path.basename(target), flags])
    return openSync(target, flags)
  }
  writeRecord(file, full('started'), disk)
  assert.deepEqual(calls, STEPS)
  assert.deepEqual(paths, [['restore-record.json.tmp', 'w'], ['restore-record.json', 'r+']])
})

test('a write killed between any two sub-steps leaves the old or the new record whole', (t) => {
  for (let cut = 0; cut < STEPS.length; cut += 1) {
    const file = scratch(t)
    writeRecord(file, full('started'))
    assert.throws(() => writeRecord(file, full('confirmed'), dyingDisk(cut)), /killed/)
    const state = cut > REPLACED_AFTER ? 'confirmed' : 'started'
    assert.deepEqual(readRecord(file), { status: 'ok', record: full(state) }, `cut ${cut}`)

    // What the cut left behind does not stop the next write.
    writeRecord(file, full('undone'))
    assert.deepEqual(readRecord(file), { status: 'ok', record: full('undone') }, `cut ${cut}`)
  }
})

test('a first write killed between any two sub-steps leaves no record or a whole one', (t) => {
  for (let cut = 0; cut < STEPS.length; cut += 1) {
    const file = scratch(t)
    assert.throws(() => writeRecord(file, full('started'), dyingDisk(cut)), /killed/)
    const expected = cut > REPLACED_AFTER ? { status: 'ok', record: full('started') } : { status: 'missing' }
    assert.deepEqual(readRecord(file), expected, `cut ${cut}`)
  }
})

test('a write that fails when the record is flushed throws, with the new record in place', (t) => {
  const file = scratch(t)
  writeRecord(file, full('started'))
  let flushes = 0
  const disk = {
    ...fs,
    fsyncSync: (handle) => {
      flushes += 1
      if (flushes === 2) throw new Error('EIO')
      fs.fsyncSync(handle)
    },
  }
  assert.throws(() => writeRecord(file, full('confirmed'), disk), /EIO/)
  assert.deepEqual(readRecord(file), { status: 'ok', record: full('confirmed') })
})

test('no handle stays open when the process dies', (t) => {
  for (let cut = 0; cut <= STEPS.length; cut += 1) {
    const open = new Set()
    const file = scratch(t)
    try {
      writeRecord(file, full('started'), dyingDisk(cut, [], open))
    } catch (error) {
      assert.match(error.message, /killed/)
    }
    assert.equal(open.size, 0, `cut ${cut}`)
  }
})

test('a failed write closes its file and throws', (t) => {
  const file = scratch(t)
  writeRecord(file, full('started'))
  let closed = 0
  const disk = {
    ...fs,
    fsyncSync: () => {
      throw new Error('no space')
    },
    closeSync: (handle) => {
      closed += 1
      fs.closeSync(handle)
    },
  }
  assert.throws(() => writeRecord(file, full('confirmed'), disk), /no space/)
  assert.equal(closed, 1)
  assert.deepEqual(readRecord(file), { status: 'ok', record: full('started') })
})

test('a record that could not be read back is not written', (t) => {
  const file = scratch(t)
  writeRecord(file, full('started'))
  assert.throws(() => writeRecord(file, full('finished')), /record/)
  assert.throws(() => writeRecord(file, { state: 'confirmed' }), /record/)
  assert.deepEqual(readRecord(file), { status: 'ok', record: full('started') })
})

test('remove takes the record away, and a missing one is not an error', (t) => {
  const file = scratch(t)
  writeRecord(file, full('undone'))
  removeRecord(file)
  assert.deepEqual(readRecord(file), { status: 'missing' })
  removeRecord(file)
})

test('a removal that fails throws and keeps the record', (t) => {
  const file = scratch(t)
  writeRecord(file, full('undone'))
  assert.throws(() => removeRecord(file, dyingDisk(0)), /killed/)
  assert.deepEqual(readRecord(file), { status: 'ok', record: full('undone') })
})
