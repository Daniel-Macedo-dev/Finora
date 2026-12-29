'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const os = require('node:os')
const path = require('node:path')

const config = require('../src/config')

/** Sets FINORA_DESKTOP_DATA_DIR for one test; nothing here touches the disk. */
function dataDirOverride(t, value) {
  const before = process.env.FINORA_DESKTOP_DATA_DIR
  const set = (next) => {
    if (next === undefined) delete process.env.FINORA_DESKTOP_DATA_DIR
    else process.env.FINORA_DESKTOP_DATA_DIR = next
  }
  set(value)
  t.after(() => set(before))
}

test('the window profile is %APPDATA%\\Finora, as the installed app has it', (t) => {
  dataDirOverride(t, undefined)
  const appData = path.join(os.tmpdir(), 'Roaming')

  assert.equal(config.profileDir(appData), path.join(appData, 'Finora'))
})

test('with the data folder overridden, the window profile is its subfolder "profile"', (t) => {
  const dir = path.join(os.tmpdir(), 'finora-config')
  dataDirOverride(t, dir)

  assert.equal(config.profileDir(path.join(os.tmpdir(), 'Roaming')), path.join(dir, 'profile'))
})

test('the paths of a restore are inside the data folder', (t) => {
  const dir = path.join(os.tmpdir(), 'finora-config')
  dataDirOverride(t, dir)
  const paths = config.paths()

  assert.equal(paths.beforeRestore, path.join(dir, 'pgdata-before-restore'))
  assert.equal(paths.restoreWork, path.join(dir, 'restore-work'))
  assert.equal(paths.unpacked, path.join(dir, 'restore-work', 'pgdata'))
  assert.equal(paths.safetyDir, path.join(dir, 'restore-safety'))
  assert.equal(paths.recordFile, path.join(dir, 'restore-record.json'))
})
