'use strict'

// The restore the person asks for: the file, its check and unpacking with the app still open, the
// question, and then the sequence of restoreRun.js, which main.js gives.

const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { app, dialog } = require('electron')

const { EXTENSION } = require('./backupFormat')
const { sizeTextUp, sizeTextDown } = require('./backupMake')
const { openBackup, requireUnpackSpace, unpackBackup } = require('./backupOpen')
const messages = require('./messages')
const windows = require('./windows')

const texts = messages.restore
const RESTORE = 1 // the second button of the question
/** The text of each refusal of backupOpen.js that has no values. */
const REFUSALS = {
  T7a: texts.unreadable,
  T7b: texts.notACopy,
  T7c: texts.damaged,
  T7d: texts.newer,
  T7e: texts.otherPostgres,
}

const two = (value) => String(value).padStart(2, '0')

/** "27/12/2026 às 14h05", in local time. */
function dateText(createdAt) {
  const date = new Date(createdAt)
  const day = `${two(date.getDate())}/${two(date.getMonth() + 1)}/${date.getFullYear()}`
  return `${day} às ${two(date.getHours())}h${two(date.getMinutes())}`
}

/** Where a file or folder really is (through links, junctions, short names and subst). */
function realPlace(place) {
  try {
    return fs.realpathSync.native(place).toLowerCase()
  } catch {
    return path.resolve(place).toLowerCase() // not there: there is nothing to go through
  }
}

/** Whether the place is the folder or is under it. */
function isWithin(place, folder) {
  const way = path.relative(folder, place)
  return way !== '..' && !way.startsWith(`..${path.sep}`) && !path.isAbsolute(way)
}

/**
 * The flow that main.js gives as `flows.restore`; its promise settles once the result is closed, or
 * the person gave up. `restoreRun` gives the restore of restoreRun.js, made when the app starts;
 * `over` tells that the app is ending, after which nothing more is done.
 */
function createRestoreFlow({ paths, log, restoreRun, over }) {
  const box = (options) => dialog.showMessageBox(windows.getMain(), { title: texts.title, ...options })

  /** A failure is only logged: it never takes the place of the reason that is told. */
  const removeUnpacked = () =>
    fsp
      .rm(paths.restoreWork, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      .catch((error) => log(`RESTORE WORK NOT REMOVED ${error.message}`))

  function refusalText({ code, needed, free }) {
    if (Object.hasOwn(REFUSALS, code)) return REFUSALS[code]
    if (code !== 'T13') return texts.notPrepared(paths.logsDir)
    return texts.noSpace(path.parse(paths.dataDir).root, sizeTextUp(needed), sizeTextDown(free))
  }

  /** The file the person picks; nothing when they give up. */
  async function chooseFile(startDir) {
    const { canceled, filePaths } = await dialog.showOpenDialog(windows.getMain(), {
      title: texts.title,
      defaultPath: startDir,
      filters: [{ name: messages.backup.filterName, extensions: [EXTENSION.slice(1)] }],
      properties: ['openFile'],
    })
    return canceled ? undefined : filePaths[0]
  }

  /**
   * Checks and unpacks `file`, with the app still open. Gives { copy }, the only case that leaves
   * something unpacked, or { refusal } with the text to show; nothing when the app is ending.
   */
  async function prepare(file) {
    // restore-work is emptied below: a file that is in it is refused before anything of it goes.
    if (isWithin(realPlace(file), realPlace(paths.restoreWork))) {
      log(`RESTORE NOT PREPARED the chosen file is in ${paths.restoreWork}`)
      return { refusal: texts.unreadable }
    }
    windows.showProgress(messages.progress.check)
    try {
      await removeUnpacked() // unpackBackup takes only an empty folder
      const appVersion = app.getVersion()
      const copy = await openBackup({ file, appVersion })
      if (over()) return
      const { manifest } = copy
      await requireUnpackSpace({ pgdata: paths.pgdata, finoraDir: paths.dataDir, manifest })
      if (over()) return
      await unpackBackup({ file, manifest, appVersion, into: paths.unpacked, log })
      if (over()) return await removeUnpacked()
      return { copy }
    } catch (error) {
      log(`RESTORE NOT PREPARED ${error.message}`)
      await removeUnpacked()
      return over() ? undefined : { refusal: refusalText(error) }
    } finally {
      windows.closeProgress()
    }
  }

  /** The question and, on "Restaurar", the whole sequence, to the closing of its result. */
  async function confirmAndRun({ createdAt, appVersion }, copyPath) {
    const { response } = await box({
      type: 'question',
      message: texts.question(dateText(createdAt), appVersion),
      buttons: texts.buttons,
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    })
    if (response !== RESTORE || over()) return removeUnpacked()
    windows.showProgress(messages.progress.restore)
    try {
      await restoreRun().run({ createdAt, copyPath, fromErrorWindow: false })
    } finally {
      windows.closeProgress() // the menu is not rebuilt while one is open
    }
  }

  return async function restore({ startDir } = {}) {
    while (!over() && windows.getMain()) {
      const file = await chooseFile(startDir)
      if (!file || over()) return
      const prepared = await prepare(file)
      if (!prepared) return
      if (prepared.copy) return confirmAndRun(prepared.copy, file)
      await box({ type: 'error', message: prepared.refusal })
    }
  }
}

module.exports = { createRestoreFlow }
