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
