'use strict'

const fs = require('node:fs')
const path = require('node:path')

const DISK_WAIT_MS = 10_000
const DISK_RETRY_MS = 250

/** Sleeps by blocking the thread: for what also runs from process.on('exit'). */
const blockingClock = {
  now: () => Date.now(),
  sleep: (ms) => {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
  },
}

/**
 * Runs `action` again while it throws, for up to 10 s, then throws its last error. An error that is
 * `final` is thrown at once. Returns what `action` returns; when a sleep of `clock` returns a
 * promise, a try after it comes as a promise.
 */
function retry(action, { clock = blockingClock, final = () => false } = {}) {
  const deadline = clock.now() + DISK_WAIT_MS
  const attempt = () => {
    try {
      return action()
    } catch (error) {
      if (final(error) || clock.now() >= deadline) throw error
      const slept = clock.sleep(DISK_RETRY_MS)
      return slept ? slept.then(attempt) : attempt()
    }
  }
  return attempt()
}

/**
 * {} when the file is missing or damaged (the guard then sees a first run). A read error is tried
 * again, then thrown: a file that is there is never taken for a first run.
 */
function readState(file, { clock, readFileSync = fs.readFileSync } = {}) {
  let text
  try {
    text = retry(() => readFileSync(file, 'utf8'), { clock, final: (error) => error.code === 'ENOENT' })
  } catch (error) {
    if (error.code === 'ENOENT') return {}
    throw error
  }
  try {
    const parsed = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** Write to a temp file, then rename, so a crash never leaves half a file. */
function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(state)}\n`)
  fs.renameSync(temp, file)
}

module.exports = { blockingClock, readState, retry, writeState }
