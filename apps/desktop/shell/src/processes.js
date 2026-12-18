'use strict'

// Windows process helpers. Synchronous on purpose: they also run from
// process.on('exit'), where nothing asynchronous finishes.

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')

/** taskkill /T /F on one pid and its descendants. True when taskkill succeeded. */
function killTreeSync(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  const result = spawnSync(path.join(system32, 'taskkill.exe'), ['/PID', String(pid), '/T', '/F'], {
    windowsHide: true,
    stdio: 'ignore',
  })
  return result.status === 0
}

function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function imageNameOf(pid) {
  const result = spawnSync(
    path.join(system32, 'tasklist.exe'),
    ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
    { windowsHide: true, encoding: 'utf8' },
  )
  const match = /^"([^"]+)"/m.exec(result.stdout || '')
  return match ? match[1].toLowerCase() : null
}

/**
 * The embedded PostgreSQL is started by pg_ctl, so it is not a child of the
 * API process and a tree kill of the API misses it. Its postmaster pid is the
 * first line of <pgdata>/postmaster.pid, and PostgreSQL deletes that file on a
 * clean stop: so this only acts after a hard stop. The pid is killed only
 * when it is still a postgres.exe (Windows reuses pids).
 */
function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

/** Waits (up to ~2 s) for a pid to disappear after a kill. True when it is gone. */
function waitUntilGone(pid, deps) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (!deps.pidAlive(pid)) return true
    deps.sleepSync(100)
  }
  return !deps.pidAlive(pid)
}

/**
 * Stops the postgres named by <pgdata>/postmaster.pid, if there is a live one.
 * Returns { pid, state }: 'none' (no pid file, a dead pid, or a live pid that is not
 * postgres.exe: nothing to do), 'killed' (it was alive and is gone) or 'failed' (it is
 * postgres.exe and it is still running). `deps` is injectable for tests.
 */
function stopPostgresFromPidFile(pgdata, log, deps = {}) {
  const d = { imageNameOf, killTreeSync, pidAlive, sleepSync, ...deps }
  let pid
  try {
    const first = fs.readFileSync(path.join(pgdata, 'postmaster.pid'), 'utf8').split(/\r?\n/)[0]
    pid = Number.parseInt(first, 10)
  } catch {
    return { pid: null, state: 'none' }
  }
  if (!Number.isInteger(pid) || pid <= 0) return { pid: null, state: 'none' }
  if (!d.pidAlive(pid)) return { pid, state: 'none' } // a stale file of a process that is gone
  if (d.imageNameOf(pid) !== 'postgres.exe') return { pid, state: 'none' } // the pid was reused
  const killed = d.killTreeSync(pid)
  log(`POSTGRES KILLED pid=${pid} ok=${killed}`)
  if (waitUntilGone(pid, d)) return { pid, state: 'killed' }
  return { pid, state: 'failed' }
}

/** For exit handlers and test cleanup: best effort, never throws. True when a postgres was killed. */
function killPostgresFromPidFile(pgdata, log, deps) {
  try {
    return stopPostgresFromPidFile(pgdata, log, deps).state === 'killed'
  } catch {
    return false
  }
}

/**
 * For the cold backup: a live postgres that cannot be stopped means the data directory is in use,
 * so this throws instead of letting a copy of a running database pass as a backup.
 * Returns true when a postgres was stopped, false when there was none.
 */
function requirePostgresStopped(pgdata, log, deps) {
  const { pid, state } = stopPostgresFromPidFile(pgdata, log, deps)
  if (state === 'failed') throw new Error(`PostgreSQL (pid ${pid}) is still running and could not be stopped`)
  return state === 'killed'
}

module.exports = { killTreeSync, pidAlive, killPostgresFromPidFile, requirePostgresStopped, stopPostgresFromPidFile }
