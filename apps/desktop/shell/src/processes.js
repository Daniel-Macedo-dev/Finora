'use strict'

// Windows process helpers. Synchronous on purpose: they also run from
// process.on('exit'), where nothing asynchronous finishes.

const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')

const { blockingClock, retry } = require('./state')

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

/** The program of a pid; null when there is no such process; undefined when it cannot be read. */
function imageNameOf(pid) {
  const result = spawnSync(
    path.join(system32, 'tasklist.exe'),
    ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
    { windowsHide: true, encoding: 'utf8', timeout: 10_000 },
  )
  if (result.status !== 0 || !result.stdout) return undefined
  const match = /^"([^"]+)"/m.exec(result.stdout)
  return match ? match[1].toLowerCase() : null // no CSV line: the text that says so is localised
}

// One line per postgres.exe, pid|parent pid|creation time in Unix seconds (may be empty)|executable,
// then END. No double quotes: they would have to survive two levels of command line parsing.
const LIST_POSTGRES = [
  "$ErrorActionPreference = 'Stop'",
  'try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}',
  "foreach ($p in Get-CimInstance Win32_Process -Filter 'Name=''postgres.exe''') " +
    '{ $c = if ($p.CreationDate) { [DateTimeOffset]::new($p.CreationDate).ToUnixTimeSeconds() }; ' +
    "'{0}|{1}|{2}|{3}' -f $p.ProcessId, $p.ParentProcessId, $c, $p.ExecutablePath }",
  "'END'",
].join('; ')

/** A time in whole Unix seconds, or null when the text is not one. */
const unixSeconds = (text) => (/^\d+$/.test(text) ? Number(text) : null)

/** Every postgres.exe as { pid, parentPid, created, exe }, or null when the list cannot be read. */
function listPostgres() {
  const result = spawnSync(
    path.join(system32, 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    ['-NoProfile', '-NonInteractive', '-Command', LIST_POSTGRES],
    { windowsHide: true, encoding: 'utf8', timeout: 10_000 },
  )
  if (result.status !== 0) return null
  const lines = result.stdout.split(/\r?\n/).filter(Boolean)
  if (lines.pop() !== 'END') return null
  return lines.map((line) => {
    const [pid, parentPid, created, exe] = line.split('|')
    return { pid: Number(pid), parentPid: Number(parentPid), created: unixSeconds(created), exe }
  })
}

/** PostgreSQL's own fast stop, waiting for it. False when pg_ctl is missing, fails or is too slow. */
function pgCtlStop(pgCtl, pgdata) {
  const result = spawnSync(pgCtl, ['stop', '-D', pgdata, '-m', 'fast', '-w', '-t', '10'], {
    windowsHide: true,
    stdio: 'ignore',
    timeout: 12_000,
  })
  return result.status === 0
}

const sleepSync = (ms) => blockingClock.sleep(ms)

/**
 * Whether a live Finora API holds this data folder: its embedded PostgreSQL library keeps an OS
 * byte-range lock on <pgdata>/epg-lock until the process ends, and leaves the file behind.
 * 'free' (no file, or its first byte can be read), 'held' (the read is refused as busy) or
 * 'unknown' (any other error). Read only: the file is never written, truncated or deleted.
 */
function dataLockState(pgdata) {
  let file
  try {
    file = fs.openSync(path.join(pgdata, 'epg-lock'), 'r')
    fs.readSync(file, Buffer.alloc(1), 0, 1, 0)
    return 'free'
  } catch (error) {
    if (file === undefined && error.code === 'ENOENT') return 'free'
    return error.code === 'EBUSY' ? 'held' : 'unknown'
  } finally {
    if (file !== undefined) fs.closeSync(file)
  }
}

/** Waits (up to ~2 s) for the data lock: its release can lag behind the kill of its holder. */
function waitForDataLock(pgdata) {
  for (let attempt = 0; attempt < 20 && dataLockState(pgdata) !== 'free'; attempt += 1) sleepSync(100)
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
 * { pid, startedAt } from lines 1 and 3 of <pgdata>/postmaster.pid, the second being the
 * postmaster's start in Unix seconds. Each is null when the file or the line has none. A file that
 * is there but cannot be read is tried again, then gives { error } with both null.
 */
function readPostmaster(pgdata, { readFileSync, clock }) {
  const none = { pid: null, startedAt: null }
  let text
  try {
    const read = () => readFileSync(path.join(pgdata, 'postmaster.pid'), 'utf8')
    text = retry(read, { clock, final: (error) => error.code === 'ENOENT' })
  } catch (error) {
    return error.code === 'ENOENT' ? none : { ...none, error }
  }
  const lines = text.split(/\r?\n/)
  const pid = Number.parseInt(lines[0], 10)
  return { pid: Number.isInteger(pid) && pid > 0 ? pid : null, startedAt: unixSeconds(lines[2]) }
}

/**
 * imageNameOf, and when that cannot say, what the list of PostgreSQL processes knows: 'postgres.exe'
 * for a listed pid, null for one that is not listed, undefined when the list cannot be read either.
 */
function programOf(pid, d) {
  const image = d.imageNameOf(pid)
  if (image !== undefined) return image
  const listed = d.listPostgres()
  if (!listed) return undefined
  return listed.some((p) => p.pid === pid) ? 'postgres.exe' : null
}

/** True for an executable of the PostgreSQL the API unpacks, under an `embedded-pg` folder. */
const isEmbedded = (p) => p.exe.toLowerCase().split('\\').includes('embedded-pg')

/**
 * False for a process that cannot be a child of the postmaster that began at second `since`,
 * although it has its pid as parent: Windows reuses pids. It was created before, or in that same
 * second from somewhere else than an `embedded-pg` folder. An unknown time rules nothing out.
 */
const mayBeChild = (p, since) =>
  since === null || p.created === null || p.created > since || (p.created === since && isEmbedded(p))

/** The listed processes that may be this postmaster's, or null when the list cannot be read. */
function childrenOf(postmaster, since, d, accept) {
  const listed = d.listPostgres()
  return listed?.filter((p) => p.parentPid === postmaster && mayBeChild(p, since) && accept(p)) ?? null
}

/**
 * Ends the postgres.exe a stopped postmaster left: one can outlive it and keep the shared memory,
 * so that the next start fails. Windows keeps the parent pid after the parent is gone. One whose
 * creation time, or the postmaster's (`since`), is unknown is never ended. True when none is left;
 * false when one survives a few tries or the list cannot be read.
 */
function endLeftovers(postmaster, since, log, d, accept = () => true) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const left = childrenOf(postmaster, since, d, accept)
    if (left === null) return false
    if (left.length === 0) return true
    for (const { pid, created } of left) {
      if (since === null || created === null) continue // may be another program's
      if (programOf(pid, d) !== 'postgres.exe') continue // gone, reused, or not known
      log(`POSTGRES LEFTOVER pid=${pid} parent=${postmaster} killed=${d.killTreeSync(pid)}`)
    }
    d.sleepSync(100)
  }
  return childrenOf(postmaster, since, d, accept)?.length === 0
}

/** The postmaster is already gone: only what it left of the embedded PostgreSQL is ended. */
function endOrphanedChildren(postmaster, startedAt, log, d) {
  if (!childrenOf(postmaster, startedAt, d, isEmbedded)?.length) return 'none'
  return endLeftovers(postmaster, startedAt, log, d, isEmbedded) ? 'killed' : 'failed'
}

/** Stops a live postmaster with the pg_ctl.exe beside its executable `exe`. True when it is gone. */
function stopByPgCtl(pid, exe, pgdata, log, d) {
  if (!exe || !d.pgCtlStop(path.win32.join(path.win32.dirname(exe), 'pg_ctl.exe'), pgdata)) return false
  if (!waitUntilGone(pid, d)) return false
  log(`POSTGRES STOPPED pid=${pid} by=pg_ctl`)
  return true
}

/**
 * Stops the postgres named by <pgdata>/postmaster.pid and every postgres.exe it started. The
 * embedded PostgreSQL is started by pg_ctl, so it is not a child of the API process and a tree kill
 * of the API misses it. PostgreSQL deletes postmaster.pid on a clean stop, so a file that is there
 * with no API means a hard stop.
 *
 * A live postmaster (only while it is still a postgres.exe: Windows reuses pids) is stopped by its
 * own `pg_ctl stop`, or by a tree kill when that does not work. When it is already dead, only its
 * leftovers running from an `embedded-pg` folder are ended. A leftover must have been created
 * since the postmaster was (live) or started (dead, as postmaster.pid says).
 *
 * Returns { pid, state }: 'in-use' (the data lock is not free, so it may belong to a live Finora:
 * nothing is touched), 'none' (nothing of ours found running), 'killed' (it was running and all of
 * it is gone) or 'failed' (something is still running, or that cannot be checked: postmaster.pid or
 * the program of its live pid cannot be read). Every stop goes through here. `deps` is injectable
 * for tests.
 */
function stopPostgresFromPidFile(pgdata, log, deps = {}) {
  const calls = { imageNameOf, killTreeSync, listPostgres, pgCtlStop, pidAlive, sleepSync }
  const d = { ...calls, readFileSync: fs.readFileSync, clock: blockingClock, ...deps }
  const { pid, startedAt, error } = readPostmaster(pgdata, d)
  const lock = dataLockState(pgdata)
  if (lock !== 'free') {
    log(`POSTGRES LEFT RUNNING pid=${pid ?? 'none'}: data lock ${lock}, another Finora may be using the data`)
    return { pid, state: 'in-use' }
  }
  if (error) {
    log(`POSTGRES NOT CHECKED postmaster.pid cannot be read: ${error.message}`)
    return { pid, state: 'failed' }
  }
  if (pid === null) return { pid, state: 'none' }
  if (!d.pidAlive(pid)) return { pid, state: endOrphanedChildren(pid, startedAt, log, d) }
  const program = programOf(pid, d)
  if (program === undefined) {
    log(`POSTGRES NOT CHECKED pid=${pid}: its program cannot be read`)
    return { pid, state: 'failed' }
  }
  if (program !== 'postgres.exe') return { pid, state: 'none' } // gone, or the pid was reused
  const postmaster = d.listPostgres()?.find((p) => p.pid === pid) // read while it still runs
  if (!stopByPgCtl(pid, postmaster?.exe, pgdata, log, d)) {
    if (d.pidAlive(pid)) log(`POSTGRES KILLED pid=${pid} ok=${d.killTreeSync(pid)}`)
    if (!waitUntilGone(pid, d)) return { pid, state: 'failed' }
  }
  return { pid, state: endLeftovers(pid, postmaster?.created ?? null, log, d) ? 'killed' : 'failed' }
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
 * For the cold backup: a data lock that is not free, or a live postgres that cannot be stopped,
 * means the data directory is in use, so this throws instead of letting a copy of a running
 * database pass as a backup. The lock case has `code` 'DATA_IN_USE'.
 * Returns true when a postgres was stopped, false when there was none.
 */
function requirePostgresStopped(pgdata, log, deps) {
  const { pid, state } = stopPostgresFromPidFile(pgdata, log, deps)
  if (state === 'in-use') {
    throw Object.assign(new Error('the data lock is not free: another Finora may be using the data'), {
      code: 'DATA_IN_USE',
    })
  }
  if (state === 'failed') {
    throw new Error(`PostgreSQL (pid ${pid ?? 'unknown'}) is still running and could not be stopped`)
  }
  return state === 'killed'
}

module.exports = {
  dataLockState,
  imageNameOf,
  killTreeSync,
  pidAlive,
  killPostgresFromPidFile,
  requirePostgresStopped,
  stopPostgresFromPidFile,
  waitForDataLock,
}
