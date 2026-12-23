'use strict'

// Real Electron check of src/webCache.js against two real web builds (not part of `npm test`).
// From the repository root:
//   node apps/desktop/shell/node_modules/electron/cli.js apps/desktop/shell/test/manual/web-cache-check.js
// The old build (v1.1.0, e-mail sign-in) and the new one (user name sign-in) are read from
// WEB_CACHE_CHECK_OLD and WEB_CACHE_CHECK_NEW (default: .oc/builds/old and .oc/builds/new).
// One local server, on one origin, serves one build and then the other. Each start of the app is
// its own Electron process over a temporary profile; nothing of an installed Finora is touched.

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const { app, BrowserWindow, session } = require('electron')

const { ORIGIN_PORT, LISTEN_PORT } = require('../../src/config')
const { withFreshWebCache } = require('../../src/webCache')

const STEP = process.env.WEB_CACHE_CHECK_STEP
const ROOT = path.resolve(__dirname, '..', '..', '..', '..', '..')
const RECORD = 'change waiting to be sent'
const SETTING = 'kept across the update'

/* ---------- one start of the app (child process) ---------- */

const FORM = `(() => {
  const labels = [...document.querySelectorAll('label')].map((label) => label.textContent.trim())
  const email = document.querySelector('form input[type=email]') !== null
  const username = labels.some((text) => text.startsWith('Usuário'))
  if (!email && !username) return null
  return { email, username, script: document.querySelector('script[type=module]').getAttribute('src') }
})()`

const ACTIVATED = `navigator.serviceWorker.ready.then((registration) => registration.active.state === 'activated')`

const CACHED = `(async () => {
  const paths = []
  for (const key of await caches.keys()) {
    for (const request of await (await caches.open(key)).keys()) paths.push(new URL(request.url).pathname)
  }
  return paths
})()`

/** IndexedDB stands for the offline copy and the queued changes. */
const database = (mode, action) => `new Promise((resolve, reject) => {
  const open = indexedDB.open('web-cache-check', 1)
  open.onupgradeneeded = () => open.result.createObjectStore('queue')
  open.onerror = () => reject(open.error)
  open.onsuccess = () => {
    const transaction = open.result.transaction('queue', '${mode}')
    const request = transaction.objectStore('queue').${action}
    transaction.onerror = () => reject(transaction.error)
    transaction.oncomplete = () => {
      open.result.close()
      resolve(request.result ?? null)
    }
  }
})`

async function waitFor(win, what, script) {
  const end = Date.now() + 30_000
  for (;;) {
    const value = await win.webContents.executeJavaScript(script)
    if (value) return value
    if (Date.now() > end) throw new Error(`timeout waiting for ${what}`)
    await new Promise((resolve) => setTimeout(resolve, 200))
  }
}

async function openSignIn(win, origin) {
  await win.loadURL(`${origin}/login`)
  return waitFor(win, 'the sign-in form', FORM)
}

/** Waits for the worker, then reloads: the first page of a new worker is not controlled by it. */
async function settleWorker(win, origin) {
  await waitFor(win, 'an activated service worker', ACTIVATED)
  const page = await openSignIn(win, origin)
  const controlled = await win.webContents.executeJavaScript('navigator.serviceWorker.controller !== null')
  return { page, controlled, cached: await win.webContents.executeJavaScript(CACHED) }
}

async function runStep(origin) {
  const facts = { lines: [] }
  const openWindow = () => new BrowserWindow({ show: false, width: 1280, height: 800 })
  let win = null

  if (STEP === 'upgrade') {
    await withFreshWebCache(
      {
        verdict: 'upgrade',
        origin,
        clearStorageData: (options) => session.defaultSession.clearStorageData(options),
        log: (line) => facts.lines.push(line),
        refuse: (line) => {
          throw new Error(line)
        },
      },
      () => {
        win = openWindow()
      },
    )
  } else {
    win = openWindow()
  }

  facts.first = await openSignIn(win, origin)
  if (STEP === 'seed') {
    await win.webContents.executeJavaScript(database('readwrite', `put('${RECORD}', 'one')`))
    await win.webContents.executeJavaScript(`localStorage.setItem('web-cache-check', '${SETTING}')`)
  }
  if (STEP !== 'control') {
    facts.worker = await settleWorker(win, origin)
    facts.record = await win.webContents.executeJavaScript(database('readonly', `get('one')`))
    facts.setting = await win.webContents.executeJavaScript(`localStorage.getItem('web-cache-check')`)
  }
  session.defaultSession.flushStorageData()
  return facts
}

function child() {
  app.setPath('userData', process.env.WEB_CACHE_CHECK_PROFILE)
  app.on('window-all-closed', () => {}) // the step ends the process itself, after writing its result
  const watchdog = setTimeout(() => app.exit(3), 80_000)
  const report = (result) => {
    fs.writeFileSync(process.env.WEB_CACHE_CHECK_RESULT, JSON.stringify(result))
    clearTimeout(watchdog)
    for (const win of BrowserWindow.getAllWindows()) win.destroy()
    app.quit() // a normal quit, so Chromium writes the profile out
  }
  app.whenReady()
    .then(() => runStep(process.env.WEB_CACHE_CHECK_ORIGIN))
    .then(report, (error) => report({ error: error.stack || String(error) }))
}

/* ---------- the check (parent process): server, profiles, verdicts ---------- */

const TYPES = {
  '.css': 'text/css',
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
}

/** The API serves the web build with SPA fallback; signed out, so only the CSRF call succeeds. */
function serve(build) {
  return http.createServer((req, res) => {
    const { pathname } = new URL(req.url, 'http://127.0.0.1')
    if (pathname.startsWith('/api/')) return res.writeHead(pathname === '/api/auth/csrf' ? 204 : 401).end()
    const root = build.dir
    let file = path.join(root, path.normalize(decodeURIComponent(pathname)))
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
      file = path.join(root, 'index.html')
    }
    const headers = { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' }
    if (['index.html', 'sw.js'].includes(path.basename(file))) headers['Cache-Control'] = 'no-cache'
    res.writeHead(200, headers)
    fs.createReadStream(file).pipe(res)
  })
}

async function listen(server) {
  for (;;) {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const { port } = server.address()
    if (port !== ORIGIN_PORT && port !== LISTEN_PORT) return port // the installed app's ports are never used here
    await new Promise((resolve) => server.close(resolve))
  }
}

function startApp(step, profile, origin, work) {
  const resultFile = path.join(work, `${step}.json`)
  const env = {
    ...process.env,
    WEB_CACHE_CHECK_STEP: step,
    WEB_CACHE_CHECK_PROFILE: profile,
    WEB_CACHE_CHECK_ORIGIN: origin,
    WEB_CACHE_CHECK_RESULT: resultFile,
  }
  return new Promise((resolve, reject) => {
    const running = spawn(process.execPath, [__filename], { env, stdio: 'ignore' })
    const timer = setTimeout(() => running.kill(), 100_000)
    running.once('error', reject)
    running.once('exit', (code) => {
      clearTimeout(timer)
      if (!fs.existsSync(resultFile)) return reject(new Error(`step ${step} ended with ${code} and no result`))
      const result = JSON.parse(fs.readFileSync(resultFile, 'utf8'))
      return result.error ? reject(new Error(`step ${step}: ${result.error}`)) : resolve(result)
    })
  })
}

function readBuild(variable, name) {
  const dir = path.resolve(process.env[variable] || path.join(ROOT, '.oc', 'builds', name))
  const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8')
  return { dir, script: /<script type="module"[^>]* src="([^"]+)"/.exec(html)[1] }
}

async function check(work) {
  const old = readBuild('WEB_CACHE_CHECK_OLD', 'old')
  const next = readBuild('WEB_CACHE_CHECK_NEW', 'new')
  if (old.script === next.script) throw new Error(`both builds have the script ${old.script}`)

  let failures = 0
  const fact = (passed, text) => {
    if (!passed) failures += 1
    console.log(`${passed ? 'PASS' : 'FAIL'} ${text}`)
  }
  const isOld = (page) => page.email && !page.username && page.script === old.script
  const isNew = (page) => page.username && !page.email && page.script === next.script

  const served = { dir: old.dir }
  const server = serve(served)
  const origin = `http://127.0.0.1:${await listen(server)}`
  const profile = path.join(work, 'profile')
  const untouched = path.join(work, 'profile-control')
  console.log(`origin ${origin}, old script ${old.script}, new script ${next.script}`)

  try {
    const seed = await startApp('seed', profile, origin, work)
    fact(isOld(seed.first), `old build: the e-mail sign-in page is shown (${seed.first.script})`)
    fact(
      seed.worker.controlled && seed.worker.cached.includes(old.script),
      'old build: the service worker is active, controls the page and has precached it',
    )
    fact(seed.record === RECORD && seed.setting === SETTING, 'old build: IndexedDB record and localStorage key written')

    served.dir = next.dir
    fs.cpSync(profile, untouched, { recursive: true })
    const control = await startApp('control', untouched, origin, work)
    fact(isOld(control.first), `control, new build served and nothing cleared: the OLD page is shown (${control.first.script})`)

    const upgrade = await startApp('upgrade', profile, origin, work)
    fact(upgrade.lines.some((line) => line.startsWith('WEB CACHE CLEARED ')), 'upgrade: webCache.js cleared the web cache')
    fact(isNew(upgrade.first), `upgrade: the NEW page is shown at the first opening (${upgrade.first.script})`)
    fact(upgrade.record === RECORD, 'upgrade: the IndexedDB record is still there')
    fact(upgrade.setting === SETTING, 'upgrade: the localStorage key is still there')
    fact(
      upgrade.worker.controlled &&
        isNew(upgrade.worker.page) &&
        upgrade.worker.cached.includes(next.script) &&
        !upgrade.worker.cached.includes(old.script),
      'upgrade: a new service worker registers, precaches the new build and controls the page',
    )
  } finally {
    server.closeAllConnections()
    server.close()
  }
  return failures
}

function parent() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-webcache-check-'))
  app.setPath('userData', path.join(work, 'parent'))
  check(work)
    .catch((error) => {
      console.log(`FAIL ${error.stack || error}`)
      return 1
    })
    .then((failures) => {
      try {
        fs.rmSync(work, { recursive: true, force: true })
      } catch {
        console.log(`left in temp: ${work}`) // this process still holds its own profile
      }
      app.exit(failures === 0 ? 0 : 1)
    })
}

if (STEP) child()
else parent()
