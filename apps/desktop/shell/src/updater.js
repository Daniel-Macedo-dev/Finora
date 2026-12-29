'use strict'

const { app, dialog } = require('electron')

const config = require('./config')
const messages = require('./messages')
const { PUBLIC_KEYS } = require('./updateSignature')
const {
  configureAutoUpdater,
  createUpdateGate,
  fetchSignature,
  hashFileBase64,
  removeUpdateFiles,
  resolvePublicKeys,
  signatureUrlFor,
} = require('./updateGate')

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
 * Integrity: nothing installs unless the installer carries a valid Ed25519
 * signature (src/updateSignature.js, decided in src/updateGate.js):
 *   update-available  -> fetch <installer>.sig, capture version + signature
 *   (download)        -> verifyUpdateCodeSignature runs the same check on a fresh download
 *   update-downloaded -> recompute sha512 of the file, verify, and only then quitAndInstall
 * Any failure deletes the download, logs `update refused: <reason>` and installs nothing.
 * The key list is the production key only; FINORA_DEV_UPDATE_PUBLIC_KEYS adds test keys
 * and is honoured only while the loopback dev feed is active.
 *
 * `beforeInstall` must stop the API; it runs just before quitAndInstall.
 *
 * `operation` (src/operation.js), when given, is shared with the backup copy and the restore: an
 * update holds it from the "yes" until the installer starts or the update fails.
 */
function createUpdater({ log, getWindow, beforeInstall, operation }) {
  let autoUpdater = null
  let gate = null
  let busy = false
  let manual = false
  let offeredVersion = null
  // The app window may open more than once in a run; the updater is prepared once.
  let initialised = false
  let autoCheckScheduled = false
  let release = null // releases the operation lock, while an update holds it

  const feed = devFeed()
  const autoAccept = feed !== null && process.env.FINORA_DEV_UPDATE_AUTOACCEPT === '1'

  function devFeed() {
    const raw = process.env[config.DEV_UPDATE_FEED_ENV]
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

  /** Frees the lock only if the update holds it: never that of a copy or a restore. */
  function letGo() {
    release?.()
    release = null
  }

  /** Where the .sig lives: beside the installer the provider resolved from latest.yml. */
  function signatureUrlOf(info) {
    const { provider } = autoUpdater.updateInfoAndProvider
    const installer = provider.resolveFiles(info).find((file) => /\.exe$/i.test(file.url.pathname))
    if (!installer) throw new Error('the update has no .exe installer')
    return signatureUrlFor(installer.url).href
  }

  async function install() {
    log(`UPDATE installing ${offeredVersion}`)
    await beforeInstall()
    autoUpdater.quitAndInstall(true, true) // silent, run the app again after it finishes
  }

  async function removeUpdate(file) {
    await removeUpdateFiles(file)
    const helper = autoUpdater && autoUpdater.downloadedUpdateHelper
    if (helper && typeof helper.clear === 'function') await helper.clear().catch(() => {})
  }

  async function tellRefused() {
    if (manual) await message({ type: 'error', message: messages.update.refused })
  }

  /** Runs once: the main window, which calls it, may open again in the same run. */
  function init() {
    if (initialised) return
    initialised = true
    if (!app.isPackaged) {
      log('UPDATER disabled (not an installed app)')
      return
    }
    ;({ autoUpdater } = require('electron-updater'))
    configureAutoUpdater(autoUpdater, {
      info: (line) => log(`UPDATER ${line}`),
      warn: (line) => log(`UPDATER WARN ${line}`),
      error: (line) => log(`UPDATER ERROR ${line}`),
      debug: () => {},
    })
    if (feed) {
      autoUpdater.setFeedURL({ provider: 'generic', url: feed })
      log(`UPDATE dev feed ${feed} autoAccept=${autoAccept}`)
    }

    const publicKeys = resolvePublicKeys({ env: process.env, devFeedActive: feed !== null })
    log(`UPDATE keys in use: ${publicKeys.length} (production ${PUBLIC_KEYS.length}, dev ${publicKeys.length - PUBLIC_KEYS.length})`)
    gate = createUpdateGate({
      publicKeys,
      currentVersion: app.getVersion(),
      fetchSignature: (url) => fetchSignature(url, { allowLoopbackHttp: feed !== null }),
      hashFile: hashFileBase64,
      removeUpdate,
      install,
      log,
    })
    // Second gate, on a fresh download (electron-updater skips it for a cached file, which the
    // update-downloaded check below covers). It only runs when app-update.yml names a publisher;
    // see "Update integrity" in apps/desktop/README.md.
    autoUpdater.verifyUpdateCodeSignature = (_publisherNames, installerPath) => gate.checkInstaller(installerPath)

    autoUpdater.on('update-available', (info) => {
      onAvailable(info).catch((error) => {
        busy = false
        letGo()
        log(`UPDATE available handler failed ${error && error.message}`)
      })
    })
    autoUpdater.on('update-not-available', (info) => log(`UPDATE none (latest ${info.version})`))
    autoUpdater.on('download-progress', onProgress())
    autoUpdater.on('update-downloaded', (info) => {
      log(`UPDATE downloaded ${info.version}`)
      gate
        .onDownloaded(info)
        .then(async (installed) => {
          if (installed) return
          busy = false
          letGo()
          await tellRefused()
        })
        .catch((error) => {
          busy = false
          letGo()
          log(`UPDATE install failed ${error.message}`)
        })
    })
    autoUpdater.on('error', (error) => {
      busy = false
      letGo()
      log(`UPDATE error ${error && error.message}`)
      gate.reset()
    })
  }

  async function onAvailable(info) {
    log(`UPDATE available ${info.version}`)
    offeredVersion = info.version
    let signatureUrl
    try {
      signatureUrl = signatureUrlOf(info)
    } catch (error) {
      log(`update refused: cannot locate the signature (${error.message})`)
      busy = false
      await tellRefused()
      return
    }
    // The signature is fetched first: no signature, no download.
    if (!(await gate.prepare({ version: info.version, sigUrl: signatureUrl }))) {
      busy = false
      await tellRefused()
      return
    }

    // A copy or a restore started meanwhile: an automatic check asks nothing.
    if (!manual && operation?.isBusy()) {
      gate.reset()
      busy = false
      return
    }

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
      gate.reset()
      busy = false
      return
    }
    if (operation) {
      release = operation.begin()
      if (!release) {
        gate.reset()
        busy = false
        await inform(messages.operationBusy)
        return
      }
    }
    autoUpdater
      .downloadUpdate()
      .catch(async (error) => {
        busy = false
        letGo()
        log(`UPDATE download failed ${error.message}`)
        // The second gate (verifyUpdateCodeSignature) refused a fresh download: electron-updater
        // only reports a generic error, so ask the gate whether the refusal was ours.
        const refusedByGate = gate.consumeInstallerRefusal() !== null
        gate.reset()
        if (refusedByGate) await tellRefused().catch((dialogError) => log(`UPDATE dialog failed ${dialogError.message}`))
      })
      .catch((error) => log(`UPDATE download failure not handled ${error.message}`))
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

  /** `isManual`: the user asked from the menu, so every outcome gets a message. */
  async function check(isManual) {
    if (operation?.isBusy()) {
      if (isManual) await inform(messages.operationBusy)
      return
    }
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
    if (!autoUpdater || !feed || autoCheckScheduled) return
    autoCheckScheduled = true
    setTimeout(() => check(false), AUTO_CHECK_DELAY_MS)
  }

  return { init, check, scheduleAutoCheck }
}

module.exports = { createUpdater }
