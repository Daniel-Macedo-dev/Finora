'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { killPostgresFromPidFile, requirePostgresStopped } = require('../src/processes')

function pgdataWith(pidFileText) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-proc-test-'))
  if (pidFileText !== null) fs.writeFileSync(path.join(dir, 'postmaster.pid'), pidFileText)
  return dir
}

/** Fakes for the Windows calls. `alive` is a function of the number of kill calls so far. */
function fakes({ image = 'postgres.exe', killOk = true, aliveAfterKill = false, aliveBefore = true } = {}) {
  const calls = { killed: [], images: [] }
  let killedOnce = false
  return {
    calls,
    deps: {
      pidAlive: () => (killedOnce ? aliveAfterKill : aliveBefore),
      imageNameOf: (pid) => {
        calls.images.push(pid)
        return image
      },
      killTreeSync: (pid) => {
        calls.killed.push(pid)
        killedOnce = true
        return killOk
      },
      sleepSync: () => {},
    },
  }
}

test('no pid file: nothing to stop, nothing thrown', () => {
  const pgdata = pgdataWith(null)
  const { deps, calls } = fakes()
  assert.equal(requirePostgresStopped(pgdata, () => {}, deps), false)
  assert.deepEqual(calls.killed, [])
  fs.rmSync(pgdata, { recursive: true, force: true })
})

test('a pid file with garbage, or naming a dead process, is harmless', () => {
  for (const text of ['', 'not a pid\n', '-4\n', '0\n']) {
    const pgdata = pgdataWith(text)
    const { deps, calls } = fakes()
    assert.equal(requirePostgresStopped(pgdata, () => {}, deps), false, JSON.stringify(text))
    assert.deepEqual(calls.killed, [])
    fs.rmSync(pgdata, { recursive: true, force: true })
  }
  const pgdata = pgdataWith('4242\n/data\n')
  const { deps, calls } = fakes({ aliveBefore: false })
  assert.equal(requirePostgresStopped(pgdata, () => {}, deps), false)
  assert.deepEqual(calls.killed, [])
  fs.rmSync(pgdata, { recursive: true, force: true })
})

test('a live pid that is not postgres.exe (a reused pid) is left alone', () => {
  const pgdata = pgdataWith('4242\n')
  const { deps, calls } = fakes({ image: 'notepad.exe' })
  assert.equal(requirePostgresStopped(pgdata, () => {}, deps), false)
  assert.deepEqual(calls.killed, [])
  fs.rmSync(pgdata, { recursive: true, force: true })
})

test('a live postgres.exe that is killed and gone: returns true', () => {
  const pgdata = pgdataWith('4242\n')
  const lines = []
  const { deps, calls } = fakes()
  assert.equal(requirePostgresStopped(pgdata, (line) => lines.push(line), deps), true)
  assert.deepEqual(calls.killed, [4242])
  assert.ok(lines.some((line) => /POSTGRES KILLED pid=4242 ok=true/.test(line)))
  fs.rmSync(pgdata, { recursive: true, force: true })
})

test('a live postgres.exe whose kill fails throws (the caller must not copy a hot database)', () => {
  const pgdata = pgdataWith('4242\n')
  const { deps } = fakes({ killOk: false, aliveAfterKill: true })
  assert.throws(() => requirePostgresStopped(pgdata, () => {}, deps), /4242/)
  fs.rmSync(pgdata, { recursive: true, force: true })
})

test('a live postgres.exe that is still alive after a "successful" kill throws', () => {
  const pgdata = pgdataWith('4242\n')
  const { deps } = fakes({ killOk: true, aliveAfterKill: true })
  assert.throws(() => requirePostgresStopped(pgdata, () => {}, deps), /still running/)
  fs.rmSync(pgdata, { recursive: true, force: true })
})

test('a kill that reports failure but leaves nothing alive is fine (it died on its own)', () => {
  const pgdata = pgdataWith('4242\n')
  const { deps } = fakes({ killOk: false, aliveAfterKill: false })
  assert.doesNotThrow(() => requirePostgresStopped(pgdata, () => {}, deps))
  fs.rmSync(pgdata, { recursive: true, force: true })
})

test('killPostgresFromPidFile (exit handlers, test cleanup) never throws, whatever happens', () => {
  const pgdata = pgdataWith('4242\n')
  const { deps } = fakes({ killOk: false, aliveAfterKill: true })
  assert.equal(killPostgresFromPidFile(pgdata, () => {}, deps), false)
  fs.rmSync(pgdata, { recursive: true, force: true })
})
