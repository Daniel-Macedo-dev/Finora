'use strict'

// Puts restored data in the place of the data folder. After any interruption the next start ends
// with all of the data of before or all of the restored data, as the restore record says: "confirmed"
// on disk is the only thing that decides for the restored data. Nothing is shown here: each function
// returns which text applies and its values. When apiMayStart is true, runRestore leaves the API
// running; recover never starts it.
//
// After a write that failed, the answer comes from what is on the disk, read again. What cannot be
// read is never taken for missing or empty.

const fs = require('node:fs')
const path = require('node:path')

const { requirePostgresStopped } = require('./processes')
const { flushFile, readRecord, removeRecord, writeRecord } = require('./restoreRecord')
const { retry: retryFor } = require('./state')

const defaultRequireStopped = requirePostgresStopped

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

/** The content of shell-state.json; a damaged one is {}, as for the rest of the app. */
function parseState(text) {
  try {
    const state = JSON.parse(text)
    return state !== null && typeof state === 'object' && !Array.isArray(state) ? state : {}
  } catch {
    return {}
  }
}

const answer = (text, values, apiMayStart, menu = false) => ({ text, ...values, apiMayStart, menu })
const dataInUse = () => answer('dataInUse', {}, false)
const unerased = () => answer('T16', {}, false)
const undone = (record, interrupted) => answer(record.hadData ? 'T11' : 'T11b', { interrupted }, true)

/**
 * paths: pgdata, beforeRestore, restoreWork, unpacked (the data folder of the copy, inside
 * restoreWork), safetyDir, recordFile, stateFile.
 *
 * makeSafetyCopy(destination) makes and checks the copy of pgdata; startApi({ restored }) resolves
 * when the API is healthy; stopApi(), eraseOfflineData(); writeState(state) replaces the content of
 * shell-state.json. `disk` holds the fs functions that are used.
 *
 * What the caller must hold to:
 * - calls never overlap;
 * - stopApi also cancels a start that has not spawned yet;
 * - after T16 the process ends, so that an erasing that ends late cannot touch new data;
 * - acknowledge is called on the same object that returned the result, after it was shown.
 */
function createRestoreSwap({
  paths,
  runningVersion,
  makeSafetyCopy,
  startApi,
  stopApi,
  eraseOfflineData,
  writeState,
  log,
  clock = defaultClock,
  requireStopped = defaultRequireStopped,
  disk = fs,
  startTimeoutMs = 10 * 60_000,
  eraseTimeoutMs = 60_000,
}) {
  /** Whether the last result returned was T12 or T12b: only those can be acknowledged as seen. */
  let restoredResult = false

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

  /** True only when the safety copy of the record is seen to be there. */
  async function hasCopy(record) {
    if (typeof record?.safetyCopy !== 'string') return false
    try {
      const look = () => disk.statSync(record.safetyCopy).isFile()
      return await retry(look, (error) => error.code === 'ENOENT')
    } catch (error) {
      log(`RESTORE SAFETY COPY NOT FOUND ${error.message}`)
      return false
    }
  }

  /** The data of before cannot be opened, or what is on disk cannot be resolved. */
  async function stuck(record, menu = false) {
    const safetyCopy = (await hasCopy(record)) ? record.safetyCopy : null
    return answer(safetyCopy ? 'T14' : 'T14b', { safetyCopy }, false, menu)
  }

  /** What the PostgreSQL check said last, so that trying again does not repeat it. */
  let checkLine = null
  const logCheck = (line) => {
    if (line !== checkLine) log(line)
    checkLine = line
  }

  /**
   * PostgreSQL stopped and the data lock free for this folder, or nothing may be done to it. Only
   * called through retry.
   */
  function hold(folder) {
    try {
      requireStopped(folder, logCheck)
    } catch (error) {
      throw Object.assign(error, { inUse: true, folder })
    }
  }

  /** A data lock that is not free is waited for; any other refusal of hold is not. */
  async function retry(action, final = () => false) {
    checkLine = null
    try {
      return await retryFor(action, {
        clock,
        final: (error) => final(error) || (error.inUse && error.code !== 'DATA_IN_USE'),
      })
    } catch (error) {
      if (error.inUse) log(`RESTORE DATA IN USE ${error.folder}: ${error.message}`)
      throw error
    }
  }

  const waitForHold = (folder) => retry(() => hold(folder))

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

  /** The content of a file, or undefined when there is none. A read that fails is tried again. */
  const readText = (file) =>
    retry(() => {
      try {
        return disk.readFileSync(file, 'utf8')
      } catch (error) {
        if (error.code === 'ENOENT') return undefined
        throw error
      }
    })

  /** As readRecord, but "unreadable" for a read error only after it lasted the whole wait. */
  async function read() {
    let text
    try {
      text = await readText(paths.recordFile)
    } catch (error) {
      log(`RESTORE RECORD NOT READ ${error.message}`)
      return { status: 'unreadable' }
    }
    if (text === undefined) return { status: 'missing' }
    return readRecord(paths.recordFile, { readFileSync: () => text })
  }

  /**
   * The record is flushed when it is written, but that may have failed, or the process may have died
   * before: nothing is done on the strength of a record that is not known to be on the disk.
   */
  const flushRecord = () => retry(() => flushFile(paths.recordFile, disk))
  const dropRecord = () => retry(() => removeRecord(paths.recordFile, disk))
  /** For a restore that is over: the state that says so reaches the disk before the record goes. */
  async function discardRecord() {
    await flushRecord()
    await dropRecord()
  }

  async function save(record) {
    await retry(() => writeRecord(paths.recordFile, record, disk))
    return record
  }

  async function writeVersion(state) {
    await retry(() => {
      writeState(state)
      flushFile(paths.stateFile, disk)
    })
  }

  /** Whether the app may open what is on disk now, going by the disk alone. */
  async function mayOpen() {
    try {
      const found = await read()
      if (found.status === 'unreadable') return false
      const { record } = found
      const hasData = exists(paths.pgdata)
      const hasBefore = exists(paths.beforeRestore)
      // With no record, a missing data folder is a first use only with no folder of before.
      if (!record) return hasData || !hasBefore
      if (record.state === 'confirmed') return false // the offline data is still to be erased
      // The recovery removes or replaces pgdata unless it is the data of before.
      if (record.state === 'started') return record.hadData && hasData && !hasBefore
      return hasData || (record.state === 'undone' && !record.hadData)
    } catch (error) {
      log(`RESTORE DISK NOT READ ${error.message}`)
      return false
    }
  }

  /** The restore does not happen. */
  const notStarted = async () => answer('T11', { interrupted: false }, await mayOpen())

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
    const free = record.keptDir !== undefined && !exists(record.keptDir)
    const keptDir = free ? record.keptDir : freeName('pgdata-', '')
    const next = await save({ ...record, keptDir })
    await moveToSafety(keptDir)
    return next
  }

  /**
   * For a record that is "erased", the only state in which the folder of before may go. It is
   * removed only when its safety copy is there; else it is kept, from then on.
   */
  async function dispose(record) {
    await waitForHold(paths.beforeRestore) // before anything is written
    await flushRecord()
    if (!record.keep && (await hasCopy(record))) {
      await removeFolder(paths.beforeRestore)
      return record
    }
    return keepFolder({ ...record, keep: true })
  }

  /** The result of a restore that worked, as long as it was not seen. */
  async function restored(record) {
    const left = exists(paths.beforeRestore)
    if (record.shown) {
      if (!left) await quietly('RECORD REMOVAL', discardRecord)
      return answer(null, {}, true)
    }
    restoredResult = true
    const { createdAt } = record
    const safetyCopy = (await hasCopy(record)) ? record.safetyCopy : null
    // A folder that is still there without its copy is the data of before: say where it is.
    if (!record.keep && (!left || safetyCopy)) return answer('T12', { createdAt, safetyCopy }, true)
    return answer('T12b', { createdAt, keptDir: left ? paths.beforeRestore : record.keptDir }, true)
  }

  /** From "confirmed" or "erased" to the result of a restore that worked. */
  async function finish(record) {
    let current = record
    // Without restored data in place, the folder of before may be all there is.
    if (!exists(paths.pgdata)) return stuck(current)

    if (current.state === 'confirmed') {
      const erased = { ...current, state: 'erased' }
      try {
        await flushRecord()
        await within(eraseTimeoutMs, 'erasing the offline data', eraseOfflineData)
        await save(erased)
      } catch (error) {
        log(`RESTORE ERASE FAILED ${error.message}`)
        if ((await read()).record?.state !== 'erased') return unerased()
      }
      current = erased
    }

    if (exists(paths.beforeRestore)) {
      try {
        current = await dispose(current)
      } catch (error) {
        if (error.inUse) return dataInUse()
        log(`RESTORE FOLDER OF BEFORE LEFT ${error.message}`)
        current = (await read()).record ?? current // a write may have failed with the record in place
      }
    }
    await sweep()
    return restored(current)
  }

  /** Puts the data of before back in place. Repeating it after an interruption is safe. */
  async function putBack(record, interrupted) {
    const hasBefore = exists(paths.beforeRestore)
    if (hasBefore) await waitForHold(paths.beforeRestore) // before anything is removed
    await flushRecord()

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
  async function giveUp(memory) {
    await stop()
    const { record } = await read()
    if (record?.state !== 'started') return stuck(record ?? memory)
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
    restoredResult = false
    try {
      if (!exists(paths.beforeRestore)) return null
      const found = await read()
      // With no data folder, this may be the only data there is.
      if (exists(paths.pgdata)) {
        if (found.status === 'missing') {
          await waitForHold(paths.beforeRestore)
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

  /**
   * The "started" record could not be written, but may be in place. Left there, the next start would
   * undo a restore that did not begin, and with no data folder before it would remove the one made
   * by then: it goes, or the app does not open.
   */
  async function withdraw() {
    const found = await read()
    if (found.status === 'unreadable' || found.record?.state === 'started') {
      try {
        await dropRecord()
      } catch (error) {
        log(`RESTORE RECORD REMOVAL FAILED ${error.message}`)
        return answer('T11', { interrupted: false }, false)
      }
    }
    await sweep()
    return notStarted()
  }

  /** Writes the "started" record. Returns null, or the reason why the restore does not happen. */
  async function beginRestore({ createdAt }) {
    restoredResult = false
    let writing = false
    try {
      const found = await read()
      const unfinished = found.status === 'unreadable' || ['started', 'confirmed'].includes(found.record?.state)
      if (!unfinished && !exists(paths.beforeRestore)) {
        const record = {
          state: 'started',
          hadData: exists(paths.pgdata),
          keep: false,
          previousState: parseState(await readText(paths.stateFile)),
          createdAt,
          safetyCopy: null,
        }
        writing = true
        await save(record)
        return null
      }
      log('RESTORE REFUSED an earlier restore is not over')
    } catch (error) {
      log(`RESTORE REFUSED ${error.message}`)
    }
    if (writing) return withdraw()
    await sweep()
    return notStarted()
  }

  /** From "the app stopped" to the result. */
  async function runRestore({ fromErrorWindow = false } = {}) {
    restoredResult = false
    let { record } = await read()
    if (record?.state !== 'started') return stuck(record)
    let renamed = false
    try {
      // A folder of before here is an interrupted run: only the recovery may act on it.
      if (exists(paths.beforeRestore)) return stuck(record)
      if (record.hadData) {
        await waitForHold(paths.pgdata)
        let safetyCopy
        let failure = null
        try {
          safetyCopy = freeName('Finora-antes-de-restaurar-', '.finora')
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
        if ((await read()).record?.state !== 'confirmed') throw error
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
      result = await stuck(record)
    }
    if (!result.apiMayStart) await stop()
    return result
  }

  /** At the start, before anything else touches the data: ends what an interruption left. */
  async function recover() {
    restoredResult = false
    let record
    try {
      const found = await read()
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
      // "undone": the put-back wrote the version before, and the app may have written it since.
      if (record.hadData && !exists(paths.pgdata)) return stuck(record)
      await flushRecord()
      await sweep()
      return undone(record, record.interrupted === true)
    } catch (error) {
      log(`RESTORE RECOVERY FAILED ${error.message}`)
      return error.inUse ? dataInUse() : stuck(record)
    }
  }

  /**
   * After the result text was shown: the record goes when the restore is over. While a data folder
   * that should be there is missing it stays, or the next start would take it for a first use. While
   * the folder of before cannot be dealt with it stays too, saying that T12 was seen.
   */
  async function acknowledge() {
    await quietly('ACKNOWLEDGE', async () => {
      const { record } = await read()
      if (record?.state === 'undone') {
        if (!record.hadData || exists(paths.pgdata)) await discardRecord()
      } else if (record?.state === 'erased' && exists(paths.pgdata)) {
        if (!exists(paths.beforeRestore)) await discardRecord()
        else if (restoredResult) await save({ ...record, shown: true })
      }
    })
  }

  return { clearLeftover, beginRestore, runRestore, recover, acknowledge }
}

module.exports = { createRestoreSwap, defaultRequireStopped }
