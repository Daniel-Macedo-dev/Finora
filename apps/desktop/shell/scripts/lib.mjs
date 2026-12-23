// Shared helpers of the installed-app test scripts (plain Node ESM, playwright-core over CDP).
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import { createRequire } from 'node:module'
import { chromium } from 'playwright-core'
import { HOME, UI } from './ui-texts.mjs'

const require = createRequire(import.meta.url)
const config = require('../src/config.js')
const processes = require('../src/processes.js')

export const ROOT = path.resolve(import.meta.dirname, '..')
export const ORIGIN = config.ORIGIN
export const LISTEN_PORT = config.LISTEN_PORT // where the API listens; ORIGIN is only what the window shows
export const VAULT_DB = 'finora-offline-vault' // apps/web/src/offline/vaultStorage.ts
export const CDP_PORT = Number(process.env.FINORA_CDP_PORT || 9333)
export const STATE_FILE = path.join(ROOT, 'build', 'state.json')
export const dataDir = () => config.dataDir()
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* ---------- logging, screenshots, state ---------- */

let logFile = null
export function setLogName(name) {
  const dir = path.join(ROOT, 'build', 'test-logs')
  fs.mkdirSync(dir, { recursive: true })
  logFile = path.join(dir, `${name}.log`)
}
export function log(line) {
  const text = `${new Date().toISOString()} ${line}`
  console.log(text)
  if (logFile) fs.appendFileSync(logFile, `${text}\n`)
}

export async function shot(page, name) {
  const dir = path.join(ROOT, 'build', 'screenshots')
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, `${name}.png`)
  try {
    await page.screenshot({ path: file })
    log(`SHOT ${file}`)
  } catch (error) {
    log(`SHOT FAILED ${name}: ${error.message}`)
  }
}

export const readState = () => JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
export function writeState(state) {
  fs.mkdirSync(path.dirname(STATE_FILE), { recursive: true })
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2))
}

/* ---------- processes ---------- */

const started = []
let ranSomething = false // launched or installed by this run: until then, there is nothing of ours to kill
export const markStarted = () => (ranSomething = true)
export const hasStarted = () => ranSomething

export function listProcesses() {
  // UTF-8 out: in the console code page a "•" or an arrow in any command line breaks the JSON.
  const script =
    'try { [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false) } catch {}; ' +
    'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,ExecutablePath,CommandLine,WorkingSetSize | ConvertTo-Json -Compress'
  const out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
  })
  const parsed = JSON.parse(out.replace(/^\uFEFF/, '') || '[]')
  return (Array.isArray(parsed) ? parsed : [parsed]).map((p) => ({
    pid: p.ProcessId,
    ppid: p.ParentProcessId,
    name: p.Name || '',
    path: p.ExecutablePath || '',
    cmd: p.CommandLine || '',
    ws: p.WorkingSetSize || 0,
  }))
}

export function treeOf(rootPid, list = listProcesses()) {
  const ids = new Set([rootPid])
  for (let grew = true; grew; ) {
    grew = false
    for (const p of list) if (ids.has(p.ppid) && !ids.has(p.pid)) (ids.add(p.pid), (grew = true))
  }
  return list.filter((p) => ids.has(p.pid))
}

export const isMainProcess = (p, exe) =>
  p.path.toLowerCase() === exe.toLowerCase() && !p.cmd.includes('--type=')

export const processesUnder = (dir) =>
  listProcesses().filter((p) => p.path.toLowerCase().startsWith(dir.toLowerCase() + path.sep))

export function postmasterPid(dir = dataDir()) {
  try {
    return Number.parseInt(fs.readFileSync(path.join(dir, 'pgdata', 'postmaster.pid'), 'utf8').split(/\r?\n/)[0], 10) || null
  } catch {
    return null
  }
}

export function killTree(pid) {
  return processes.killTreeSync(pid)
}

/** Kills what this run started (recorded pids) and the PostgreSQL left in the data dir. */
export function killStarted() {
  if (!hasStarted()) return
  for (const pid of started) processes.killTreeSync(pid)
  processes.killPostgresFromPidFile(path.join(dataDir(), 'pgdata'), log)
}

export function launchApp(exe, { env = {}, port = CDP_PORT } = {}) {
  const args = port ? [`--remote-debugging-port=${port}`] : []
  markStarted()
  const child = spawn(exe, args, { env: { ...process.env, ...env }, stdio: 'ignore' })
  started.push(child.pid)
  const app = { child, pid: child.pid, port, exe, t0: Date.now() }
  app.exited = new Promise((resolve) => child.once('exit', resolve))
  log(`LAUNCH ${exe} pid=${child.pid} port=${port}`)
  return app
}

export async function waitUntil(what, fn, { timeout = 60000, interval = 300 } = {}) {
  const end = Date.now() + timeout
  for (;;) {
    const value = await fn()
    if (value) return value
    if (Date.now() > end) throw new Error(`timeout (${timeout} ms) waiting for ${what}`)
    await sleep(interval)
  }
}

export async function portListening(port) {
  return new Promise((resolve) => {
    const socket = net.connect(port, '127.0.0.1')
    socket.once('connect', () => (socket.destroy(), resolve(true)))
    socket.once('error', () => resolve(false))
  })
}

/* ---------- CDP ---------- */

export async function connectCdp(port = CDP_PORT, timeout = 60000) {
  return waitUntil('the CDP endpoint', async () => {
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
    } catch {
      return null
    }
  }, { timeout, interval: 500 })
}

export const pagesOf = (browser) => browser.contexts().flatMap((context) => context.pages())

export async function waitForPage(browser, predicate, { timeout = 60000, optional = false } = {}) {
  try {
    return await waitUntil('a page', async () => {
      for (const page of pagesOf(browser)) if (await predicate(page).catch(() => false)) return page
      return null
    }, { timeout, interval: 200 })
  } catch (error) {
    if (optional) return null
    throw error
  }
}

/** Waits for the app window on the fixed origin; screenshots the loading window if it is seen. */
export async function waitForMain(browser, { shotName, timeout = 180000 } = {}) {
  let shotDone = !shotName
  return waitForPage(browser, async (page) => {
    if (!shotDone && page.url().startsWith('data:')) {
      shotDone = true
      await shot(page, shotName)
    }
    return page.url().startsWith(ORIGIN)
  }, { timeout })
}

/** A name that begins with this text, read literally. */
export const startsWith = (text) => new RegExp(`^${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`)

/** The home's heading, whatever it says (same locator as expectHome in apps/web/e2e/helpers.ts). */
export const homeHeading = (page) => page.locator(`.${HOME.className} h1`)

/** First of: home heading or login heading. Returns 'dashboard' | 'login'. */
export async function waitForFirstHeading(page, timeout = 120000) {
  const dashboard = homeHeading(page)
  const login = page.getByRole('heading', { name: startsWith(UI.loginTitle.text) })
  await dashboard.or(login).first().waitFor({ state: 'visible', timeout })
  return (await dashboard.count()) > 0 ? 'dashboard' : 'login'
}

/* ---------- closing ---------- */

const allGone = (pids) => pids.every((pid) => !processes.pidAlive(pid))

/** Graceful close; the API tree and the PostgreSQL must be gone too. Falls back, loudly. */
export async function closeApp(app, browser) {
  const t0 = Date.now()
  const tree = treeOf(app.pid).map((p) => p.pid)
  const pg = postmasterPid()
  const gone = async (ms) =>
    Promise.race([app.exited.then(() => true), sleep(ms).then(() => false)])
  const steps = [
    async () => {
      const session = await browser.newBrowserCDPSession()
      await session.send('Browser.close')
    },
    async () => {
      for (const page of pagesOf(browser)) await page.close({ runBeforeUnload: false }).catch(() => {})
    },
    async () => spawnSync('taskkill', ['/PID', String(app.pid)], { stdio: 'ignore' }), // WM_CLOSE
  ]
  let closed = false
  for (const [index, step] of steps.entries()) {
    if (browser) await step().catch(() => {})
    if (await gone(index === 2 ? 60000 : 25000)) {
      closed = true
      break
    }
    log(`CLOSE FALLBACK: step ${index + 1} did not end the app`)
  }
  if (!closed) {
    log('CLOSE FORCED: tree kill')
    killTree(app.pid)
  }
  await waitUntil('the app tree to end', () => allGone(tree), { timeout: 60000 }).catch(() => killTree(app.pid))
  if (pg) await waitUntil('postgres to stop', () => !processes.pidAlive(pg), { timeout: 30000 }).catch(() => log('WARN postgres still alive'))
  log(`CLOSED ${closed ? 'gracefully' : 'by force'} in ${Date.now() - t0} ms`)
  try { await browser.close() } catch { /* already gone */ }
  return closed
}

/** Closes an app we did not launch (the installer started it): WM_CLOSE on its main pid. */
export async function closeByExe(exe) {
  const main = listProcesses().find((p) => isMainProcess(p, exe))
  if (!main) return true
  const tree = treeOf(main.pid).map((p) => p.pid)
  const pg = postmasterPid()
  spawnSync('taskkill', ['/PID', String(main.pid)], { stdio: 'ignore' })
  const ok = await waitUntil('the app to close', () => allGone(tree), { timeout: 60000 }).then(() => true, () => false)
  if (!ok) {
    log('CLOSE FORCED (by exe): tree kill')
    killTree(main.pid)
  }
  if (pg) await waitUntil('postgres to stop', () => !processes.pidAlive(pg), { timeout: 30000 }).catch(() => {})
  return ok
}

/* ---------- UI flows (same labels as apps/web/e2e/helpers.ts) ---------- */

export function uniqueIdentity() {
  const stamp = Date.now()
  // At most 32 characters of [a-z0-9._-], the sign-up rule.
  const username = `desktop-${stamp.toString(36)}`
  return { username, password: 'senha-de-teste-123', displayName: `Pessoa Desktop ${stamp}` }
}

export async function registerViaUi(page, identity) {
  await page.goto(`${ORIGIN}/register`)
  await page.getByLabel(UI.registerName.text).fill(identity.displayName)
  await page.getByLabel(UI.registerUsername.text).fill(identity.username)
  await page.getByLabel(UI.registerPassword.text, { exact: true }).fill(identity.password)
  await page.getByLabel(UI.registerConfirm.text).fill(identity.password)
  await page.getByRole('button', { name: UI.registerSubmit.text }).click()
  // The recovery code is shown once and must be acknowledged before going on.
  await page.getByLabel(UI.recoveryKept.text).check({ timeout: 60000 })
  await page.getByRole('button', { name: UI.recoveryContinue.text }).click()
  await homeHeading(page).waitFor({ state: 'visible', timeout: 60000 })
}

/** On the login page already (or go there), sign in and wait for the home. */
export async function loginOnPage(page, identity) {
  await page.getByLabel(UI.loginUsername.text).fill(identity.username)
  await page.getByLabel(UI.loginPassword.text, { exact: true }).fill(identity.password)
  await page.getByRole('button', { name: UI.loginSubmit.text }).click()
  await homeHeading(page).waitFor({ state: 'visible', timeout: 60000 })
}

/** Service worker, vault IndexedDB and Cache Storage facts, read inside the page. */
export async function pwaFacts(page) {
  return page.evaluate(async () => {
    const registration = await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((resolve) => setTimeout(() => resolve(null), 30000)),
    ])
    const dbs = (await indexedDB.databases()).map((db) => db.name)
    const apiEntries = []
    let cacheEntries = 0
    for (const key of await caches.keys()) {
      for (const request of await (await caches.open(key)).keys()) {
        cacheEntries += 1
        if (new URL(request.url).pathname.startsWith('/api')) apiEntries.push(request.url)
      }
    }
    return {
      scope: registration && registration.scope,
      state: registration && registration.active && registration.active.state,
      dbs,
      cacheEntries,
      apiEntries,
    }
  })
}

// Two test builds carry the same web app, so a page left over from the old one is told apart by a
// mark put in the cached copy of index.html.
const STALE_MARK = 'finora-stale'

/** Marks the precached index.html; returns how many cached copies were marked. */
export async function markPrecachedPage(page) {
  return page.evaluate(async (name) => {
    let marked = 0
    for (const key of await caches.keys()) {
      const cache = await caches.open(key)
      for (const request of await cache.keys()) {
        if (new URL(request.url).pathname !== '/index.html') continue
        const response = await cache.match(request)
        const html = (await response.text()).replace('<head>', `<head><meta name="${name}">`)
        await cache.put(request, new Response(html, { status: response.status, headers: response.headers }))
        marked += 1
      }
    }
    return marked
  }, STALE_MARK)
}

/** True when the page on screen is the marked copy. */
export async function hasStaleMark(page) {
  return page.evaluate((name) => document.querySelector(`meta[name="${name}"]`) !== null, STALE_MARK)
}

/* ---------- main wrapper ---------- */

export async function runMain(name, fn) {
  setLogName(name)
  try {
    await fn()
    process.exit(0)
  } catch (error) {
    log(`FAIL ${name}: ${error && error.stack ? error.stack : error}`)
    killStarted()
    process.exit(1)
  }
}

export function requireExe(arg) {
  if (!arg || !fs.existsSync(arg)) throw new Error(`pass the path of Finora.exe (got: ${arg})`)
  return path.resolve(arg)
}
