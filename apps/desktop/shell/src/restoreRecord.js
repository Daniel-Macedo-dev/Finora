'use strict'

// The restore record: a small JSON file that says how far a restore got, so that the next start can
// finish or undo it. `disk` is the fs functions used, replaceable in tests.

const fs = require('node:fs')

const STATES = ['started', 'confirmed', 'erased', 'undone']

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value)

/**
 * state; whether there was a data folder; whether the data of before is kept as a folder; the
 * previous content of shell-state.json; the createdAt of the copy; the safety copy (null until one
 * is made). keptDir, interrupted and shown (the result of a restore that worked was seen) are only
 * there once they are known. Extra fields are allowed.
 */
const isRecord = (value) =>
  isObject(value) &&
  STATES.includes(value.state) &&
  typeof value.hadData === 'boolean' &&
  typeof value.keep === 'boolean' &&
  isObject(value.previousState) &&
  typeof value.createdAt === 'string' &&
  (value.safetyCopy === null || typeof value.safetyCopy === 'string') &&
  (value.keptDir === undefined || typeof value.keptDir === 'string') &&
  (value.interrupted === undefined || typeof value.interrupted === 'boolean') &&
  (value.shown === undefined || typeof value.shown === 'boolean')

/** Makes sure that what was written to the file, and its name, are on the disk. */
function flushFile(file, disk = fs) {
  const handle = disk.openSync(file, 'r+')
  try {
    disk.fsyncSync(handle)
  } finally {
    disk.closeSync(handle)
  }
}

/**
 * Replaces the record in one step: the text is flushed to a temp file, which is then renamed over
 * the record, and the record is flushed before this returns. After an interruption the file holds
 * the old record or the new one, never a part. When this throws, either of the two may be there.
 */
function writeRecord(file, record, disk = fs) {
  if (!isRecord(record)) throw new TypeError(`not a whole restore record: state ${record?.state}`)
  const temp = `${file}.tmp`
  const handle = disk.openSync(temp, 'w')
  try {
    disk.writeFileSync(handle, `${JSON.stringify(record)}\n`)
    disk.fsyncSync(handle)
  } finally {
    disk.closeSync(handle)
  }
  disk.renameSync(temp, file)
  flushFile(file, disk)
}

/**
 * { status: 'missing' }, { status: 'unreadable' } (read error, bad JSON, wrong shape or state) or
 * { status: 'ok', record }. Never throws.
 */
function readRecord(file, disk = fs) {
  try {
    const record = JSON.parse(disk.readFileSync(file, 'utf8'))
    return isRecord(record) ? { status: 'ok', record } : { status: 'unreadable' }
  } catch (error) {
    return { status: error.code === 'ENOENT' ? 'missing' : 'unreadable' }
  }
}

/** A record that is already gone is not an error. */
function removeRecord(file, disk = fs) {
  disk.rmSync(file, { force: true })
}

module.exports = { flushFile, readRecord, removeRecord, writeRecord }
