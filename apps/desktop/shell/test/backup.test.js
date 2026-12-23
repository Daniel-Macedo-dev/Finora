'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { coldBackup } = require('../src/backup')

function scratch() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-backup-test-'))
  const pgdata = path.join(dir, 'pgdata')
  fs.mkdirSync(path.join(pgdata, 'base', '1'), { recursive: true })
  fs.writeFileSync(path.join(pgdata, 'PG_VERSION'), '16\n')
  fs.writeFileSync(path.join(pgdata, 'base', '1', '1234'), 'rows')
  return { dir, pgdata, backupsDir: path.join(dir, 'backups') }
}

function at(day) {
  return new Date(Date.UTC(2026, 11, day, 10, 0, 0))
}

test('coldBackup copies the whole data directory and logs BACKUP OK', async () => {
  const { dir, pgdata, backupsDir } = scratch()
  const lines = []
  const target = await coldBackup({
    pgdata,
    backupsDir,
    oldVersion: '0.0.1',
    now: at(10),
    log: (line) => lines.push(line),
  })
  assert.equal(path.basename(target), 'pgdata-0.0.1-20261210T100000')
  assert.equal(fs.readFileSync(path.join(target, 'PG_VERSION'), 'utf8'), '16\n')
  assert.equal(fs.readFileSync(path.join(target, 'base', '1', '1234'), 'utf8'), 'rows')
  assert.deepEqual(lines, [`BACKUP OK ${target}`])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('coldBackup keeps only the last 3 backups', async () => {
  const { dir, pgdata, backupsDir } = scratch()
  for (const [version, day] of [['0.0.1', 1], ['0.0.2', 2], ['0.0.3', 3], ['0.0.4', 4]]) {
    await coldBackup({ pgdata, backupsDir, oldVersion: version, now: at(day), log: () => {} })
  }
  assert.deepEqual(fs.readdirSync(backupsDir).sort(), [
    'pgdata-0.0.2-20261202T100000',
    'pgdata-0.0.3-20261203T100000',
    'pgdata-0.0.4-20261204T100000',
  ])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('coldBackup does not copy again when a backup of that old version exists', async () => {
  const { dir, pgdata, backupsDir } = scratch()
  const first = await coldBackup({ pgdata, backupsDir, oldVersion: '0.0.1', now: at(1), log: () => {} })
  const lines = []
  const second = await coldBackup({
    pgdata,
    backupsDir,
    oldVersion: '0.0.1',
    now: at(2),
    log: (line) => lines.push(line),
  })
  assert.equal(second, null)
  assert.equal(fs.readdirSync(backupsDir).length, 1)
  assert.ok(fs.existsSync(first))
  assert.match(lines[0], /^BACKUP SKIPPED /)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('coldBackup sweeps a half-written copy left by a crash', async () => {
  const { dir, pgdata, backupsDir } = scratch()
  fs.mkdirSync(path.join(backupsDir, 'pgdata-0.0.9-20261201T000000.partial'), { recursive: true })
  await coldBackup({ pgdata, backupsDir, oldVersion: '0.0.1', now: at(5), log: () => {} })
  assert.deepEqual(fs.readdirSync(backupsDir), ['pgdata-0.0.1-20261205T100000'])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('coldBackup stops an orphaned postgres before it copies (never a hot copy)', async () => {
  const { dir, pgdata, backupsDir } = scratch()
  const order = []
  const target = await coldBackup({
    pgdata,
    backupsDir,
    oldVersion: '0.0.1',
    now: at(6),
    log: () => {},
    killPostgres: (dataDir, log) => {
      // At this moment the copy must not exist yet.
      order.push(['kill', dataDir, typeof log, fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir) : []])
      return true
    },
  })
  assert.equal(order.length, 1)
  assert.equal(order[0][0], 'kill')
  assert.equal(order[0][1], pgdata)
  assert.equal(order[0][2], 'function')
  assert.deepEqual(order[0][3], [], 'no backup folder content before the kill')
  assert.ok(fs.existsSync(target))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('coldBackup aborts without any copy when a live postgres cannot be stopped', async () => {
  const { dir, pgdata, backupsDir } = scratch()
  const lines = []
  await assert.rejects(
    coldBackup({
      pgdata,
      backupsDir,
      oldVersion: '0.0.1',
      now: at(9),
      log: (line) => lines.push(line),
      killPostgres: () => {
        throw new Error('PostgreSQL (pid 4242) is still running and could not be stopped')
      },
    }),
    /still running/,
  )
  assert.deepEqual(fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir) : [], [])
  assert.equal(lines.some((line) => /^BACKUP OK/.test(line)), false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('coldBackup still copies when the stop succeeds (true or false: both mean "not running now")', async () => {
  for (const [index, result] of [true, false].entries()) {
    const { dir, pgdata, backupsDir } = scratch()
    const target = await coldBackup({
      pgdata,
      backupsDir,
      oldVersion: '0.0.1',
      now: at(10 + index),
      log: () => {},
      killPostgres: () => result,
    })
    assert.ok(fs.existsSync(path.join(target, 'PG_VERSION')))
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('coldBackup uses the strict stop by default (a hot copy is never an option)', () => {
  const { defaultKillPostgres } = require('../src/backup')
  assert.equal(defaultKillPostgres, require('../src/processes').requirePostgresStopped)
})

test('coldBackup does not copy when stopping postgres throws', async () => {
  const { dir, pgdata, backupsDir } = scratch()
  await assert.rejects(
    coldBackup({
      pgdata,
      backupsDir,
      oldVersion: '0.0.1',
      now: at(7),
      log: () => {},
      killPostgres: () => {
        throw new Error('taskkill failed')
      },
    }),
    /taskkill failed/,
  )
  assert.deepEqual(fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir) : [], [])
  fs.rmSync(dir, { recursive: true, force: true })
})

test('coldBackup still stops postgres when a backup of that version exists (nothing copied)', async () => {
  const { dir, pgdata, backupsDir } = scratch()
  await coldBackup({ pgdata, backupsDir, oldVersion: '0.0.1', now: at(1), log: () => {}, killPostgres: () => false })
  let kills = 0
  const second = await coldBackup({
    pgdata,
    backupsDir,
    oldVersion: '0.0.1',
    now: at(2),
    log: () => {},
    killPostgres: () => {
      kills += 1
      return false
    },
  })
  assert.equal(second, null)
  assert.equal(kills, 1)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('coldBackup reads a postmaster.pid of a dead process and does not choke (default kill is a no-op there)', async () => {
  const { dir, pgdata, backupsDir } = scratch()
  fs.writeFileSync(path.join(pgdata, 'postmaster.pid'), '99999999\n')
  const target = await coldBackup({ pgdata, backupsDir, oldVersion: '0.0.1', now: at(8), log: () => {} })
  assert.ok(fs.existsSync(target))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('coldBackup copies, prunes and deletes nothing while the data lock is held', async (t) => {
  const { dir, pgdata, backupsDir } = scratch()
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(pgdata, 'epg-lock'), '')
  const before = [1, 2, 3, 4].map((day) => `pgdata-0.0.${day}-2026120${day}T100000`)
  before.push('pgdata-0.0.5-20261205T100000.partial')
  for (const name of before) fs.mkdirSync(path.join(backupsDir, name), { recursive: true })
  t.mock.method(fs, 'readSync', () => {
    throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
  })

  await assert.rejects(coldBackup({ pgdata, backupsDir, oldVersion: '0.0.9', now: at(8), log: () => {} }), {
    code: 'DATA_IN_USE',
  })
  assert.deepEqual(fs.readdirSync(backupsDir).sort(), before)
})

test('coldBackup fails loudly when there is no data directory', async () => {
  const { dir, backupsDir } = scratch()
  await assert.rejects(
    coldBackup({
      pgdata: path.join(dir, 'missing'),
      backupsDir,
      oldVersion: '0.0.1',
      now: at(1),
      log: () => {},
    }),
  )
  assert.deepEqual(fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir) : [], [])
  fs.rmSync(dir, { recursive: true, force: true })
})
