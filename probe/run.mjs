// What a hosted Windows runner can prove about the installed Finora 1.3.0. Runs on the runner
// only: it installs and uninstalls the app. Every step writes its entry to probe-out/result.json.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('this probe only runs on a GitHub runner')

const VERSION = '1.3.0'
const RELEASE = `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/download/v${VERSION}`
const INSTALLER = `Finora-Setup-${VERSION}.exe`
const SHA256 = '2e38a97e9a0751e86a215100d31693114b698e47a1bbffa96454225d19d2b03b'
const APP_ID = 'br.com.finora.desktop'

const HERE = import.meta.dirname
const SHELL = path.resolve(HERE, '..', 'apps', 'desktop', 'shell')
const OUT = path.resolve(HERE, '..', 'probe-out')
const WORK = path.join(process.env.RUNNER_TEMP, 'probe-work')
const INSTALL_DIR = path.join(process.env.LOCALAPPDATA, 'Programs', 'Finora')
const EXE = path.join(INSTALL_DIR, 'Finora.exe')
const DATA_DIR = path.join(process.env.LOCALAPPDATA, 'Finora')
fs.mkdirSync(OUT, { recursive: true })
fs.mkdirSync(WORK, { recursive: true })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* ---------- results ---------- */

const STEPS = [
  ['1-session', 'Session facts'],
  ['2-download', 'Download and checksums'],
  ['3-install', 'Silent install'],
  ['4-shortcuts', 'Shortcuts and exe identity'],
  ['5-open', 'Open the app, sign-in screen'],
  ['6-alert', 'Windows alert for a bill due today'],
  ['7-shortcuts-after', 'Shortcuts after the alert'],
  ['8-uninstall', 'Close and uninstall'],
]
const results = Object.fromEntries(
  STEPS.map(([id, title]) => [id, { title, status: 'not proven', reason: 'not reached', facts: {} }]),
)
const save = () => fs.writeFileSync(path.join(OUT, 'result.json'), JSON.stringify(results, null, 2))
save()

class NotProven extends Error {}

/** Runs one step with its own time limit. Never throws; returns true when the step is ok. */
async function step(id, minutes, fn) {
  const entry = results[id]
  entry.reason = 'started, did not finish'
  save()
  console.log(`STEP ${id}`)
  let timer
  try {
    const limit = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`step limit of ${minutes} min`)), minutes * 60_000)
    })
    await Promise.race([fn(entry.facts), limit])
    entry.status = 'ok'
    entry.reason = ''
  } catch (error) {
    entry.status = error instanceof NotProven ? 'not proven' : 'failed'
    entry.reason = String(error.message || error).slice(0, 2000)
  } finally {
    clearTimeout(timer)
    save()
  }
  console.log(`STEP ${id}: ${entry.status} ${entry.reason}`)
  return entry.status === 'ok'
}

/* ---------- PowerShell and Electron helpers ---------- */

function ps(script, args = [], timeout = 90_000) {
  const r = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, script), ...args],
    { encoding: 'utf8', timeout },
  )
  if (r.status !== 0) throw new Error(`${script}: ${r.error?.message || r.stderr || `exit ${r.status}`}`)
}

function psJson(script, args = []) {
  const out = path.join(WORK, `${script}.json`)
  fs.rmSync(out, { force: true })
  ps(script, [...args, '-Out', out])
  return JSON.parse(fs.readFileSync(out, 'utf8'))
}

const desktopShot = (name, frames = 1) =>
  ps('screen.ps1', ['-Prefix', path.join(OUT, name), '-Frames', String(frames), '-IntervalMs', '700'])

const tryShot = (name, facts) => {
  try {
    desktopShot(name)
  } catch (error) {
    facts.screenshotError = error.message
  }
}

/** Shell.Application first; Electron's readShortcutLink for those it leaves without an app id. */
function shortcuts() {
  const links = psJson('shortcuts.ps1').items
  for (const link of links) link.appUserModelIdFrom = link.appUserModelId ? 'Shell.Application' : null
  const empty = links.filter((link) => !link.appUserModelId)
  if (empty.length) {
    try {
      const electron = createRequire(path.join(SHELL, 'package.json'))('electron')
      const input = path.join(WORK, 'links-in.json')
      const output = path.join(WORK, 'links-out.json')
      fs.rmSync(output, { force: true })
      fs.writeFileSync(input, JSON.stringify(empty.map((link) => link.path)))
      const r = spawnSync(electron, [path.join(HERE, 'read-links.cjs'), input, output], { timeout: 60_000 })
      if (!fs.existsSync(output)) throw new Error(r.error?.message || `electron exit ${r.status}`)
      for (const read of JSON.parse(fs.readFileSync(output, 'utf8'))) {
        const link = empty.find((l) => l.path === read.path)
        link.electron = read
        if (read.appUserModelId) {
          link.appUserModelId = read.appUserModelId
          link.appUserModelIdFrom = 'Electron readShortcutLink'
        }
      }
    } catch (error) {
      for (const link of empty) link.electron = { error: error.message }
    }
  }
  return links
}

/** Top level of a folder, or null when it is not there. */
function listing(dir) {
  if (!fs.existsSync(dir)) return null
  return fs.readdirSync(dir, { withFileTypes: true }).map((entry) => ({
    name: entry.name,
    bytes: entry.isFile() ? fs.statSync(path.join(dir, entry.name)).size : null,
  }))
}

/** The end of the app's own logs, to explain a start that fails. */
function keepLogs() {
  for (const name of ['shell.log', 'api.log']) {
    const file = path.join(DATA_DIR, 'logs', name)
    if (!fs.existsSync(file)) continue
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
    fs.writeFileSync(path.join(OUT, name), lines.slice(-400).join('\n'))
  }
}

/* ---------- download ---------- */

async function download(name) {
  const file = path.join(WORK, name)
  const response = await fetch(`${RELEASE}/${name}`, { signal: AbortSignal.timeout(5 * 60_000) })
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
  const sha256 = createHash('sha256')
  const sha512 = createHash('sha512')
  let bytes = 0
  const tap = new Transform({
    transform(chunk, _encoding, done) {
      sha256.update(chunk)
      sha512.update(chunk)
      bytes += chunk.length
      done(null, chunk)
    },
  })
  await pipeline(Readable.fromWeb(response.body), tap, fs.createWriteStream(file))
  return { file, bytes, sha256: sha256.digest('hex'), sha512: sha512.digest('base64') }
}

/* ---------- the app ---------- */

let lib = null
let app = null
let browser = null
let page = null

/** Counts the alerts the page creates and what Windows answers, without changing them. */
function watchAlerts() {
  if (window.__probeWatching || !('Notification' in window)) return
  window.__probeWatching = true
  const note = (entry) => {
    const list = JSON.parse(sessionStorage.getItem('probe-alerts') || '[]')
    list.push({ at: new Date().toISOString(), ...entry })
    sessionStorage.setItem('probe-alerts', JSON.stringify(list))
  }
  window.Notification = class extends window.Notification {
    constructor(title, options) {
      super(title, options)
      note({ event: 'created', title, body: options?.body })
      this.addEventListener('show', () => note({ event: 'show', title }))
      this.addEventListener('error', () => note({ event: 'error', title }))
    }
  }
}

const alertsSeen = () => page.evaluate(() => JSON.parse(sessionStorage.getItem('probe-alerts') || '[]'))

const call = (method, route, body) =>
  page.evaluate(
    async ({ method, route, body }) => {
      const token = document.cookie.split('; ').find((c) => c.startsWith('XSRF-TOKEN='))?.slice(11) ?? ''
      const r = await fetch(`/api${route}`, {
        method,
        headers: { 'Content-Type': 'application/json', 'X-XSRF-TOKEN': decodeURIComponent(token) },
        body: body && JSON.stringify(body),
      })
      if (!r.ok) throw new Error(`${method} ${route} ${r.status} ${await r.text()}`)
      return r.status === 204 ? null : r.json()
    },
    { method, route, body },
  )

async function causeAlert(facts) {
  await lib.registerViaUi(page, lib.uniqueIdentity())
  facts.registered = true
  // pushState keeps the page in memory, as a click on the menu does.
  await page.evaluate(() => {
    history.pushState({}, '', '/settings')
    dispatchEvent(new PopStateEvent('popstate'))
  })
  await page.getByRole('button', { name: 'Ativar notificações do Windows' }).click({ timeout: 60_000 })
  await sleep(1500)
  await page.getByRole('button', { name: 'Salvar notificações' }).click()
  await sleep(2000)
  facts.preferences = await call('GET', '/notification-preferences')
  facts.permission = await page.evaluate(() => Notification.permission)
  if (!facts.preferences.browserEnabled || facts.permission !== 'granted') {
    throw new Error('the settings screen did not turn the Windows alerts on')
  }
  tryShot('6-settings', facts)

  await page.addInitScript(watchAlerts)
  await page.evaluate(watchAlerts)
  const category = (await call('GET', '/categories')).find((c) => c.type === 'EXPENSE' && c.active)
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  facts.bill = `Conta de luz ${now.getTime().toString(36)}`
  await call('POST', '/commitments', {
    description: facts.bill, amount: 39.9, categoryId: category.id, cadence: 'MONTHLY', dueDay: now.getDate(),
    startDate: `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, endDate: null,
    active: true, paymentMethod: 'PIX', executionMode: 'MANUAL', targetKind: 'PROJECTION_ONLY',
    accountId: null, creditCardId: null, installmentCount: null, currency: 'BRL',
  })

  // The product asks for alerts when the window gets the focus. A toast stays a few seconds, so
  // the pictures start at once.
  facts.trigger = 'minimise and restore'
  try {
    ps('window.ps1', ['-Show', '6'])
    await sleep(3000)
    ps('window.ps1', ['-Show', '9'])
  } catch (error) {
    facts.windowError = error.message
  }
  desktopShot('6-alert', 10)
  facts.alerts = await alertsSeen()

  if (!facts.alerts.length) {
    // It also asks when the screen opens: the second way the product has.
    facts.trigger = 'reload of the screen (the focus caused no alert)'
    await page.reload()
    desktopShot('6-alert-reload', 10)
    facts.alerts = await alertsSeen()
  }
  if (!facts.alerts.length) throw new NotProven('the page created no alert after either trigger')
  throw new NotProven(
    'the page created an alert; a script cannot tell whether Windows drew it. ' +
      'Proven only if the toast is visible in one of the 6-alert*.png pictures.',
  )
}

/* ---------- the eight steps ---------- */

// A promise left behind by a step that failed must not end the run.
process.on('unhandledRejection', (reason) => console.log(`UNHANDLED ${reason?.message || reason}`))

await step('1-session', 3, async (facts) => {
  Object.assign(facts, psJson('facts.ps1'))
})

const verified = await step('2-download', 8, async (facts) => {
  const yml = await download('latest.yml')
  const expected = fs.readFileSync(yml.file, 'utf8').match(/^sha512:\s*(\S+)/m)?.[1]
  const exe = await download(INSTALLER)
  Object.assign(facts, { bytes: exe.bytes, sha256: exe.sha256, sha512: exe.sha512, latestYmlSha512: expected })
  if (exe.sha512 !== expected) throw new Error('sha512 differs from latest.yml')
  if (exe.sha256 !== SHA256) throw new Error('sha256 differs from the pinned one')
})

if (!verified) {
  for (const [id] of STEPS.slice(2)) results[id].reason = 'the run stops: the installer was not verified'
  save()
  process.exit(1)
}

await step('3-install', 6, async (facts) => {
  const r = spawnSync(path.join(WORK, INSTALLER), ['/S'], { timeout: 5 * 60_000 })
  facts.exitCode = r.status
  if (r.error) throw r.error
  facts.files = listing(INSTALL_DIR)
  facts.appIcon = fs.existsSync(path.join(INSTALL_DIR, 'resources', 'icon.ico'))
  Object.assign(facts, psJson('exe.ps1', ['-Exe', EXE, '-IconOut', path.join(OUT, 'exe-icon.png')]))
  if (r.status !== 0) throw new Error(`the installer ended with ${r.status}`)
  if (!facts.exists) throw new Error('Finora.exe is not there')
  if (!String(facts.productVersion).startsWith(VERSION)) throw new Error(`version is ${facts.productVersion}`)
})

await step('4-shortcuts', 4, async (facts) => {
  facts.shortcuts = shortcuts()
  facts.expectedAppUserModelId = APP_ID
  Object.assign(facts, { exe: psJson('exe.ps1', ['-Exe', EXE, '-IconOut', path.join(OUT, 'exe-icon.png')]) })
  const finora = facts.shortcuts.find((link) => link.name.toLowerCase() === 'finora')
  if (!finora) throw new Error('no Start menu shortcut called Finora')
  if (!finora.appUserModelId) throw new NotProven('neither method read the AppUserModelID')
  if (finora.appUserModelId !== APP_ID) throw new Error(`AppUserModelID is ${finora.appUserModelId}`)
})

await step('5-open', 6, async (facts) => {
  lib = await import('../apps/desktop/shell/scripts/lib.mjs')
  try {
    if (!fs.existsSync(EXE)) throw new Error('Finora.exe is not there (see 3-install)')
    app = lib.launchApp(EXE)
    // Without a listener, a launch that fails would end the whole run.
    app.child.on('error', (error) => (facts.launchError = error.message))
    browser = await lib.connectCdp(app.port, 60_000)
    page = await lib.waitForMain(browser, { timeout: 180_000 })
    facts.msToWindow = Date.now() - app.t0
    facts.screen = await lib.waitForFirstHeading(page, 60_000)
    await sleep(2000)
    if (facts.screen !== 'login') throw new Error(`the first screen is ${facts.screen}, not sign-in`)
  } finally {
    tryShot('5-open', facts)
    keepLogs()
  }
})

await step('6-alert', 6, async (facts) => {
  if (!page) throw new NotProven('the app window is not available (see 5-open)')
  try {
    await causeAlert(facts)
  } finally {
    if (!facts.alerts) tryShot('6-stopped', facts)
  }
})

await step('7-shortcuts-after', 4, async (facts) => {
  facts.shortcuts = shortcuts()
  facts.electronShortcut = facts.shortcuts.some((link) => link.name.toLowerCase() === 'electron')
  facts.notificationSettings = psJson('facts.ps1').notificationSettings
  if (!results['6-alert'].facts.alerts?.length) {
    throw new NotProven('read, but no alert was created before, so this says nothing about "after the alert"')
  }
})

await step('8-uninstall', 6, async (facts) => {
  if (app) facts.closedByItself = await lib.closeApp(app, browser)
  keepLogs()
  const uninstaller = path.join(INSTALL_DIR, 'Uninstall Finora.exe')
  if (!fs.existsSync(uninstaller)) throw new Error('there is no uninstaller')
  const r = spawnSync(uninstaller, ['/S'], { timeout: 3 * 60_000 })
  facts.exitCode = r.status
  if (r.error) throw r.error
  // The uninstaller returns at once and goes on from a copy of itself.
  for (let i = 0; i < 90 && fs.existsSync(EXE); i++) await sleep(2000)
  await sleep(10_000)
  facts.left = {
    installDir: listing(INSTALL_DIR),
    localData: listing(DATA_DIR),
    roamingData: listing(path.join(process.env.APPDATA, 'Finora')),
    shortcuts: shortcuts(),
    uninstallEntries: psJson('exe.ps1', ['-Exe', EXE, '-IconOut', path.join(OUT, 'exe-icon.png')]).uninstallEntries,
  }
  if (fs.existsSync(EXE)) throw new Error('Finora.exe is still there')
})

// A step that hit its limit may have left handles open.
process.exit(0)
