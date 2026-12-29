'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const childProcess = require('node:child_process')
const { spawn, spawnSync } = childProcess
const { once } = require('node:events')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const {
  dataLockState,
  imageNameOf,
  killPostgresFromPidFile,
  pidAlive,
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
      listPostgres: () => [],
      pgCtlStop: () => assert.fail('no executable path, so no pg_ctl'),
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

const POSTMASTER = 4242
const BIN = 'C:\\Users\\x\\AppData\\Local\\Temp\\embedded-pg\\PG-0123\\bin'
const ELSEWHERE = 'C:\\Program Files\\PostgreSQL\\16\\bin'
const STARTED = 1_800_000_000 // the second the pretend postmaster 4242 was created and started

/**
 * A pretend postmaster 4242 with its children, behind every Windows call, so no
 * real process is listed, stopped or killed. `pgCtl` is 'works', 'fails' (also
 * what a missing pg_ctl.exe gives) or 'lies' (success, nothing stopped).
 */
function cluster({
  pgCtl = 'fails',
  alive = true,
  image = 'postgres.exe',
  bin = BIN,
  children = [4243, 4244],
  outlivesStop = [],
  unkillable = [],
  spawnsDuringStop = [],
  readable = () => true,
} = {}) {
  const exe = `${bin}\\postgres.exe`
  const child = () => ({ parentPid: POSTMASTER, image: 'postgres.exe', exe, created: STARTED + 1 })
  const processes = new Map(children.map((pid) => [pid, child()]))
  if (alive) processes.set(POSTMASTER, { parentPid: 1, image, exe, created: STARTED })
  // Another cluster on the same machine: never to be touched.
  processes.set(9001, { parentPid: 9000, image: 'postgres.exe', exe, created: STARTED + 1 })
  const actions = []
  const pgCtlCalls = []
  const stop = () => {
    for (const pid of spawnsDuringStop) processes.set(pid, child())
    for (const pid of [POSTMASTER, ...children]) {
      if (!outlivesStop.includes(pid) && !unkillable.includes(pid)) processes.delete(pid)
    }
  }
  const deps = {
    pidAlive: (pid) => processes.has(pid),
    imageNameOf: (pid) => processes.get(pid)?.image ?? null,
    listPostgres: () =>
      readable(processes)
        ? [...processes]
            .filter(([, p]) => p.image === 'postgres.exe' || p.listedAsPostgres)
            .map(([pid, p]) => ({ pid, parentPid: p.parentPid, created: p.created, exe: p.exe }))
        : null,
    pgCtlStop: (file, pgdata) => {
      actions.push('pg_ctl')
      pgCtlCalls.push([file, pgdata])
      if (pgCtl === 'works') stop()
      return pgCtl !== 'fails'
    },
    killTreeSync: (pid) => {
      actions.push(`kill ${pid}`)
      if (unkillable.includes(pid)) return false
      if (pid === POSTMASTER) stop()
      else processes.delete(pid)
      return true
    },
    sleepSync: () => {},
  }
  return { actions, deps, pgCtlCalls, processes }
}

/** Stops the cluster of a fresh data folder whose postmaster.pid names 4242. */
function stopCluster(t, fake, pidFileText = `${POSTMASTER}\n/data\n${STARTED}\n`) {
  const pgdata = pgdataWith(pidFileText)
  t.after(() => fs.rmSync(pgdata, { recursive: true, force: true }))
  return { pgdata, ...stopPostgresFromPidFile(pgdata, () => {}, fake.deps) }
}

test('PostgreSQL is stopped by its own pg_ctl, from the folder of the running postmaster', (t) => {
  const fake = cluster({ pgCtl: 'works' })
  const { state, pgdata } = stopCluster(t, fake)

  assert.equal(state, 'killed')
  assert.deepEqual(fake.actions, ['pg_ctl'])
  assert.deepEqual(fake.pgCtlCalls, [[`${BIN}\\pg_ctl.exe`, pgdata]])
})

test('a pg_ctl that is missing, fails or stops nothing falls back to the tree kill', async (t) => {
  for (const pgCtl of ['fails', 'lies']) {
    await t.test(pgCtl, (t) => {
      const fake = cluster({ pgCtl })

      assert.equal(stopCluster(t, fake).state, 'killed')
      assert.deepEqual(fake.actions, ['pg_ctl', `kill ${POSTMASTER}`])
    })
  }

  await t.test('the executable of the postmaster cannot be read', (t) => {
    const fake = cluster({ pgCtl: 'works' })
    const list = fake.deps.listPostgres
    let reads = 0
    fake.deps.listPostgres = () => (reads++ === 0 ? null : list())

    assert.equal(stopCluster(t, fake).state, 'killed')
    assert.deepEqual(fake.actions, [`kill ${POSTMASTER}`])
  })
})

test('a child that outlives the stop is ended before the database counts as stopped', async (t) => {
  for (const [name, options, actions] of [
    ['the tree kill', { outlivesStop: [4244] }, ['pg_ctl', 'kill 4242', 'kill 4244']],
    ['pg_ctl', { pgCtl: 'works', outlivesStop: [4244] }, ['pg_ctl', 'kill 4244']],
    ['one spawned during the kill', { spawnsDuringStop: [4250] }, ['pg_ctl', 'kill 4242', 'kill 4250']],
  ]) {
    await t.test(name, (t) => {
      const fake = cluster(options)

      assert.equal(stopCluster(t, fake).state, 'killed')
      assert.deepEqual(fake.actions, actions)
      assert.deepEqual([...fake.processes.keys()], [9001])
    })
  }
})

test('a child that cannot be ended fails the stop, after a bounded number of tries', (t) => {
  const fake = cluster({ unkillable: [4244] })
  const { state, pgdata } = stopCluster(t, fake)

  assert.equal(state, 'failed')
  const tries = fake.actions.filter((action) => action === 'kill 4244').length
  assert.ok(tries > 0 && tries <= 10, `tries=${tries}`)
  assert.throws(() => requirePostgresStopped(pgdata, () => {}, cluster({ unkillable: [4244] }).deps), /still running/)
})

test('a listed child whose pid now belongs to another program is not killed', (t) => {
  const fake = cluster({ pgCtl: 'works', children: [4243], outlivesStop: [4243] })
  Object.assign(fake.processes.get(4243), { image: 'notepad.exe', listedAsPostgres: true })

  assert.equal(stopCluster(t, fake).state, 'failed')
  assert.deepEqual(fake.actions, ['pg_ctl'])
})

test('a process list that cannot be read after stopping a live postmaster fails the stop', (t) => {
  const fake = cluster({ readable: (processes) => processes.has(POSTMASTER) })

  assert.equal(stopCluster(t, fake).state, 'failed')
})

test('a listing that fails halfway ends nothing by guess and fails the stop', async (t) => {
  await t.test('right after the stop', (t) => {
    const fake = cluster({ pgCtl: 'works', outlivesStop: [4244], readable: (processes) => processes.has(POSTMASTER) })

    assert.equal(stopCluster(t, fake).state, 'failed')
    assert.deepEqual(fake.actions, ['pg_ctl'])
  })

  await t.test('after a first leftover was ended', (t) => {
    const fake = cluster({
      pgCtl: 'works',
      outlivesStop: [4244],
      readable: (processes) => processes.has(POSTMASTER) || processes.has(4244),
    })

    assert.equal(stopCluster(t, fake).state, 'failed')
    assert.deepEqual(fake.actions, ['pg_ctl', 'kill 4244'])
  })
})

/** A live postmaster 4242, stopped by pg_ctl, whose child 4244 stays; `change` edits the processes. */
function stopWithSurvivor(t, change) {
  const fake = cluster({ pgCtl: 'works', outlivesStop: [4244] })
  change(fake.processes)
  return { ...fake, state: stopCluster(t, fake).state }
}

test('a postgres.exe older than the postmaster is not its child, whatever its parent pid', async (t) => {
  for (const bin of [BIN, ELSEWHERE]) {
    await t.test(bin, (t) => {
      const { state, actions, processes } = stopWithSurvivor(t, (processes) =>
        Object.assign(processes.get(4244), { created: STARTED - 1, exe: `${bin}\\postgres.exe` }),
      )

      assert.equal(state, 'killed')
      assert.deepEqual(actions, ['pg_ctl'])
      assert.ok(processes.has(4244))
    })
  }
})

test('one created in the same second as the postmaster is its child only from an embedded-pg folder', async (t) => {
  for (const [name, bin, expected] of [
    ['embedded', BIN, ['pg_ctl', 'kill 4244']],
    ['installed elsewhere', ELSEWHERE, ['pg_ctl']],
  ]) {
    await t.test(name, (t) => {
      const { state, actions } = stopWithSurvivor(t, (processes) =>
        Object.assign(processes.get(4244), { created: STARTED, exe: `${bin}\\postgres.exe` }),
      )

      assert.equal(state, 'killed')
      assert.deepEqual(actions, expected)
    })
  }
})

test('without the creation time of the postmaster or of the child, it is not ended and the stop fails', async (t) => {
  for (const [name, pid] of [['the postmaster', POSTMASTER], ['the child', 4244]]) {
    await t.test(name, (t) => {
      const { state, actions, processes } = stopWithSurvivor(t, (processes) => {
        processes.get(pid).created = null
      })

      assert.equal(state, 'failed')
      assert.deepEqual(actions, ['pg_ctl'])
      assert.ok(processes.has(4244))
    })
  }

  for (const [name, first] of [
    ['the first listing fails', () => null],
    ['the first listing lacks the postmaster', (list) => list().filter((p) => p.pid !== POSTMASTER)],
  ]) {
    await t.test(name, (t) => {
      const fake = cluster({ outlivesStop: [4244] })
      const list = fake.deps.listPostgres
      let reads = 0
      fake.deps.listPostgres = () => (reads++ === 0 ? first(list) : list())
      // Without the postmaster's entry there is no pg_ctl to run, so it is tree-killed.
      assert.equal(stopCluster(t, fake).state, 'failed')
      assert.deepEqual(fake.actions, [`kill ${POSTMASTER}`])
      assert.ok(fake.processes.has(4244))
    })
  }
})

test('the leftovers of a dead postmaster are ended if they run from an embedded-pg folder', (t) => {
  const fake = cluster({ alive: false })

  assert.equal(stopCluster(t, fake).state, 'killed')
  assert.deepEqual(fake.actions, ['kill 4243', 'kill 4244'])
  assert.deepEqual([...fake.processes.keys()], [9001])
})

test('leftovers of a dead postmaster that cannot be ended fail the stop', (t) => {
  const fake = cluster({ alive: false, unkillable: [4243] })

  assert.equal(stopCluster(t, fake).state, 'failed')
})

test('with a dead postmaster, an older process with its pid as parent is left alone', (t) => {
  const fake = cluster({ alive: false })
  fake.processes.get(4243).created = STARTED - 1
  fake.processes.get(4244).created = STARTED - 1

  assert.equal(stopCluster(t, fake).state, 'none')
  assert.deepEqual(fake.actions, [])
})

test('with a dead postmaster, what was created since its start is ended and the older is not', (t) => {
  const fake = cluster({ alive: false, children: [4243, 4244, 4245] })
  fake.processes.get(4243).created = STARTED - 1
  fake.processes.get(4244).created = STARTED // same second, from an embedded-pg folder

  assert.equal(stopCluster(t, fake).state, 'killed')
  assert.deepEqual(fake.actions, ['kill 4244', 'kill 4245'])
  assert.deepEqual([...fake.processes.keys()], [4243, 9001])
})

test('with a dead postmaster, an unknown creation or start time ends nothing and fails the stop', async (t) => {
  await t.test('creation time of the process', (t) => {
    const fake = cluster({ alive: false, children: [4243] })
    fake.processes.get(4243).created = null

    assert.equal(stopCluster(t, fake).state, 'failed')
    assert.deepEqual(fake.actions, [])
  })

  for (const [name, text] of [
    ['no start line', `${POSTMASTER}\n/data\n`],
    ['empty start line', `${POSTMASTER}\n/data\n\n`],
    ['garbled start line', `${POSTMASTER}\n/data\n18e8x\n`],
  ]) {
    await t.test(name, (t) => {
      const fake = cluster({ alive: false })

      assert.equal(stopCluster(t, fake, text).state, 'failed')
      assert.deepEqual(fake.actions, [])
    })
  }
})

test('a listed process without a creation date has an unknown one, not an old one', (t) => {
  const actions = []
  t.mock.method(childProcess, 'spawnSync', (file) => {
    actions.push(path.basename(file))
    return { status: 0, stdout: `4243|${POSTMASTER}||${BIN}\\postgres.exe\r\nEND\r\n` }
  })
  // Loaded after the mock: the module takes spawnSync when it is required.
  delete require.cache[require.resolve('../src/processes')]
  const fresh = require('../src/processes')
  const pgdata = pgdataWith(`${POSTMASTER}\n/data\n${STARTED}\n`)
  t.after(() => fs.rmSync(pgdata, { recursive: true, force: true }))

  assert.equal(fresh.stopPostgresFromPidFile(pgdata, () => {}, { pidAlive: () => false }).state, 'failed')
  assert.deepEqual([...new Set(actions)], ['powershell.exe'])
})

test('with a dead postmaster nothing else is killed', async (t) => {
  for (const [name, options] of [
    ['a PostgreSQL installed elsewhere', { bin: ELSEWHERE }],
    ['a folder that only looks alike', { bin: 'C:\\not-embedded-pg\\bin' }],
    ['no leftovers', { children: [] }],
    ['a list that cannot be read', { readable: () => false }],
  ]) {
    await t.test(name, (t) => {
      const fake = cluster({ alive: false, ...options })

      assert.equal(stopCluster(t, fake).state, 'none')
      assert.deepEqual(fake.actions, [])
    })
  }

  await t.test('a live pid that is not postgres.exe', (t) => {
    const fake = cluster({ image: 'notepad.exe' })

    assert.equal(stopCluster(t, fake).state, 'none')
    assert.deepEqual(fake.actions, [])
  })
})

/** A tasklist that cannot say which program a pid is. */
function mute(fake) {
  fake.deps.imageNameOf = () => undefined
  return fake
}

test('when tasklist cannot say, a pid in the list of postgres.exe is stopped as one', async (t) => {
  await t.test('the postmaster', (t) => {
    const fake = mute(cluster({ pgCtl: 'works' }))

    assert.equal(stopCluster(t, fake).state, 'killed')
    assert.deepEqual(fake.actions, ['pg_ctl'])
  })

  await t.test('a leftover', (t) => {
    const fake = mute(cluster({ alive: false }))

    assert.equal(stopCluster(t, fake).state, 'killed')
    assert.deepEqual(fake.actions, ['kill 4243', 'kill 4244'])
  })
})

test('when neither tasklist nor the list can say, the stop fails and nothing is killed', (t) => {
  const fake = mute(cluster({ pgCtl: 'works', readable: () => false }))
  const { state, pgdata } = stopCluster(t, fake)

  assert.equal(state, 'failed')
  assert.throws(() => requirePostgresStopped(pgdata, () => {}, fake.deps), /still running/)
  assert.equal(killPostgresFromPidFile(pgdata, () => {}, fake.deps), false)
  assert.deepEqual(fake.actions, [])
})

test('a leftover whose program cannot be read is not killed and does not count as gone', (t) => {
  const fake = cluster({ alive: false, children: [4243] })
  const list = fake.deps.listPostgres
  let asked = false
  fake.deps.imageNameOf = () => {
    asked = true
    return undefined
  }
  // The list is read for the children, and not right after tasklist failed.
  fake.deps.listPostgres = () => {
    if (!asked) return list()
    asked = false
    return null
  }

  assert.equal(stopCluster(t, fake).state, 'failed')
  assert.deepEqual(fake.actions, [])
  assert.ok(fake.processes.has(4243))
})

test('when tasklist cannot say and the list lacks the pid, it was reused: nothing is killed', (t) => {
  const fake = mute(cluster({ image: 'notepad.exe' }))

  assert.equal(stopCluster(t, fake).state, 'none')
  assert.deepEqual(fake.actions, [])
})

test('a pid that ends between the two questions is nothing to stop', (t) => {
  const fake = cluster()
  fake.deps.imageNameOf = () => null
  fake.deps.listPostgres = () => assert.fail('tasklist said that there is no such process')

  assert.equal(stopCluster(t, fake).state, 'none')
  assert.deepEqual(fake.actions, [])
})

test('tasklist says which program a pid is, that there is none, or nothing', {
  skip: process.platform !== 'win32',
}, async (t) => {
  await t.test('this process', () => {
    assert.equal(imageNameOf(process.pid), 'node.exe')
  })

  await t.test('a pid that does not exist', () => {
    const ended = spawnSync(process.execPath, ['-e', ''], { windowsHide: true })
    assert.equal(imageNameOf(ended.pid), null)
  })

  await t.test('a tasklist that cannot start', (t) => {
    const root = process.env.SystemRoot
    const empty = pgdataWith(null)
    t.after(() => fs.rmSync(empty, { recursive: true, force: true }))
    process.env.SystemRoot = empty
    t.after(() => {
      process.env.SystemRoot = root
    })
    // Loaded again: the module reads SystemRoot when it is required.
    delete require.cache[require.resolve('../src/processes')]

    assert.equal(require('../src/processes').imageNameOf(process.pid), undefined)
  })
})

/** A clock that only moves when it sleeps. `waited` is how long it slept. */
function fakeClock() {
  const clock = { waited: 0, now: () => clock.waited }
  clock.sleep = (ms) => {
    clock.waited += ms
  }
  return clock
}

/** Fails the first `times` reads with `code`, then reads. */
function failingReads(code, times) {
  let left = times
  return (...args) => {
    if (left > 0) {
      left -= 1
      failing(code)()
    }
    return fs.readFileSync(...args)
  }
}

test('a postmaster.pid that is busy for a moment is read at the next try', async (t) => {
  for (const code of ['EBUSY', 'EPERM']) {
    await t.test(code, (t) => {
      const clock = fakeClock()
      const fake = cluster({ pgCtl: 'works' })
      Object.assign(fake.deps, { clock, readFileSync: failingReads(code, 1) })

      assert.equal(stopCluster(t, fake).state, 'killed')
      assert.deepEqual(fake.actions, ['pg_ctl'])
      assert.ok(clock.waited > 0 && clock.waited < 1_000, `waited=${clock.waited}`)
    })
  }
})

test('a postmaster.pid that cannot be read for 10 seconds fails the stop', async (t) => {
  for (const code of ['EBUSY', 'EPERM']) {
    await t.test(code, (t) => {
      const clock = fakeClock()
      const fake = cluster({ pgCtl: 'works' })
      Object.assign(fake.deps, { clock, readFileSync: failingReads(code, Infinity) })
      const { state, pid, pgdata } = stopCluster(t, fake)

      assert.deepEqual({ state, pid }, { state: 'failed', pid: null })
      assert.equal(clock.waited, 10_000)
      assert.throws(() => requirePostgresStopped(pgdata, () => {}, fake.deps), /still running/)
      assert.deepEqual(fake.actions, [])

      t.mock.method(fs, 'readSync', failing('EBUSY'))
      fs.writeFileSync(path.join(pgdata, 'epg-lock'), '')
      assert.equal(stopPostgresFromPidFile(pgdata, () => {}, fake.deps).state, 'in-use')
    })
  }
})

test('a postmaster.pid that is not there is not waited for', (t) => {
  const clock = fakeClock()
  const fake = cluster()
  Object.assign(fake.deps, { clock })

  assert.equal(stopCluster(t, fake, null).state, 'none')
  assert.equal(clock.waited, 0)
})

test('while the data lock is held, neither pg_ctl nor any kill is called', async (t) => {
  for (const alive of [true, false]) {
    await t.test(alive ? 'live postmaster' : 'leftovers only', (t) => {
      t.mock.method(fs, 'readSync', failing('EBUSY'))
      const fake = cluster({ pgCtl: 'works', alive })
      const pgdata = lockedFolder(t)

      assert.equal(stopPostgresFromPidFile(pgdata, () => {}, fake.deps).state, 'in-use')
      assert.deepEqual(fake.actions, [])
    })
  }
})

test('a real leftover of a dead postmaster is found and ended', {
  skip: process.platform !== 'win32',
  timeout: 60_000,
}, async (t) => {
  // A copy of node.exe stands in for postgres.exe; it ends by itself if the test cannot end it.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-proc-test-'))
  let leftover = null
  t.after(async () => {
    if (leftover !== null && pidAlive(leftover)) process.kill(leftover)
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  })
  const bin = path.join(root, 'embedded-pg', 'PG-test', 'bin')
  fs.mkdirSync(bin, { recursive: true })
  const exe = path.join(bin, 'postgres.exe')
  fs.copyFileSync(process.execPath, exe)

  // The parent starts it and ends at once, leaving a leftover with a dead parent pid.
  const startedAt = Math.floor(Date.now() / 1000) - 2
  const parent = spawnSync(
    process.execPath,
    [
      '-e',
      "const child = require('node:child_process').spawn(process.argv[1], ['-e', 'setTimeout(() => {}, 40000)']," +
        " { detached: true, stdio: 'ignore' }); child.unref(); process.stdout.write(String(child.pid))",
      exe,
    ],
    { encoding: 'utf8', windowsHide: true },
  )
  leftover = Number(parent.stdout)
  assert.ok(pidAlive(leftover), 'the leftover is running')
  const pgdata = path.join(root, 'pgdata')
  fs.mkdirSync(pgdata)
  const startedSecond = (second) =>
    fs.writeFileSync(path.join(pgdata, 'postmaster.pid'), `${parent.pid}\n${pgdata}\n${second}\n`)

  // As if the postmaster had started later: the real creation time is read, and it is older.
  startedSecond(startedAt + 3600)
  assert.equal(stopPostgresFromPidFile(pgdata, () => {}).state, 'none')
  assert.ok(pidAlive(leftover))

  startedSecond(startedAt)
  assert.equal(stopPostgresFromPidFile(pgdata, () => {}).state, 'killed')
  assert.equal(pidAlive(leftover), false)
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
