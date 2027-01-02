'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const format = require('../src/backupFormat')

const SHA = 'a'.repeat(64)

function manifest(changes = {}) {
  return {
    format: 'finora-backup',
    formatVersion: 1,
    appVersion: '1.3.2',
    postgresMajor: 16,
    createdAt: '2026-12-27T19:46:26Z',
    directories: ['base', 'base/1', 'pg_notify'],
    files: [file('PG_VERSION', 3), file('global/pg_control', 8192), file('base/1/1234', 0)],
    ...changes,
  }
}

function file(path, bytes = 1, sha256 = SHA) {
  return { path, bytes, sha256 }
}

/** The manifest with one file more. */
function withFile(path) {
  return manifest({ files: [...manifest().files, file(path)] })
}

const problemOf = (value, appVersion = '1.3.2') =>
  format.checkManifest(typeof value === 'string' ? value : JSON.stringify(value), appVersion).problem

test('the constants of the file format are those of the specification', () => {
  assert.equal(format.EXTENSION, '.finora')
  assert.equal(format.PARTIAL_SUFFIX, '.partial')
  assert.equal(format.MANIFEST_NAME, 'manifest.json')
  assert.equal(format.DATA_PREFIX, 'pgdata/')
  assert.equal(format.FORMAT, 'finora-backup')
  assert.equal(format.FORMAT_VERSION, 1)
  assert.equal(format.POSTGRES_MAJOR, 16)
  assert.deepEqual(format.EXCLUDED_FILES, ['epg-lock', 'postmaster.pid', 'postmaster.opts'])
})

test('the file names use the local time, and a repeated safety copy gets -2, -3', () => {
  const when = new Date(2026, 0, 5, 7, 8, 9)
  assert.equal(format.copyFileName(when), 'Finora-copia-2026-01-05-0708.finora')
  assert.equal(format.safetyCopyName(when), 'Finora-antes-de-restaurar-2026-01-05-070809.finora')
  assert.equal(format.safetyCopyName(when, 2), 'Finora-antes-de-restaurar-2026-01-05-070809-2.finora')
  assert.equal(format.safetyCopyName(when, 3), 'Finora-antes-de-restaurar-2026-01-05-070809-3.finora')
})

test('a built manifest passes the check, with createdAt in UTC without milliseconds', () => {
  const built = format.buildManifest({
    appVersion: '1.3.2',
    createdAt: format.createdAtText(new Date(Date.UTC(2026, 11, 27, 19, 46, 26, 999))),
    directories: manifest().directories,
    files: manifest().files,
  })
  assert.deepEqual(built, manifest())
  assert.deepEqual(format.checkManifest(JSON.stringify(built), '1.3.2'), { manifest: built })
})

test('an unknown extra field is ignored', () => {
  assert.equal(problemOf(manifest({ note: 'extra' })), undefined)
})

test('what is not JSON or has another format is not a Finora copy', () => {
  for (const value of ['', 'PK', '{"format":', 'null', '[]', '7']) assert.equal(problemOf(value), 'NOT_A_COPY', value)
  assert.equal(problemOf(manifest({ format: 'other-backup' })), 'NOT_A_COPY')
  assert.equal(problemOf(manifest({ format: undefined })), 'NOT_A_COPY')
})

test('a newer format or app version is told before anything else that is wrong', () => {
  assert.equal(problemOf(manifest({ formatVersion: 2, files: 'x', postgresMajor: 17 })), 'NEWER')
  for (const appVersion of ['1.3.3', '1.4.0', '2.0.0', '1.10.0']) {
    assert.equal(problemOf(manifest({ appVersion, postgresMajor: 17 })), 'NEWER', appVersion)
  }
  for (const appVersion of ['1.3.2', '1.3.1', '0.0.1']) assert.equal(problemOf(manifest({ appVersion })), undefined)
})

test('another postgresMajor is told before damage', () => {
  assert.equal(problemOf(manifest({ postgresMajor: 15 })), 'OTHER_POSTGRES')
  assert.equal(problemOf(manifest({ postgresMajor: 17, files: [] })), 'OTHER_POSTGRES')
})

test('a field that is missing, of another type or outside its values is damage', () => {
  const fields = ['formatVersion', 'appVersion', 'postgresMajor', 'createdAt', 'directories', 'files']
  for (const field of fields) assert.equal(problemOf(manifest({ [field]: undefined })), 'DAMAGED', `no ${field}`)
  const wrong = [
    { formatVersion: '1' },
    { formatVersion: '2' },
    { formatVersion: 0 },
    { formatVersion: 1.5 },
    { appVersion: 132 },
    { appVersion: '1.3' },
    { appVersion: 'v1.3.2' },
    { appVersion: '9.0.0-beta' },
    { postgresMajor: '16' },
    { postgresMajor: 16.5 },
    { createdAt: 0 },
    { createdAt: '2026-12-27T19:46:26.000Z' },
    { createdAt: '2026-12-27T19:46:26' },
    { createdAt: '2026-02-30T10:00:00Z' },
    { createdAt: '2026-13-01T10:00:00Z' },
    { directories: 'base' },
    { directories: [1] },
    { files: {} },
    { files: [null] },
  ]
  for (const changes of wrong) assert.equal(problemOf(manifest(changes)), 'DAMAGED', JSON.stringify(changes))
})

test('the bytes and sha256 of a file are checked', () => {
  const rest = manifest().files.slice(1)
  for (const first of [
    { bytes: 3, sha256: SHA },
    { path: 'PG_VERSION', sha256: SHA },
    { path: 'PG_VERSION', bytes: 3 },
    file('PG_VERSION', -1),
    file('PG_VERSION', 1.5),
    file('PG_VERSION', '3'),
    file('PG_VERSION', 3, 'A'.repeat(64)),
    file('PG_VERSION', 3, 'a'.repeat(63)),
    file('PG_VERSION', 3, 'g'.repeat(64)),
  ]) {
    assert.equal(problemOf(manifest({ files: [first, ...rest] })), 'DAMAGED', JSON.stringify(first))
  }
})

test('a file above 4 GB is a valid size', () => {
  const files = [...manifest().files, file('base/1/big', 5 * 1024 ** 3)]
  assert.equal(problemOf(manifest({ files })), undefined)
})

test('an unsafe path is damage, in the files and in the folders', () => {
  const unsafe = [
    '',
    '/base/x',
    'C:/x',
    'base\\x',
    'base/x:stream',
    'base/a\nb',
    'base/a\u0000',
    'base/a\u007f',
    'base//x',
    'base/x/',
    './x',
    'base/../x',
    '..',
    'base/x.',
    'base/x ',
    'base./x',
    'CON',
    'base/prn',
    'base/Aux.txt',
    'nul.tar.gz',
    'com1',
    'base/COM9.log',
    'lpt1',
    'LPT9.x/y',
  ]
  for (const path of unsafe) {
    assert.equal(format.isSafePath(path), false, JSON.stringify(path))
    assert.equal(problemOf(withFile(path)), 'DAMAGED', JSON.stringify(path))
    assert.equal(problemOf(manifest({ directories: [path] })), 'DAMAGED', JSON.stringify(path))
  }
})

test('names that only look like unsafe ones are safe', () => {
  for (const path of ['.hidden', 'a..b', 'console', 'com10', 'lpt0', 'base/com.1', 'ações e contas/é ü.dat']) {
    assert.equal(format.isSafePath(path), true, path)
    assert.equal(problemOf(withFile(path)), undefined, path)
  }
})

test('paths that differ only in capital letters are the same path', () => {
  assert.equal(problemOf(withFile('pg_version')), 'DAMAGED')
  assert.equal(problemOf(withFile('BASE/1/1234')), 'DAMAGED')
  assert.equal(problemOf(manifest({ directories: ['base', 'Base'] })), 'DAMAGED')
})

test('one path cannot be a file and a folder', () => {
  assert.equal(problemOf(withFile('PG_NOTIFY')), 'DAMAGED') // listed as a folder
  assert.equal(problemOf(withFile('global')), 'DAMAGED') // the folder of global/pg_control
  assert.equal(problemOf(manifest({ directories: ['base/1/1234/deeper'] })), 'DAMAGED')
})

test('a file that Finora never copies, at the root of the data folder, is damage in any capital letters', () => {
  for (const path of ['epg-lock', 'postmaster.pid', 'postmaster.opts', 'EPG-LOCK', 'Postmaster.PID', 'postmaster.Opts']) {
    assert.equal(problemOf(withFile(path)), 'DAMAGED', path)
  }
})

test('a folder or a nested file with such a name may be in a real copy', () => {
  for (const name of format.EXCLUDED_FILES) {
    assert.equal(problemOf(withFile(`base/1/${name}`)), undefined, name)
    assert.equal(problemOf(withFile(`${name.toUpperCase()}/1`)), undefined, name)
    assert.equal(problemOf(manifest({ directories: [...manifest().directories, name] })), undefined, name)
  }
})

test('PG_VERSION and global/pg_control must be in the list', () => {
  for (const missing of ['PG_VERSION', 'global/pg_control']) {
    const files = manifest().files.filter((entry) => entry.path !== missing)
    assert.equal(problemOf(manifest({ files })), 'DAMAGED', missing)
  }
})
