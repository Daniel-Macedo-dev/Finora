'use strict'

// Puts restored data in the place of the data folder. After any interruption the next start ends
// with all of the data of before or all of the restored data, as the restore record says: "confirmed"
// on disk is the only thing that decides for the restored data. Nothing is shown here: each function
// returns which text applies and its values. When apiMayStart is true, runRestore leaves the API
// running; recover never starts it.

const fs = require('node:fs')
const path = require('node:path')

const { requirePostgresStopped } = require('./processes')
const { readRecord, removeRecord, writeRecord } = require('./restoreRecord')

const defaultRequireStopped = requirePostgresStopped

const DISK_WAIT_MS = 10_000
const DISK_RETRY_MS = 250
const PARTIAL_COPY = '.finora.partial'

const defaultClock = {
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
}

/** Settles as `action()` does, or rejects when it has not ended after `ms`. */
function within(ms, what, action) {
  let timer
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} did not end in ${ms} ms`)), ms)
  })
  return Promise.race([Promise.resolve().then(action), late]).finally(() => clearTimeout(timer))
}

/** YYYY-MM-DD-HHmmss in local time. */
function stamp(ms) {
  const date = new Date(ms)
  const two = (value) => String(value).padStart(2, '0')
  const day = `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`
  return `${day}-${two(date.getHours())}${two(date.getMinutes())}${two(date.getSeconds())}`
}

const answer = (text, values, apiMayStart, menu = false) => ({ text, ...values, apiMayStart, menu })
const dataInUse = () => answer('dataInUse', {}, false)
const notStarted = () => answer('T11', { interrupted: false }, true)
const undone = (record, interrupted) => answer(record.hadData ? 'T11' : 'T11b', { interrupted }, true)

/** The data of before cannot be opened, or what is on disk cannot be resolved. */
function stuck(record, menu = false) {
  const safetyCopy = record?.safetyCopy ?? null
  return answer(safetyCopy ? 'T14' : 'T14b', { safetyCopy }, false, menu)
}

/**
 * paths: pgdata, beforeRestore, restoreWork, unpacked (the data folder of the copy, inside
 * restoreWork), safetyDir, recordFile, stateFile.
 *
 * makeSafetyCopy(destination) makes and checks the copy of pgdata; startApi({ restored }) resolves
 * when the API is healthy; stopApi(), eraseOfflineData(); readState() and writeState(state) are the
 * content of shell-state.json. `disk` holds the fs functions that are used.
 */
function createRestoreSwap({
  paths,
  runningVersion,
  makeSafetyCopy,
  startApi,
  stopApi,
  eraseOfflineData,
  readState,
  writeState,
  log,
  clock = defaultClock,
  requireStopped = defaultRequireStopped,
  disk = fs,
  startTimeoutMs = 10 * 60_000,
  eraseTimeoutMs = 60_000,
}) {
  /** False only when it is really not there: any other error must not look like a missing folder. */
  function exists(target) {
    try {
      disk.lstatSync(target)
      return true
    } catch (error) {
      if (error.code === 'ENOENT') return false
      throw error
    }
  }

  /** PostgreSQL stopped and the data lock free for this folder, or nothing may be done to it. */
  function hold(folder) {
    try {
      requireStopped(folder, log)
    } catch (error) {
      log(`RESTORE DATA IN USE ${folder}: ${error.message}`)
      throw Object.assign(error, { inUse: true })
    }
  }

  async function retry(action) {
    const deadline = clock.now() + DISK_WAIT_MS
    for (;;) {
      try {
        return action()
      } catch (error) {
        if (error.inUse || clock.now() >= deadline) throw error
        await clock.sleep(DISK_RETRY_MS)
      }
    }
  }

  const rename = (from, to) =>
    retry(() => {
      hold(from)
      disk.renameSync(from, to)
    })

  const removeFolder = (folder) =>
    retry(() => {
      hold(folder)
      disk.rmSync(folder, { recursive: true, force: true })
    })

  const read = () => readRecord(paths.recordFile, disk)
  const dropRecord = () => retry(() => removeRecord(paths.recordFile, disk))

  async function save(record) {
    await retry(() => writeRecord(paths.recordFile, record, disk))
    return record
  }

  async function writeVersion(state) {
    await retry(() => {
      writeState(state)
      const handle = disk.openSync(paths.stateFile, 'r+')
      try {
        disk.fsyncSync(handle)
      } finally {
        disk.closeSync(handle)
      }
    })
  }

  /** A name in the safety folder that nothing has yet. */
  function freeName(prefix, suffix) {
    const base = path.join(paths.safetyDir, `${prefix}${stamp(clock.now())}`)
    let name = `${base}${suffix}`
    for (let number = 2; exists(name); number += 1) name = `${base}-${number}${suffix}`
    return name
  }

  async function quietly(what, action) {
    try {
      await action()
    } catch (error) {
      log(`RESTORE ${what} FAILED ${error.message}`)
    }
  }

  /** The unpacked copy and half made safety copies. What stays is tried again at the next start. */
  async function sweep() {
    await quietly('CLEANUP', () => retry(() => disk.rmSync(paths.restoreWork, { recursive: true, force: true })))
    await quietly('CLEANUP', async () => {
      if (!exists(paths.safetyDir)) return
      for (const name of disk.readdirSync(paths.safetyDir).filter((entry) => entry.endsWith(PARTIAL_COPY))) {
        await retry(() => disk.rmSync(path.join(paths.safetyDir, name), { force: true }))
      }
    })
  }

  const stop = () => quietly('API STOP', stopApi)

  /** Moves the folder of before into the safety folder, where it is never deleted. */
  async function moveToSafety(destination) {
    disk.mkdirSync(paths.safetyDir, { recursive: true })
    await rename(paths.beforeRestore, destination)
    log(`RESTORE FOLDER KEPT ${destination}`)
  }

  /** A folder to keep: its new place is in the record before it moves, so that it is not lost. */
  async function keepFolder(record) {
    hold(paths.beforeRestore) // before anything is written
    const free = record.keptDir !== undefined && !exists(record.keptDir)
    const keptDir = free ? record.keptDir : freeName('pgdata-', '')
    const next = await save({ ...record, keptDir })
    await moveToSafety(keptDir)
    return next
  }

  /** For a record that is "erased": the only state in which the folder of before may go. */
  async function dispose(record) {
    if (!record.keep) {
      await removeFolder(paths.beforeRestore)
      return record
    }
    return keepFolder(record)
  }

  /** From "confirmed" or "erased" to the result of a restore that worked. */
  async function finish(record) {
    let current = record
    // Without restored data in place, the folder of before may be all there is.
    if (!exists(paths.pgdata)) return stuck(current)

    if (current.state === 'confirmed') {
      const erased = { ...current, state: 'erased' }
      try {
        await within(eraseTimeoutMs, 'erasing the offline data', eraseOfflineData)
        await save(erased)
      } catch (error) {
        log(`RESTORE ERASE FAILED ${error.message}`)
        if (read().record?.state !== 'erased') return answer('T16', {}, false)
      }
      current = erased
    }

    if (exists(paths.beforeRestore)) {
      try {
        current = await dispose(current)
      } catch (error) {
        if (error.inUse) return dataInUse()
        log(`RESTORE FOLDER OF BEFORE LEFT ${error.message}`)
      }
    }
    await sweep()

    const { createdAt } = current
    if (!current.keep) return answer('T12', { createdAt, safetyCopy: current.safetyCopy }, true)
    const keptDir = exists(paths.beforeRestore) ? paths.beforeRestore : current.keptDir
    return answer('T12b', { createdAt, keptDir }, true)
  }

  /** Puts the data of before back in place. Repeating it after an interruption is safe. */
  async function putBack(record, interrupted) {
    const hasBefore = exists(paths.beforeRestore)
    if (hasBefore) hold(paths.beforeRestore) // before anything is removed

    // pgdata is restored data only when the data of before is elsewhere, or there was none.
    if (hasBefore || !record.hadData) {
      if (exists(paths.pgdata)) await removeFolder(paths.pgdata)
    } else if (!exists(paths.pgdata)) {
      throw new Error('the data folder of before is missing')
    }
    if (hasBefore) await rename(paths.beforeRestore, paths.pgdata)

    await writeVersion(record.previousState)
    await save({ ...record, state: 'undone', interrupted })
  }

  /** Starts the data of before and returns `result`, or says that they do not start either. */
  async function openBefore(record, result) {
    try {
      await startApi({ restored: false })
      return result
    } catch (error) {
      log(`RESTORE DATA OF BEFORE DID NOT START ${error.message}`)
      await stop()
      return stuck(record, true)
    }
  }

  /** A step of the restore failed: what the record on disk says decides what can be done. */
  async function giveUp(record) {
    await stop()
    if (read().record?.state !== 'started') return stuck(record)
    try {
      await putBack(record, false)
    } catch (error) {
      log(`RESTORE PUT BACK FAILED ${error.message}`)
      return error.inUse ? dataInUse() : stuck(record)
    }
    await sweep()
    return openBefore(record, undone(record, false))
  }

  /** The safety copy failed: nothing is restored. */
  async function withoutSafetyCopy(record, error) {
    log(`RESTORE SAFETY COPY FAILED ${error.message}`)
    await quietly('RECORD REMOVAL', dropRecord)
    await sweep()
    const reason =
      error.code === 'ENOSPC' ? { reason: 'noSpace', drive: path.parse(paths.safetyDir).root } : { reason: 'log' }
    return openBefore(record, answer('T10', reason, true))
  }

  /**
   * After "Restaurar" and before beginRestore. The app may be running: only the folder an earlier
   * restore left is touched. Returns null, or the reason why the restore does not happen.
   */
  async function clearLeftover() {
    try {
      if (!exists(paths.beforeRestore)) return null
      const found = read()
      // With no data folder, this may be the only data there is.
      if (exists(paths.pgdata)) {
        if (found.status === 'missing') {
          hold(paths.beforeRestore)
          await moveToSafety(freeName('pgdata-', ''))
          return null
        }
        if (found.record?.state === 'erased') {
          await dispose(found.record)
          return null
        }
      }
      log(`RESTORE REFUSED a folder of before with record ${found.record?.state ?? found.status}`)
    } catch (error) {
      if (error.inUse) return dataInUse()
      log(`RESTORE REFUSED ${error.message}`)
    }
    await sweep()
    return notStarted()
  }

  /** Writes the "started" record. Returns null, or the reason why the restore does not happen. */
  async function beginRestore({ createdAt }) {
    try {
      const found = read()
      const unfinished = found.status === 'unreadable' || ['started', 'confirmed'].includes(found.record?.state)
      if (!unfinished && !exists(paths.beforeRestore)) {
        await save({
          state: 'started',
          hadData: exists(paths.pgdata),
          keep: false,
          previousState: readState(),
          createdAt,
          safetyCopy: null,
        })
        return null
      }
      log('RESTORE REFUSED an earlier restore is not over')
    } catch (error) {
      log(`RESTORE REFUSED ${error.message}`)
    }
    await sweep()
    return notStarted()
  }

  /** From "the app stopped" to the result. */
  async function runRestore({ fromErrorWindow = false } = {}) {
    let record = read().record
    if (record?.state !== 'started') return stuck(record)
    let renamed = false
    try {
      // A folder of before here is an interrupted run: only the recovery may act on it.
      if (exists(paths.beforeRestore)) return stuck(record)
      if (record.hadData) {
        hold(paths.pgdata)
        const safetyCopy = freeName('Finora-antes-de-restaurar-', '.finora')
        let failure = null
        try {
          disk.mkdirSync(paths.safetyDir, { recursive: true })
          await makeSafetyCopy(safetyCopy)
        } catch (error) {
          if (error.code === 'DATA_IN_USE') throw Object.assign(error, { inUse: true })
          failure = error
        }
        if (failure && !fromErrorWindow) return await withoutSafetyCopy(record, failure)
        if (failure) log(`RESTORE SAFETY COPY FAILED, the folder will be kept: ${failure.message}`)
        record = await save(failure ? { ...record, keep: true } : { ...record, safetyCopy })
      }

      await writeVersion({ ...record.previousState, lastRunVersion: runningVersion })
      if (record.hadData) {
        await rename(paths.pgdata, paths.beforeRestore)
        renamed = true
      }
      await rename(paths.unpacked, paths.pgdata)
      renamed = true
      await within(startTimeoutMs, 'the start of the restored data', () => startApi({ restored: true }))

      const confirmed = { ...record, state: 'confirmed' }
      try {
        record = await save(confirmed)
      } catch (error) {
        if (read().record?.state !== 'confirmed') throw error
        record = confirmed
      }
    } catch (error) {
      log(`RESTORE FAILED ${error.message}`)
      if (!error.inUse) return giveUp(record)
      if (!renamed) {
        // The record goes only once the version is back; if not, the next start puts it back.
        await quietly('UNDO', async () => {
          await writeVersion(record.previousState)
          await dropRecord()
        })
      }
      return dataInUse()
    }

    let result
    try {
      result = await finish(record)
    } catch (error) {
      log(`RESTORE NOT FINISHED ${error.message}`)
      result = stuck(record)
    }
    if (!result.apiMayStart) await stop()
    return result
  }

  /** At the start, before anything else touches the data: ends what an interruption left. */
  async function recover() {
    let record
    try {
      const found = read()
      const hasBefore = exists(paths.beforeRestore)
      if (found.status === 'unreadable') {
        if (hasBefore) return stuck()
        await dropRecord()
      }
      if (found.status !== 'ok') {
        // A missing data folder beside a folder of before is not a first use.
        if (hasBefore && !exists(paths.pgdata)) return stuck()
        await sweep()
        return answer(null, {}, true)
      }

      record = found.record
      if (record.state === 'confirmed' || record.state === 'erased') return await finish(record)
      if (record.state === 'started') {
        await putBack(record, true)
        await sweep()
        return undone(record, true)
      }
      if (record.hadData && !exists(paths.pgdata)) return stuck(record)
      await writeVersion(record.previousState)
      await sweep()
      return undone(record, record.interrupted === true)
    } catch (error) {
      log(`RESTORE RECOVERY FAILED ${error.message}`)
      return error.inUse ? dataInUse() : stuck(record)
    }
  }

  /**
   * After the result text was shown: the record goes when the restore is over. While a data folder
   * that should be there is missing it stays, or the next start would take it for a first use.
   */
  async function acknowledge() {
    await quietly('RECORD REMOVAL', async () => {
      const record = read().record
      const undoneForGood = record?.state === 'undone' && (!record.hadData || exists(paths.pgdata))
      const erasedForGood = record?.state === 'erased' && exists(paths.pgdata) && !exists(paths.beforeRestore)
      if (undoneForGood || erasedForGood) await dropRecord()
    })
  }

  return { clearLeftover, beginRestore, runRestore, recover, acknowledge }
}

module.exports = { createRestoreSwap, defaultRequireStopped }
