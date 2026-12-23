'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const {
  dataLockState,
  killPostgresFromPidFile,
  requirePostgresStopped,
  stopPostgresFromPidFile,
} = require('../src/processes')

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

/** A data folder with the lock file the API's embedded PostgreSQL library leaves behind. */
function lockedFolder(t, pidFileText = '4242\n') {
  const pgdata = pgdataWith(pidFileText)
  t.after(() => fs.rmSync(pgdata, { recursive: true, force: true }))
  fs.writeFileSync(path.join(pgdata, 'epg-lock'), '')
  return pgdata
}

const failing = (code) => () => {
  throw Object.assign(new Error(code), { code })
}

test('the data lock is free without a lock file, or when its first byte can be read', (t) => {
  const pgdata = pgdataWith(null)
  t.after(() => fs.rmSync(pgdata, { recursive: true, force: true }))
  assert.equal(dataLockState(pgdata), 'free')
  assert.equal(fs.existsSync(path.join(pgdata, 'epg-lock')), false, 'never creates it')

  fs.writeFileSync(path.join(pgdata, 'epg-lock'), 'kept')
  const open = t.mock.method(fs, 'openSync')
  assert.equal(dataLockState(pgdata), 'free')
  assert.deepEqual(
    open.mock.calls.map((call) => call.arguments[1]),
    ['r'],
    'read only',
  )
  assert.equal(fs.readFileSync(path.join(pgdata, 'epg-lock'), 'utf8'), 'kept')
})

test('a busy lock file is held; any other error on open or read is unknown', async (t) => {
  for (const [method, code, state] of [
    ['readSync', 'EBUSY', 'held'],
    ['openSync', 'EBUSY', 'held'],
    ['openSync', 'EACCES', 'unknown'],
    ['readSync', 'EIO', 'unknown'],
    ['readSync', 'ENOENT', 'unknown'],
  ]) {
    await t.test(`${method} ${code}`, (t) => {
      const pgdata = lockedFolder(t)
      t.mock.method(fs, method, failing(code))
      assert.equal(dataLockState(pgdata), state)
    })
  }
})

test('nothing is stopped while the data lock is not free, whoever asks', async (t) => {
  for (const [name, code] of [['held', 'EBUSY'], ['unknown', 'EIO']]) {
    await t.test(name, (t) => {
      const pgdata = lockedFolder(t)
      t.mock.method(fs, 'readSync', failing(code))
      const { deps, calls } = fakes()
      const lines = []

      assert.deepEqual(stopPostgresFromPidFile(pgdata, (line) => lines.push(line), deps), {
        pid: 4242,
        state: 'in-use',
      })
      assert.equal(lines.length, 1)
      assert.match(lines[0], new RegExp(`data lock ${name}`))
      assert.equal(killPostgresFromPidFile(pgdata, () => {}, deps), false)
      assert.throws(() => requirePostgresStopped(pgdata, () => {}, deps), { code: 'DATA_IN_USE' })
      assert.deepEqual(calls.killed, [])
    })
  }

  await t.test('held before there is any postmaster.pid', (t) => {
    const pgdata = lockedFolder(t, null)
    t.mock.method(fs, 'readSync', failing('EBUSY'))
    assert.deepEqual(stopPostgresFromPidFile(pgdata, () => {}, fakes().deps), { pid: null, state: 'in-use' })
  })
})

// Holds the lock as the API does: the whole byte range, until the process ends.
const HOLD_LOCK = [
  "$file = [System.IO.File]::Open($env:FINORA_TEST_LOCK, 'Open', 'ReadWrite', 'ReadWrite')",
  '$file.Lock(0, [long]::MaxValue)',
  "[Console]::Out.WriteLine('ready')",
  '[Console]::In.ReadLine() | Out-Null',
].join('; ')

test('a real Windows lock is held while its owner lives, and free after it ends', {
  skip: process.platform !== 'win32',
}, async (t) => {
  for (const ending of ['closes by itself', 'is force-killed']) {
    // A holder that never says "ready" fails the test; t.after then ends it.
    await t.test(ending, { timeout: 30_000 }, async (t) => {
      const pgdata = pgdataWith('4242\n')
      fs.writeFileSync(path.join(pgdata, 'epg-lock'), '')
      const holder = spawn('powershell.exe', ['-NoProfile', '-Command', HOLD_LOCK], {
        env: { ...process.env, FINORA_TEST_LOCK: path.join(pgdata, 'epg-lock') },
        stdio: ['pipe', 'pipe', 'inherit'],
        windowsHide: true,
      })
      const ended = once(holder, 'exit')
      // One hook, in this order: the folder cannot be removed while the holder lives.
      t.after(async () => {
        holder.kill()
        await ended
        fs.rmSync(pgdata, { recursive: true, force: true })
      })
      const first = await Promise.race([once(holder.stdout, 'data'), ended.then(() => null)])
      assert.match(String(first), /ready/)

      assert.equal(dataLockState(pgdata), 'held')
      const { deps, calls } = fakes()
      assert.equal(stopPostgresFromPidFile(pgdata, () => {}, deps).state, 'in-use')
      assert.deepEqual(calls.killed, [])

      if (ending === 'is force-killed') holder.kill()
      else holder.stdin.end('\n')
      await ended
      assert.equal(dataLockState(pgdata), 'free')
      assert.ok(fs.existsSync(path.join(pgdata, 'epg-lock')), 'the file stays on disk')
    })
  }
})
