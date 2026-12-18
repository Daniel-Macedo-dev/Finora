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
function killPostgresFromPidFile(pgdata, log) {
  let pid
  try {
    const first = fs.readFileSync(path.join(pgdata, 'postmaster.pid'), 'utf8').split(/\r?\n/)[0]
    pid = Number.parseInt(first, 10)
  } catch {
    return false
  }
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (imageNameOf(pid) !== 'postgres.exe') return false
  const killed = killTreeSync(pid)
  log(`POSTGRES KILLED pid=${pid} ok=${killed}`)
  return killed
}

module.exports = { killTreeSync, pidAlive, killPostgresFromPidFile }
