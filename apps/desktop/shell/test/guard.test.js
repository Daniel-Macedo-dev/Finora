'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const {
  compareSemver,
  decideStartup,
  backupDirName,
  selectBackupsToPrune,
  hasBackupFor,
} = require('../src/guard')

test('compareSemver orders by number, not by text', () => {
  assert.equal(compareSemver('0.0.1', '0.0.2'), -1)
  assert.equal(compareSemver('0.0.2', '0.0.1'), 1)
  assert.equal(compareSemver('0.0.10', '0.0.9'), 1)
  assert.equal(compareSemver('1.0.0', '0.99.99'), 1)
  assert.equal(compareSemver('2.3.4', '2.3.4'), 0)
})

test('compareSemver puts a pre-release below its release and compares identifiers', () => {
  assert.equal(compareSemver('1.0.0-beta.1', '1.0.0'), -1)
  assert.equal(compareSemver('1.0.0', '1.0.0-rc.1'), 1)
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-beta'), -1)
  assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.11'), -1)
  assert.equal(compareSemver('1.0.0-1', '1.0.0-alpha'), -1)
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1)
})

test('compareSemver ignores build metadata and a leading v', () => {
  assert.equal(compareSemver('1.2.3+abc', '1.2.3+xyz'), 0)
  assert.equal(compareSemver('v1.2.3', '1.2.3'), 0)
})

test('compareSemver refuses text that is not a version', () => {
  assert.throws(() => compareSemver('abc', '1.0.0'), TypeError)
  assert.throws(() => compareSemver('1.0.0', '1.0'), TypeError)
  assert.throws(() => compareSemver('1.0.0', undefined), TypeError)
})

test('decideStartup: no usable record means first run', () => {
  assert.equal(decideStartup(undefined, '0.0.1'), 'first-run')
  assert.equal(decideStartup(null, '0.0.1'), 'first-run')
  assert.equal(decideStartup('', '0.0.1'), 'first-run')
  assert.equal(decideStartup('not-a-version', '0.0.1'), 'first-run')
})

test('decideStartup: same, upgrade and downgrade', () => {
  assert.equal(decideStartup('0.0.1', '0.0.1'), 'same')
  assert.equal(decideStartup('0.0.1', '0.0.2'), 'upgrade')
  assert.equal(decideStartup('0.0.2', '0.0.1'), 'downgrade')
  assert.equal(decideStartup('0.10.0', '0.9.0'), 'downgrade')
  assert.equal(decideStartup('1.0.0-rc.1', '1.0.0'), 'upgrade')
})

test('the step from 0.0.1 to 1.1.0 is an upgrade, and going back is a downgrade', () => {
  assert.equal(compareSemver('1.1.0', '0.0.1'), 1)
  assert.equal(decideStartup('0.0.1', '1.1.0'), 'upgrade')
  assert.equal(decideStartup('1.1.0', '0.0.1'), 'downgrade')
  assert.equal(decideStartup('1.1.0', '1.0.0'), 'downgrade')
})

test('1.1.0 and 0.0.1 upgrade to 1.2.0, and 1.2.0 data is refused by 1.1.0', () => {
  assert.equal(compareSemver('1.2.0', '1.1.0'), 1)
  assert.equal(decideStartup('1.1.0', '1.2.0'), 'upgrade')
  assert.equal(decideStartup('0.0.1', '1.2.0'), 'upgrade')
  assert.equal(decideStartup('1.2.0', '1.1.0'), 'downgrade')
})

test('1.2.0, 1.1.0 and 0.0.1 upgrade to 1.3.0, and 1.3.0 data is refused by 1.2.0', () => {
  assert.equal(compareSemver('1.3.0', '1.2.0'), 1)
  assert.equal(decideStartup('1.2.0', '1.3.0'), 'upgrade')
  assert.equal(decideStartup('1.1.0', '1.3.0'), 'upgrade')
  assert.equal(decideStartup('0.0.1', '1.3.0'), 'upgrade')
  assert.equal(decideStartup('1.3.0', '1.2.0'), 'downgrade')
})

test('1.3.0 and older upgrade to 1.3.1, and 1.3.1 data is refused by 1.3.0', () => {
  assert.equal(compareSemver('1.3.1', '1.3.0'), 1)
  assert.equal(decideStartup('1.3.0', '1.3.1'), 'upgrade')
  assert.equal(decideStartup('1.2.0', '1.3.1'), 'upgrade')
  assert.equal(decideStartup('1.1.0', '1.3.1'), 'upgrade')
  assert.equal(decideStartup('0.0.1', '1.3.1'), 'upgrade')
  assert.equal(decideStartup('1.3.1', '1.3.0'), 'downgrade')
})

test('1.3.1 and older upgrade to 1.3.2, and 1.3.2 data is refused by 1.3.1', () => {
  assert.equal(compareSemver('1.3.2', '1.3.1'), 1)
  assert.equal(decideStartup('1.3.1', '1.3.2'), 'upgrade')
  assert.equal(decideStartup('1.3.0', '1.3.2'), 'upgrade')
  assert.equal(decideStartup('1.2.0', '1.3.2'), 'upgrade')
  assert.equal(decideStartup('1.1.0', '1.3.2'), 'upgrade')
  assert.equal(decideStartup('0.0.1', '1.3.2'), 'upgrade')
  assert.equal(decideStartup('1.3.2', '1.3.1'), 'downgrade')
})

test('1.3.2 and older upgrade to 1.3.3, and 1.3.3 data is refused by 1.3.2', () => {
  assert.equal(compareSemver('1.3.3', '1.3.2'), 1)
  assert.equal(decideStartup('1.3.2', '1.3.3'), 'upgrade')
  assert.equal(decideStartup('1.3.1', '1.3.3'), 'upgrade')
  assert.equal(decideStartup('1.3.0', '1.3.3'), 'upgrade')
  assert.equal(decideStartup('1.2.0', '1.3.3'), 'upgrade')
  assert.equal(decideStartup('1.1.0', '1.3.3'), 'upgrade')
  assert.equal(decideStartup('0.0.1', '1.3.3'), 'upgrade')
  assert.equal(decideStartup('1.3.3', '1.3.2'), 'downgrade')
})

test('backupDirName uses the old version and a UTC stamp', () => {
  const when = new Date(Date.UTC(2026, 11, 18, 9, 5, 7))
  assert.equal(backupDirName('0.0.1', when), 'pgdata-0.0.1-20261218T090507')
})

test('backupDirName refuses a version that could escape the backups folder', () => {
  assert.throws(() => backupDirName('..\\evil', new Date()), TypeError)
  assert.throws(() => backupDirName('', new Date()), TypeError)
})

test('selectBackupsToPrune keeps the newest N by stamp, whatever the order', () => {
  const names = [
    'pgdata-0.0.3-20261220T000000',
    'pgdata-0.0.1-20261201T000000',
    'pgdata-0.0.2-20261210T000000',
    'pgdata-0.0.4-20261230T000000',
    'pgdata-0.0.1-20261105T120000',
  ]
  assert.deepEqual(selectBackupsToPrune(names, 3).sort(), [
    'pgdata-0.0.1-20261105T120000',
    'pgdata-0.0.1-20261201T000000',
  ])
})

test('selectBackupsToPrune leaves alone what is not a backup folder', () => {
  const names = ['notes', 'pgdata-0.0.1-20261201T000000.partial', 'pgdata-0.0.1-20261201T000000']
  assert.deepEqual(selectBackupsToPrune(names, 1), [])
})

test('selectBackupsToPrune returns nothing when there are N or fewer', () => {
  assert.deepEqual(selectBackupsToPrune([], 3), [])
  assert.deepEqual(
    selectBackupsToPrune(['pgdata-0.0.1-20261201T000000', 'pgdata-0.0.2-20261202T000000'], 3),
    [],
  )
})

test('hasBackupFor matches the exact old version only', () => {
  const names = ['pgdata-0.0.1-20261201T000000', 'pgdata-0.0.10-20261202T000000']
  assert.equal(hasBackupFor(names, '0.0.1'), true)
  assert.equal(hasBackupFor(names, '0.0.10'), true)
  assert.equal(hasBackupFor(names, '0.0.2'), false)
  assert.equal(hasBackupFor(['pgdata-0.0.1-20261201T000000.partial'], '0.0.1'), false)
})
