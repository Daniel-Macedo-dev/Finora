'use strict'

const path = require('node:path')
const { app, BrowserWindow, nativeTheme, shell } = require('electron')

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

function showLoading() {
  loading = new BrowserWindow({
    width: 420,
    height: 220,
    resizable: false,
    maximizable: false,
    title: 'Finora',
    icon: iconPath(),
    backgroundColor: background(),
    webPreferences: SECURE,
  })
  loading.removeMenu()
  lockDown(loading)
  loading.on('closed', () => {
    loading = null
  })
  loading.loadURL(dataUrl(`<main><div class="spin"></div><p>${escapeHtml(messages.loading)}</p></main>`))
}

function closeLoading() {
  if (alive(loading)) loading.close()
}

/** The error window replaces every other window; closing it ends the app. */
function showError(text) {
  const win = new BrowserWindow({
    width: 540,
    height: 300,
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
  win.loadURL(
    dataUrl(
      `<main><h1>Finora</h1><p>${escapeHtml(text)}</p><p class="hint">${escapeHtml(messages.closeToExit)}</p></main>`,
    ),
  )
  // Created first, so the window count never drops to zero in between.
  for (const other of [loading, main]) if (alive(other)) other.close()
}

/** The app window: the web build served by the API, on the fixed origin. Only it gets a preload. */
function showMain({ onShown, onLoadFailed, preload }) {
  main = new BrowserWindow({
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
  const contents = main.webContents
  main.on('page-title-updated', (event) => event.preventDefault()) // the title stays "Finora"
  main.on('closed', () => {
    main = null
  })
  main.once('ready-to-show', () => {
    main.show()
    closeLoading()
    if (onShown) onShown()
  })
  // target=_blank and window.open: same origin stays in this window, the rest goes to the browser.
  contents.setWindowOpenHandler(({ url }) => {
    if (navigationVerdict(url) === 'stay') main.loadURL(url)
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
    if (reported || !onLoadFailed) return
    reported = true
    onLoadFailed(error)
  }
  contents.on('did-fail-load', (_event, errorCode, errorDescription, _url, isMainFrame) => {
    if (isLoadFailure({ errorCode, isMainFrame })) reportFailure(new Error(`${errorDescription} (${errorCode})`))
  })
  main.loadURL(config.ORIGIN).catch((error) => {
    if (!isAbortedLoad(error)) reportFailure(error)
  })
}

function focusAny() {
  const win = [main, errorWindow, loading].find(alive)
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

module.exports = { showLoading, showError, showMain, focusAny, hideAll, getMain }
