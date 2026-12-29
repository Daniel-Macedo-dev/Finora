'use strict'

// The copy of all the data that the person makes: the question, the place, and then, with the app
// window closed and the API stopped, the copy itself (backupMake.js). The app opens again on the
// login screen and says how it went. What stops and starts the app is given by main.js.

const fs = require('node:fs')
const path = require('node:path')
const { app, dialog, session } = require('electron')

const { EXTENSION, copyFileName } = require('./backupFormat')
const { makeBackup, requireSpaceForCopy, sizeTextUp, sizeTextDown } = require('./backupMake')
const config = require('./config')
const messages = require('./messages')
const windows = require('./windows')

const texts = messages.backup
const CONTINUE = 1 // the second button of the question
const SESSION_COOKIE = 'FINORA_SESSION'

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
 * The flow that main.js gives as `flows.backup`; its promise settles once the result is closed.
 * `stop` stops the API; `restart` starts it again and `openMain` opens the app window, both false
 * when they could not, with why on screen; `over` tells that the app is ending, after which nothing
 * more is done; `dataInUse` says that another process has the data.
 */
function createBackupFlow({ paths, log, stop, restart, openMain, over, dataInUse }) {
  const box = (options) => dialog.showMessageBox(windows.getMain(), { title: texts.title, ...options })

  /** Whether the chosen file, or its folder, is inside a folder that Finora itself uses. */
  function isOwnPlace(target) {
    const own = [paths.dataDir, config.profileDir(app.getPath('appData'))].map(realPlace)
    const places = [path.dirname(target), ...(fs.existsSync(target) ? [target] : [])].map(realPlace)
    return places.some((place) => own.some((folder) => isWithin(place, folder)))
  }

  /** A new copy's name, in the Documents folder; alone when Windows cannot say where that is. */
  function suggestedPlace() {
    const name = copyFileName(new Date())
    try {
      return path.join(app.getPath('documents'), name)
    } catch (error) {
      log(`DOCUMENTS FOLDER NOT FOUND ${error.message}`)
      return name
    }
  }

  /** The file for the copy; nothing when the person gives up. */
  async function chooseTarget() {
    const suggested = suggestedPlace()
    let defaultPath = suggested
    for (;;) {
      const { canceled, filePath } = await dialog.showSaveDialog(windows.getMain(), {
        title: texts.title,
        defaultPath,
        filters: [{ name: texts.filterName, extensions: [EXTENSION.slice(1)] }],
      })
      if (over() || canceled || !filePath) return
      const named = filePath.toLowerCase().endsWith(EXTENSION)
      const target = named ? filePath : filePath + EXTENSION
      if (isOwnPlace(target)) {
        await box({ type: 'warning', message: texts.ownFolder })
        if (over()) return
        defaultPath = suggested
      } else if (!named && fs.existsSync(target)) {
        defaultPath = target // offered again with the full name, Windows asks about replacing it
      } else {
        return target
      }
    }
  }

  /** Asked with the app still open. False, after saying why, when the copy cannot be started. */
  async function hasSpace(target) {
    try {
      await requireSpaceForCopy({ pgdata: paths.pgdata, target })
      return true
    } catch (error) {
      log(`COPY NOT STARTED ${error.message}`)
      if (over()) return false
      const message =
        error.code === 'NO_SPACE'
          ? messages.restore.noSpace(path.parse(target).root, sizeTextUp(error.needed), sizeTextDown(error.free))
          : texts.failed(error.code, paths.logsDir)
      await box({ type: 'error', message })
      return false
    }
  }

  /** The copy, between closing the app and opening it again. Nothing when it did not open again. */
  async function copyWhileStopped(target) {
    windows.showProgress(messages.progress.backup)
    try {
      windows.closeMain()
      const result = {}
      try {
        await stop()
        result.made = await makeBackup({ pgdata: paths.pgdata, target, appVersion: app.getVersion(), log })
      } catch (error) {
        log(`COPY FAILED ${error.message}`)
        if (error.code === 'DATA_IN_USE') return dataInUse()
        result.failed = error
      }
      if (over() || !(await restart())) return
      // The person signs in again. Only the session goes: nothing else of the window is touched.
      await session.defaultSession.cookies
        .remove(config.ORIGIN, SESSION_COOKIE)
        .catch((error) => log(`SESSION COOKIE NOT REMOVED ${error.message}`))
      if (over() || !(await openMain()) || over()) return
      return result
    } finally {
      windows.closeProgress() // only now: with no window at all the app would quit
    }
  }

  return async function backup() {
    if (over() || !windows.getMain()) return
    const { response } = await box({
      type: 'question',
      message: texts.question,
      buttons: texts.buttons,
      defaultId: CONTINUE,
      cancelId: 0,
      noLink: true,
    })
    if (response !== CONTINUE || over()) return
    const target = await chooseTarget()
    if (!target || !(await hasSpace(target)) || over()) return
    const result = await copyWhileStopped(target)
    if (!result) return
    const { made, failed } = result
    await box(
      failed
        ? { type: 'error', message: texts.failed(failed.code, paths.logsDir) }
        : { type: 'info', message: texts.done(target, sizeTextUp(made.bytes)) },
    )
  }
}

module.exports = { createBackupFlow }
