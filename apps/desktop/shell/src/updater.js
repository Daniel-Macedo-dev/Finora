'use strict'

const { app, dialog } = require('electron')

const messages = require('./messages')

const AUTO_CHECK_DELAY_MS = 8000
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])

/**
 * electron-updater wiring. Only active in the installed app.
 *
 * Feed: the app-update.yml electron-builder embedded. For the local update
 * test, FINORA_DEV_UPDATE_FEED (loopback only) replaces it, and then a check
 * also runs once 8 s after the main window opens; FINORA_DEV_UPDATE_AUTOACCEPT=1
 * skips the question (test automation, ignored without the feed variable).
 *
 * `beforeInstall` must stop the API; it runs just before quitAndInstall.
 */
function createUpdater({ log, getWindow, beforeInstall }) {
  let autoUpdater = null
  let busy = false
  let manual = false

  const feed = devFeed()
  const autoAccept = feed !== null && process.env.FINORA_DEV_UPDATE_AUTOACCEPT === '1'

  function devFeed() {
    const raw = process.env.FINORA_DEV_UPDATE_FEED
    if (!raw) return null
    try {
      const url = new URL(raw)
      if (url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)) return raw
    } catch {
      // falls through
    }
    log(`UPDATE dev feed ignored (only http on 127.0.0.1 or localhost): ${raw}`)
    return null
  }

  function message(options) {
    const win = getWindow()
    return win ? dialog.showMessageBox(win, { title: 'Finora', ...options }) : dialog.showMessageBox({ title: 'Finora', ...options })
  }

  const inform = (text) => message({ type: 'info', message: text })

  function init() {
    if (!app.isPackaged) {
      log('UPDATER disabled (not an installed app)')
      return
    }
    ;({ autoUpdater } = require('electron-updater'))
    autoUpdater.autoDownload = false
    autoUpdater.allowDowngrade = false
    autoUpdater.autoInstallOnAppQuit = false
    autoUpdater.logger = {
      info: (line) => log(`UPDATER ${line}`),
      warn: (line) => log(`UPDATER WARN ${line}`),
      error: (line) => log(`UPDATER ERROR ${line}`),
      debug: () => {},
    }
    if (feed) {
      autoUpdater.setFeedURL({ provider: 'generic', url: feed })
      log(`UPDATE dev feed ${feed} autoAccept=${autoAccept}`)
    }

    autoUpdater.on('update-available', onAvailable)
    autoUpdater.on('update-not-available', (info) => log(`UPDATE none (latest ${info.version})`))
    autoUpdater.on('download-progress', onProgress())
    autoUpdater.on('update-downloaded', (info) => {
      log(`UPDATE downloaded ${info.version}`)
      install(info.version).catch((error) => {
        log(`UPDATE install failed ${error.message}`)
        busy = false
      })
    })
    autoUpdater.on('error', (error) => {
      log(`UPDATE error ${error && error.message}`)
      busy = false
    })
  }

  async function onAvailable(info) {
    log(`UPDATE available ${info.version}`)
    let accepted = autoAccept
    if (!accepted) {
      const { response } = await message({
        type: 'question',
        message: messages.update.available(info.version),
        buttons: [messages.update.install, messages.update.later],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      })
      accepted = response === 0
    }
    if (!accepted) {
      busy = false
      return
    }
    autoUpdater.downloadUpdate().catch((error) => {
      log(`UPDATE download failed ${error.message}`)
      busy = false
    })
  }

  function onProgress() {
    let lastStep = -1
    return (progress) => {
      const step = Math.floor(progress.percent / 10) * 10
      if (step === lastStep) return
      lastStep = step
      log(`UPDATE progress ${step}% (${progress.transferred}/${progress.total} bytes)`)
    }
  }

  async function install(version) {
    log(`UPDATE installing ${version}`)
    await beforeInstall()
    autoUpdater.quitAndInstall(true, true) // silent, run the app again after it finishes
  }

  /** `isManual`: the user asked from the menu, so every outcome gets a message. */
  async function check(isManual) {
    if (!autoUpdater) {
      if (isManual) await inform(messages.update.notInstalled)
      return
    }
    if (busy) {
      if (isManual) await inform(messages.update.busy)
      return
    }
    busy = true
    manual = isManual
    try {
      const result = await autoUpdater.checkForUpdates()
      if (!result || !result.isUpdateAvailable) {
        busy = false
        if (manual) await inform(messages.update.upToDate(app.getVersion()))
      }
    } catch (error) {
      busy = false
      log(`UPDATE check failed ${error.message}`)
      if (manual) await message({ type: 'error', message: messages.update.failed })
    }
  }

  /** Test automation only: needs the dev feed variable. */
  function scheduleAutoCheck() {
    if (!autoUpdater || !feed) return
    setTimeout(() => check(false), AUTO_CHECK_DELAY_MS)
  }

  return { init, check, scheduleAutoCheck }
}

module.exports = { createUpdater }
