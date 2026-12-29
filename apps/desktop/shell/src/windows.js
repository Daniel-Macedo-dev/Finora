'use strict'

const path = require('node:path')
const { app, BrowserWindow, dialog, nativeTheme, shell } = require('electron')

const config = require('./config')
const messages = require('./messages')
const { isAbortedLoad, isLoadFailure, navigationVerdict } = require('./navigation')

const SECURE = { nodeIntegration: false, contextIsolation: true, sandbox: true }

// The web app's tokens (apps/web/src/index.css) in sRGB hex, since backgroundColor takes no oklch.
// test/windowsTheme.test.js holds them to that file.
const PALETTE = {
  light: { page: '#f6f4f0', ink: '#191713', hint: '#65615b', arc: '#8b6000', track: '#dad6d0' },
  dark: { page: '#101214', ink: '#eceef0', hint: '#9aa0a8', arc: '#e6c94d', track: '#2a2d32' },
}

/** What a window shows before its page paints, in the system's theme of this moment. */
function background() {
  return PALETTE[nativeTheme.shouldUseDarkColors ? 'dark' : 'light'].page
}

function variables(colours) {
  return Object.entries(colours)
    .map(([name, value]) => `--${name}:${value}`)
    .join(';')
}

let loading = null
let errorWindow = null
let main = null
let progress = null
let waitBox = null // aborts the "wait" box, while it is up

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

/** Finora's icon: packed beside the app when installed, in build/ in development. */
function iconPath() {
  return app.isPackaged ? path.join(process.resourcesPath, 'icon.ico') : path.join(__dirname, '..', 'build', 'icon.ico')
}

/** A self-contained page (data: URL, no remote content, no script). */
function dataUrl(body) {
  const html =
    '<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'">' +
    '<title>Finora</title><style>' +
    `:root{color-scheme:light dark;${variables(PALETTE.light)}}` +
    `@media (prefers-color-scheme:dark){:root{${variables(PALETTE.dark)}}}` +
    'html,body{height:100%;margin:0}body{display:flex;align-items:center;justify-content:center;background:var(--page);' +
    'color:var(--ink);font:15px/1.5 "Segoe UI",system-ui,sans-serif;text-align:center}' +
    'main{max-width:440px;padding:24px}h1{margin:0 0 12px;font-size:20px;font-weight:600;color:var(--ink)}' +
    'p{margin:0 0 10px;overflow-wrap:anywhere}.hint{color:var(--hint);font-size:13px}' +
    '.spin{width:28px;height:28px;margin:0 auto 14px;border:3px solid var(--track);border-top-color:var(--arc);' +
    'border-radius:50%}@media (prefers-reduced-motion:no-preference){.spin{animation:s 0.9s linear infinite}}' +
    '@keyframes s{to{transform:rotate(360deg)}}' +
    `</style></head><body>${body}</body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

/** The shell's own pages never open windows and never leave their data: URL. */
function lockDown(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  win.webContents.on('will-redirect', (event) => event.preventDefault())
}

function openExternal(url) {
  try {
    const { protocol } = new URL(url)
    if (protocol === 'http:' || protocol === 'https:') shell.openExternal(url)
  } catch {
    // not a URL: ignore
  }
}

function alive(win) {
  return win !== null && !win.isDestroyed()
}

/** The small window of the loading and progress pages. */
function spinnerWindow() {
  const win = new BrowserWindow({
    width: 420,
    height: 220,
    resizable: false,
    maximizable: false,
    title: 'Finora',
    icon: iconPath(),
    backgroundColor: background(),
    webPreferences: SECURE,
  })
  win.removeMenu()
  lockDown(win)
  return win
}

/** A spinner over the text, one paragraph per line. */
function spinnerPage(text) {
  const lines = text.split('\n').map((line) => `<p>${escapeHtml(line)}</p>`)
  return dataUrl(`<main><div class="spin"></div>${lines.join('')}</main>`)
}

function showLoading() {
  loading = spinnerWindow()
  loading.on('closed', () => {
    loading = null
  })
  loading.loadURL(spinnerPage(messages.loading))
}

function closeLoading() {
  if (alive(loading)) loading.close()
}

/** True while a progress window is open: nothing may close then, and the person is told to wait. */
function refuseWhileBusy() {
  if (!alive(progress)) return false
  if (waitBox) focusAny() // asked again with the box up: show where the work is
  else {
    const box = new AbortController()
    waitBox = box
    dialog
      .showMessageBox(progress, { type: 'warning', title: 'Finora', message: messages.waitToClose, signal: box.signal })
      .catch(() => {})
      .finally(() => {
        if (waitBox === box) waitBox = null
      })
  }
  return true
}

/**
 * Opens the progress window, or changes its text (one of messages.progress). Until closeProgress(),
 * it, the app window and the quit are refused.
 */
function showProgress(text) {
  if (alive(errorWindow)) return // nothing that cannot be closed may sit behind the error
  if (!alive(progress)) {
    progress = spinnerWindow()
    progress.on('close', (event) => {
      if (refuseWhileBusy()) event.preventDefault()
    })
    progress.on('closed', () => {
      progress = null
    })
  }
  progress.loadURL(spinnerPage(text)).catch(() => {}) // a next text may abort this load
}

function hasProgress() {
  return alive(progress)
}

function closeProgress() {
  waitBox?.abort()
  waitBox = null
  if (alive(progress)) progress.destroy() // no 'close' event: this one is not refused
}

/**
 * The error window replaces every other window; closing it ends the app. A blank line in the text
 * starts a new paragraph; such a text, which may name whole paths, gets a taller window.
 */
function showError(text) {
  const paragraphs = String(text).split('\n\n')
  const win = new BrowserWindow({
    width: 540,
    height: paragraphs.length > 1 ? 440 : 300,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: 'Finora',
    icon: iconPath(),
    backgroundColor: background(),
    webPreferences: SECURE,
  })
  errorWindow = win
  win.removeMenu()
  lockDown(win)
  win.on('closed', () => {
    errorWindow = null
  })
  const body = paragraphs.map((paragraph) => `<p>${escapeHtml(paragraph)}</p>`).join('')
  win.loadURL(dataUrl(`<main><h1>Finora</h1>${body}<p class="hint">${escapeHtml(messages.closeToExit)}</p></main>`))
  // Created first, so the window count never drops to zero in between.
  closeProgress() // before the app window: while open, it refuses that closing
  for (const other of [loading, main]) if (alive(other)) other.close()
}

/** The app window: the web build served by the API, on the fixed origin. Only it gets a preload. */
function showMain({ onShown, onLoadFailed, preload }) {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1000,
    minHeight: 700,
    title: 'Finora',
    icon: iconPath(),
    autoHideMenuBar: true,
    show: false,
    backgroundColor: background(),
    webPreferences: preload ? { ...SECURE, preload } : SECURE,
  })
  main = win
  const contents = win.webContents
  win.on('page-title-updated', (event) => event.preventDefault()) // the title stays "Finora"
  win.on('close', (event) => {
    if (refuseWhileBusy()) event.preventDefault()
  })
  win.on('closed', () => {
    if (main === win) main = null
  })
  win.once('ready-to-show', () => {
    win.show()
    closeLoading()
    if (onShown) onShown()
  })
  // target=_blank and window.open: same origin stays in this window, the rest goes to the browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (navigationVerdict(url) === 'stay') win.loadURL(url)
    else openExternal(url)
    return { action: 'deny' }
  })
  // A redirect is a navigation too: a 3xx from our own origin must not take the window elsewhere.
  const keepOnOrigin = (event, url) => {
    if (navigationVerdict(url) === 'stay') return
    event.preventDefault()
    openExternal(url)
  }
  contents.on('will-navigate', keepOnOrigin)
  contents.on('will-redirect', keepOnOrigin)

  // A failed load (API gone, port taken by something else) must not leave Chromium's own
  // error page in the window: the shell's pt-BR error window takes over. ERR_ABORTED is not a failure.
  let reported = false
  const reportFailure = (error) => {
    if (reported || !onLoadFailed || win.isDestroyed()) return // closeMain() may cut a load short
    reported = true
    onLoadFailed(error)
  }
  contents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (isLoadFailure({ errorCode, isMainFrame })) reportFailure(new Error(`${errorDescription} (${errorCode})`))
  })
  win.loadURL(config.ORIGIN).catch((error) => {
    if (!isAbortedLoad(error)) reportFailure(error)
  })
}

/**
 * A flow's own closing of the app window: neither refused nor held by the page's beforeunload.
 * Keep a progress window open meanwhile, or the app quits for lack of windows.
 */
function closeMain() {
  if (alive(main)) main.destroy()
}

function focusAny() {
  const win = [progress, main, errorWindow, loading].find(alive)
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

function hideAll() {
  for (const win of BrowserWindow.getAllWindows()) win.hide()
}

function getMain() {
  return alive(main) ? main : null
}

module.exports = {
  showLoading,
  showError,
  showMain,
  closeMain,
  showProgress,
  closeProgress,
  hasProgress,
  refuseWhileBusy,
  focusAny,
  hideAll,
  getMain,
}
