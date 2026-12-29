'use strict'

// The restore as the app runs it: the sequence of restoreSwap.js with the real functions, the old
// safety copies that go after it, and what the person is told of its result. No Electron import:
// the window's session, the API and the windows are given.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const { listSafetyCopies, makeBackup, safetyCopiesToDelete } = require('./backupMake')
const config = require('./config')
const messages = require('./messages')
const { readRecord } = require('./restoreRecord')
const { createRestoreSwap } = require('./restoreSwap')
const { writeState } = require('./state')

const two = (value) => String(value).padStart(2, '0')

/** "27/12/2026 às 14h05", in local time. */
function dateText(createdAt) {
  const date = new Date(createdAt)
  const day = `${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()}`
  return `${day} às ${two(date.getHours())}h${two(date.getMinutes())}`
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile()
  } catch {
    return false
  }
}

/**
 * `api.start({ restored })` resolves when the API is healthy and rejects with code 'DATA_IN_USE'
 * when the data lock refused it; `api.stop()` resolves once the API is stopped and the data lock
 * free. `session` is the window's Electron session. `ui` has closeMain(), openMain() (true once the
 * app window is shown, false when it could not open), showBox(text) (settles when the box is closed)
 * and showError(text). `overrides` go to createRestoreSwap, for tests.
 */
function createRestoreRun({ paths, appVersion, profileDir, log, api, session, ui, ...overrides }) {
  /** Whether the data lock refused a start of the data of before. */
  let refusedByLock = false

  async function makeSafetyCopy(destination) {
    try {
      await makeBackup({ pgdata: paths.pgdata, target: destination, appVersion, log })
    } catch (error) {
      if (error.code === 'NO_SPACE') error.code = 'ENOSPC' // the code restoreSwap knows
      throw error
    }
  }

  async function startApi(options) {
    try {
      await api.start(options)
    } catch (error) {
      if (!options.restored && error.code === 'DATA_IN_USE') refusedByLock = true
      throw error
    }
  }

  /** Everything the window's profile holds, of every origin. */
  async function eraseOfflineData() {
    const ended = await Promise.allSettled(
      [
        () => session.clearStorageData(),
        () => session.clearCache(),
        () => session.clearAuthCache(),
        () => session.clearCodeCaches({}),
      ].map(async (clear) => clear()),
    )
    const failed = ended.find((result) => result.status === 'rejected')
    if (failed) throw failed.reason
    session.flushStorageData()
    await session.cookies.flushStore()
  }

  const swap = createRestoreSwap({
    paths,
    runningVersion: appVersion,
    makeSafetyCopy,
    startApi,
    stopApi: () => api.stop(),
    eraseOfflineData,
    writeState: (state) => writeState(paths.stateFile, state),
    log,
    ...overrides,
  })

  const cannotOpenText = (safetyCopy) => messages.restore.cannotOpen(safetyCopy, paths.logsDir)

  const texts = {
    T10: (result) => messages.restore.notSaved(result, paths.logsDir),
    T11: (result) => messages.restore.undone(result, paths.logsDir),
    T11b: () => messages.restore.stillNoData(paths.logsDir),
    T12: (result) => messages.restore.done(dateText(result.createdAt), result.safetyCopy),
    T12b: (result) => messages.restore.doneFolderKept(dateText(result.createdAt), result.keptDir),
    T14: (result) => cannotOpenText(result.safetyCopy),
    T14b: () => cannotOpenText(null),
    T16: () => messages.restore.offlineNotErased(profileDir, paths.logsDir),
    dataInUse: () => messages.dataInUse,
  }

  /** Only after a restore that worked. A failure here changes nothing: it is logged. */
  async function deleteOldCopies({ createdAt }, copyPath) {
    try {
      // From the record, not the result: that one leaves out a safety copy it could not see.
      const { record } = readRecord(paths.recordFile)
      if (!record) throw new Error('the restore record cannot be read')
      // By name, which needs no look at the file.
      const safetyName = record.safetyCopy && path.basename(record.safetyCopy).toLowerCase()
      const copies = await listSafetyCopies(paths.safetyDir, appVersion)
      // The restored copy, also after an interruption, when its path is not known.
      const keep = copies.filter((copy) => copy.createdAt === createdAt).map((copy) => copy.path)
      // A path in `keep` that cannot be found would keep every copy.
      if (copyPath && fs.existsSync(copyPath)) keep.push(copyPath)
      for (const file of safetyCopiesToDelete(copies, { now: new Date(), keep })) {
        if (path.basename(file).toLowerCase() === safetyName) continue
        try {
          await fsp.rm(file)
          log(`SAFETY COPY DELETED ${file}`)
        } catch (error) {
          log(`SAFETY COPY NOT DELETED ${file}: ${error.message}`)
        }
      }
    } catch (error) {
      log(`SAFETY COPIES NOT CHECKED ${error.message}`)
    }
  }

  /**
   * Before the app window opens after a restore that stopped the app and did not happen: the person
   * signs in again. Only the session goes. Does nothing for any other result.
   */
  async function endSession({ text }) {
    if (!['T10', 'T11', 'T11b'].includes(text)) return
    await session.cookies
      .remove(config.ORIGIN, 'FINORA_SESSION')
      .catch((error) => log(`SESSION COOKIE NOT REMOVED ${error.message}`))
  }

  /** The result of the sequence, with its `message` when there is something to say. */
  async function conclude(result, copyPath) {
    if (result.text === 'T12' || result.text === 'T12b') await deleteOldCopies(result, copyPath)
    return result.text ? { ...result, message: texts[result.text](result) } : result
  }

  /** At the start, before anything else touches the data. It never starts the API. */
  const recover = async () => conclude(await swap.recover())

  /** Only after a box with the message of the last result was closed. */
  const acknowledge = () => swap.acknowledge()

  /** The text for the data of before that a recovery put back and that then do not start. */
  function cannotOpen() {
    const safetyCopy = readRecord(paths.recordFile).record?.safetyCopy
    return cannotOpenText(isFile(safetyCopy) ? safetyCopy : null)
  }

  /**
   * The restore the person asked for, to the closing of its result. `createdAt` and `copyPath` are
   * of the chosen copy, already unpacked at paths.unpacked.
   *
   * The caller holds the operation lock, has the progress window up (without it, closing the app
   * window quits the app) and has closed the error window.
   */
  async function run({ createdAt, copyPath, fromErrorWindow = false }) {
    refusedByLock = false
    let result = (await swap.clearLeftover()) ?? (await swap.beginRestore({ createdAt }))
    const stopped = result === null
    if (stopped) {
      ui.closeMain()
      await api.stop()
      result = await swap.runRestore({ fromErrorWindow })
    }
    // The data of before did not start because another Finora holds them: that is what to say.
    if (refusedByLock && (result.text === 'T14' || result.text === 'T14b')) {
      result = { text: 'dataInUse', apiMayStart: false, menu: false }
    }
    result = await conclude(result, copyPath)

    // Refused before the stop when asked in the error window: there is no app to go back to.
    if (!result.apiMayStart || (!stopped && fromErrorWindow)) {
      await api.stop()
      ui.showError(result.message) // not acknowledged: the next start deals with it again
    } else {
      if (stopped) await endSession(result)
      if (!stopped || (await ui.openMain())) {
        await ui.showBox(result.message)
        await swap.acknowledge()
      }
    }
    return result
  }

  return { recover, run, acknowledge, cannotOpen, endSession }
}

module.exports = { createRestoreRun }
