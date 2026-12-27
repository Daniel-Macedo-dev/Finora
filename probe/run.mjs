// Installer proof on a hosted Windows runner: public versions with data, then the installer built
// from the checked-out commit over them, and that installer alone. Runs on the runner only: it
// installs the app, restarts Explorer and changes the screen size. PROBE_VARIANT picks the job:
//   U1, U2  the full upgrade (from 0.0.1, from 1.3.1): records compared, shortcuts, exe, alert.
//   V0      only the taskbar button of the app, recorded at several moments after the upgrade.
//   W       the new version installed clean: window sizes, pages, the start failure (window.mjs).
// Every step writes its entry to probe-out/result.json.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { Readable, Transform, Writable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { differences, upgradeComparison } from './compare.mjs'
import { WINDOW_STEPS, windowRun } from './window.mjs'

if (process.env.GITHUB_ACTIONS !== 'true') throw new Error('this probe only runs on a GitHub runner')

const HERE = import.meta.dirname
const SHELL = path.resolve(HERE, '..', 'apps', 'desktop', 'shell')
const OUT = path.resolve(HERE, '..', 'probe-out')
const WORK = path.join(process.env.RUNNER_TEMP, 'probe-work')

// The starting version and its published checksum: another starting version is one more line.
const PUBLISHED = {
  '0.0.1': '5104ec0876eda232ce8524f6f1959c6e4ceb27468da53fdbe064d6f3a09727c3',
  '1.3.1': 'dfbcc319e9ed6cfe9685baa90c976223d6afde746f5fb284f76b63186a5bc214',
}
// 0.0.1 signs in with an e-mail, has no user name, and words some screens differently.
const VARIANTS = ['U1', 'U2', 'V0', 'W']
const VARIANT = process.env.PROBE_VARIANT || 'U1'
if (!VARIANTS.includes(VARIANT)) throw new Error(`unknown PROBE_VARIANT ${VARIANT}`)
const TASKBAR = VARIANT === 'V0'
const CLEAN = VARIANT === 'W'
const FROM = CLEAN ? '' : process.env.PROBE_FROM_VERSION || '1.3.1'
const NEW = JSON.parse(fs.readFileSync(path.join(SHELL, 'package.json'), 'utf8')).version
const RELEASE = `https://github.com/${process.env.GITHUB_REPOSITORY}/releases/download/v${FROM}`
const APP_ID = 'br.com.finora.desktop'

const BUILT = path.join(SHELL, 'dist', 'release', `Finora-Setup-${NEW}.exe`)
const INSTALL_DIR = path.join(process.env.LOCALAPPDATA, 'Programs', 'Finora')
const EXE = path.join(INSTALL_DIR, 'Finora.exe')
const DATA_DIR = path.join(process.env.LOCALAPPDATA, 'Finora')
const PROFILE_DIR = path.join(process.env.APPDATA, 'Finora')
const SHELL_LOG = path.join(DATA_DIR, 'logs', 'shell.log')
const API_LOG = path.join(DATA_DIR, 'logs', 'api.log')
const PROGRAMS = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs')
const ELECTRON_LNK = path.join(PROGRAMS, 'Electron.lnk')
fs.mkdirSync(OUT, { recursive: true })
fs.mkdirSync(WORK, { recursive: true })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/* ---------- results ---------- */

const HEAD = [
  ['1-session', 'Session facts'],
  ['A-build', 'Installer built from this commit'],
  ['B1-download', `Download of ${FROM} and checksums`],
  ['B2-install', `Silent install of ${FROM}`],
  ['B3-data', 'Synthetic person, accounts, movements, card, budget, goal, bill'],
  ['B4-alert-old', `Windows alerts on, one alert, the shortcuts of ${FROM}`],
]
const INSTALL = ['C-install-over', 'Silent install of the built version over it']
const TASKBAR_STEPS = [
  ['T0-old', `Taskbar button in ${FROM}, before the upgrade`],
  ['B5-closed', 'App closed'],
  INSTALL,
  ['T1-first-start', 'Taskbar button: first start, window open + 5 s'],
  ['T2-45-seconds', 'Taskbar button: first start, window open + 45 s'],
  ['T3-started-again', 'Taskbar button: app closed and started again'],
  ['T4-explorer-restarted', 'Taskbar button: Explorer restarted with the app open'],
  ['T5-started-after-explorer', 'Taskbar button: app closed and started again after Explorer'],
]
const FULL_STEPS = [
  ['B5-saved', 'Saved API answers, app closed'],
  INSTALL,
  ['D1-data-folder', 'Data folders unchanged by the installer'],
  ['D2-sign-in', 'First start: same user and password'],
  ['D3-update-log', 'Backup, web cache, API and migrations of the update'],
  ['D4-records', 'Every list and amount equal'],
  ['D5-shortcuts', 'One Finora shortcut, no Electron one'],
  ['D6-exe', 'Name, version and icon of the exe'],
  ['D7-installed-entry', 'Installed-programs entry'],
  ['E1-do-not-disturb', 'Do not disturb switched off'],
  ['E2-alert', 'Windows alert in the new version'],
  ['F-uninstall', 'Close and uninstall'],
]
const STEPS = CLEAN ? WINDOW_STEPS : [...HEAD, ...(TASKBAR ? TASKBAR_STEPS : FULL_STEPS)]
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
    // A step may name its own status: a taskbar record is never "ok", only "see picture".
    const status = await Promise.race([fn(entry.facts), limit])
    entry.status = status || 'ok'
    entry.reason = ''
  } catch (error) {
    entry.status = error instanceof NotProven ? 'not proven' : 'failed'
    entry.reason = String(error.message || error).slice(0, 2000)
  } finally {
    clearTimeout(timer)
    save()
  }
  console.log(`STEP ${id}: ${entry.status} ${entry.reason}`)
  return entry.status !== 'failed' && entry.status !== 'not proven'
}

/** Only for a failed build or an installer that was not verified: nothing after it can mean anything. */
function stopAfter(id, why) {
  for (const [later] of STEPS.slice(STEPS.findIndex(([step]) => step === id) + 1)) {
    results[later].reason = `the run stops: ${why}`
  }
  save()
  process.exit(1)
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

function psJson(script, args = [], timeout) {
  const out = path.join(WORK, `${script}.json`)
  fs.rmSync(out, { force: true })
  ps(script, [...args, '-Out', out], timeout)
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

const exeFacts = (picture, exe = EXE) => psJson('exe.ps1', ['-Exe', exe, '-IconOut', path.join(OUT, picture)])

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

const named = (links, name) => links.filter((link) => link.name.toLowerCase() === name)

/** Top level of a folder, or null when it is not there. */
function listing(dir) {
  if (!fs.existsSync(dir)) return null
  return fs.readdirSync(dir, { withFileTypes: true }).map((entry) => ({
    name: entry.name,
    bytes: entry.isFile() ? fs.statSync(path.join(dir, entry.name)).size : null,
  }))
}

/** Relative path -> sha256 of every file under a folder. */
function fingerprint(dir) {
  const files = {}
  if (!fs.existsSync(dir)) return files
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue
    const file = path.join(entry.parentPath, entry.name)
    let value
    try {
      value = createHash('sha256').update(fs.readFileSync(file)).digest('hex')
    } catch (error) {
      value = `unreadable: ${error.code}`
    }
    files[path.relative(dir, file)] = value
  }
  return files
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

const shellLog = () => (fs.existsSync(SHELL_LOG) ? fs.readFileSync(SHELL_LOG, 'utf8') : '')

/* ---------- download ---------- */

async function hashes(stream, file) {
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
  const sink = file ? fs.createWriteStream(file) : new Writable({ write: (_c, _e, done) => done() })
  await pipeline(stream, tap, sink)
  return { file, bytes, sha256: sha256.digest('hex'), sha512: sha512.digest('base64') }
}

async function download(name) {
  const response = await fetch(`${RELEASE}/${name}`, { signal: AbortSignal.timeout(5 * 60_000) })
  if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`)
  return hashes(Readable.fromWeb(response.body), path.join(WORK, name))
}

const sha512Of = (latestYml) => fs.readFileSync(latestYml, 'utf8').match(/^sha512:\s*(\S+)/m)?.[1]

/* ---------- the app ---------- */

let lib = null
let app = null
let browser = null
let page = null

/** Starts the installed app and waits for its window. */
async function openApp(facts) {
  app = lib.launchApp(EXE)
  // Without a listener, a launch that fails would end the whole run.
  app.child.on('error', (error) => (facts.launchError = error.message))
  browser = await lib.connectCdp(app.port, 60_000)
  page = await lib.waitForMain(browser, { timeout: 180_000 })
  facts.msToWindow = Date.now() - app.t0
  await page.addInitScript(watchAlerts)
}

async function closeOpenApp(facts) {
  if (!app) return
  try {
    facts.closedByItself = await lib.closeApp(app, browser)
  } finally {
    app = browser = page = null
  }
}

const needPage = () => {
  if (!page) throw new NotProven('the app window is not available (see the earlier steps)')
}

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

const pad = (n) => String(n).padStart(2, '0')
const now = new Date()
const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
const month = today.slice(0, 7)

const expenseCategory = async () =>
  (await call('GET', '/categories')).find((c) => c.type === 'EXPENSE' && c.active)

const billDueToday = async (description, amount) =>
  call('POST', '/commitments', {
    description, amount, categoryId: (await expenseCategory()).id, cadence: 'MONTHLY', dueDay: now.getDate(),
    startDate: today, endDate: null, active: true, paymentMethod: 'PIX', executionMode: 'MANUAL',
    targetKind: 'PROJECTION_ONLY', accountId: null, creditCardId: null, installmentCount: null, currency: 'BRL',
  })

async function seed(facts) {
  const expense = await expenseCategory()
  const income = (await call('GET', '/categories')).find((c) => c.type === 'INCOME' && c.active)
  const amounts = { BRL: [1000.5, 6200.55, 1234.56], USD: [200, 850.25, 19.99] }
  for (const [currency, [openingBalance, earned, spent]] of Object.entries(amounts)) {
    const account = await call('POST', '/accounts', {
      name: `Conta Teste ${currency}`, type: 'CHECKING', openingBalance, currency,
    })
    for (const [type, amount, description, category] of [
      ['INCOME', earned, `Receita Teste ${currency}`, income],
      ['EXPENSE', spent, `Despesa Teste ${currency} ação ç`, expense],
    ]) {
      await call('POST', '/transactions', {
        type, amount, description, date: today, categoryId: category.id, accountId: account.id, currency,
      })
    }
  }
  const card = await call('POST', '/credit-cards', {
    name: 'Cartao Teste', brand: 'VISA', lastFourDigits: '1234', creditLimit: 5000, closingDay: 5, dueDay: 12,
    currency: 'BRL',
  })
  await call('POST', `/credit-cards/${card.id}/purchases`, {
    description: 'Compra parcelada', categoryId: expense.id, purchaseDate: today, totalAmount: 1000,
    installmentCount: 3,
  })
  await call('POST', '/budgets', { month, categoryId: expense.id, limitAmount: 2000 })
  await call('POST', '/goals', { name: 'Meta Teste', targetAmount: 10000, currentAmount: 250.25, currency: 'BRL' })
  await billDueToday('Conta de agua', 87.65)
  facts.created = 'two accounts (BRL, USD), four movements, card and purchase, budget, goal, bill due today'
  if (TASKBAR) return
  const wish = await call('POST', '/wishlist', {
    name: 'Desejo Teste', categoryId: expense.id, referencePrice: 1500.75, targetPrice: 1200.5,
    priority: 'MEDIUM', currency: 'BRL',
  })
  await call('POST', `/wishlist/${wish.id}/options`, {
    merchant: 'Loja Teste A', kind: 'CASH', basePrice: 1180.9, shipping: 25.5, fees: 3.25, notes: 'A vista',
  })
  await call('POST', `/wishlist/${wish.id}/options`, {
    merchant: 'Loja Teste B', kind: 'INSTALLMENT', basePrice: 1320, installmentCount: 6, installmentAmount: 220,
    creditCardId: card.id,
  })
  await call('POST', `/credit-cards/${card.id}/purchases`, {
    description: 'Compra a vista', categoryId: expense.id, purchaseDate: today, totalAmount: 149.9,
    installmentCount: 1,
  })
  await call('POST', '/exchange-rates', { from: 'USD', to: 'BRL', rateDate: today, rate: 5.4321 })
  await call('POST', '/category-mapping-rules', {
    transactionType: 'EXPENSE', matchField: 'DESCRIPTION', operation: 'CONTAINS', pattern: 'mercado teste',
    categoryId: expense.id, priority: 10, active: true,
  })
  facts.created += ', wishlist item with two options, second purchase, exchange rate, category rule'
}

/**
 * What the API answers for everything the person has. With `strict`, a section that cannot be read
 * ends the step; otherwise its error takes its place and shows in the comparison.
 */
async function records(strict) {
  const out = {}
  const read = async (name, route) => {
    out[name] = await call('GET', route).catch((error) => {
      if (strict) throw error
      return { error: error.message }
    })
  }
  await read('accounts', '/accounts')
  await read('overview', '/accounts/overview')
  await read('transactions', '/transactions?size=100')
  await read('commitments', '/commitments')
  await read('cards', '/credit-cards')
  for (const card of Array.isArray(out.cards) ? out.cards : []) {
    await read(`purchases-${card.id}`, `/credit-cards/${card.id}/purchases`)
    await read(`invoices-${card.id}`, `/credit-cards/${card.id}/invoices`)
    for (const invoice of Array.isArray(out[`invoices-${card.id}`]) ? out[`invoices-${card.id}`] : []) {
      await read(`invoice-${card.id}-${invoice.id}`, `/credit-cards/${card.id}/invoices/${invoice.id}`)
    }
  }
  await read('budgets', `/budgets?month=${month}`)
  await read('goals', '/goals')
  await read('wishlist', '/wishlist')
  for (const wish of Array.isArray(out.wishlist) ? out.wishlist : (out.wishlist?.content ?? [])) {
    await read(`wish-${wish.id}`, `/wishlist/${wish.id}`)
  }
  await read('categoryRules', '/category-mapping-rules')
  await read('exchangeRates', '/exchange-rates?size=100')
  await read('categories', '/categories')
  await read('settings', '/settings')
  await read('notificationPreferences', '/notification-preferences')
  return out
}

/**
 * Creates a bill due today and reloads the screen: the product asks for alerts when it opens (the
 * first run showed that the window getting the focus caused none). A toast stays a few seconds, so
 * the pictures start at once.
 */
async function causeAlert(facts, prefix) {
  await page.evaluate(watchAlerts)
  await page.evaluate(() => sessionStorage.removeItem('probe-alerts'))
  facts.bill = `Conta de luz ${Date.now().toString(36)}`
  await billDueToday(facts.bill, 39.9)
  await page.reload()
  desktopShot(prefix, 10)
  facts.alerts = await page.evaluate(() => JSON.parse(sessionStorage.getItem('probe-alerts') || '[]'))
  if (!facts.alerts.length) throw new NotProven('the page created no alert')
}

/* ---------- the run ---------- */

// A promise left behind by a step that failed must not end the run.
process.on('unhandledRejection', (reason) => console.log(`UNHANDLED ${reason?.message || reason}`))

await step('1-session', 3, async (facts) => {
  Object.assign(facts, psJson('facts.ps1'))
})

const built = await step('A-build', 5, async (facts) => {
  facts.buildOutcome = process.env.BUILD_OUTCOME
  if (facts.buildOutcome !== 'success') throw new Error(`the build step ended as "${facts.buildOutcome}" (see the job log)`)
  const { bytes, sha256, sha512 } = await hashes(fs.createReadStream(BUILT))
  Object.assign(facts, { name: path.basename(BUILT), bytes, sha256, version: NEW })
  if (sha512 !== sha512Of(path.join(path.dirname(BUILT), 'latest.yml'))) throw new Error('sha512 differs from latest.yml')
  if (FROM && NEW.localeCompare(FROM, undefined, { numeric: true }) <= 0) {
    throw new Error(
      `this commit builds version ${NEW}, which is not above the ${FROM} it would be installed over: ` +
        'nothing about the upgrade can be proven until the commit that sets the new version is joined',
    )
  }
})
if (!built) stopAfter('A-build', 'the build failed')

const verified = CLEAN || await step('B1-download', 8, async (facts) => {
  if (!PUBLISHED[FROM]) throw new Error(`no pinned checksum for ${FROM}`)
  let expected = null
  try {
    expected = sha512Of((await download('latest.yml')).file)
  } catch (error) {
    // 0.0.1 is checked by its pinned sha256 alone when it has no update file.
    if (FROM !== '0.0.1' || !String(error.message).endsWith('HTTP 404')) throw error
    facts.latestYml = `does not apply: ${FROM} has no latest.yml`
  }
  const exe = await download(`Finora-Setup-${FROM}.exe`)
  Object.assign(facts, { bytes: exe.bytes, sha256: exe.sha256, sha512: exe.sha512, latestYmlSha512: expected })
  if (expected && exe.sha512 !== expected) throw new Error('sha512 differs from latest.yml')
  if (exe.sha256 !== PUBLISHED[FROM]) throw new Error('sha256 differs from the pinned one')
})
if (!verified) stopAfter('B1-download', 'the installer was not verified')

function install(installer, facts) {
  const r = spawnSync(installer, ['/S'], { timeout: 5 * 60_000 })
  facts.exitCode = r.status
  if (r.error) throw r.error
  if (r.status !== 0) throw new Error(`the installer ended with ${r.status}`)
}

if (!CLEAN) await step('B2-install', 6, async (facts) => {
  install(path.join(WORK, `Finora-Setup-${FROM}.exe`), facts)
  Object.assign(facts, exeFacts('exe-icon-old.png'))
  facts.shortcuts = shortcuts()
  if (!facts.exists) throw new Error('Finora.exe is not there')
  if (!String(facts.productVersion).length) throw new Error('the exe has no version')
  if (!facts.uninstallEntries.some((entry) => entry.version === FROM)) throw new Error(`no installed entry of ${FROM}`)
})

let identity = null

/** The sign-up of 0.0.1. The e-mail text becomes the user name after the upgrade. */
async function registerByEmail(person) {
  person.username = `${person.username}@finora.test`
  await page.goto(`${lib.ORIGIN}/register`)
  await page.getByLabel('Nome').fill(person.displayName)
  await page.getByLabel('E-mail').fill(person.username)
  await page.getByLabel('Senha', { exact: true }).fill(person.password)
  await page.getByLabel('Confirmar senha').fill(person.password)
  await page.getByRole('button', { name: 'Criar conta' }).click()
  await page.getByRole('heading', { name: 'Visão geral' }).waitFor({ state: 'visible', timeout: 60_000 })
}

/** A new person in the installed app, through its own sign-up screen, and their data. */
async function registerAndSeed(facts) {
  lib = await import('../apps/desktop/shell/scripts/lib.mjs')
  if (!fs.existsSync(EXE)) throw new Error('Finora.exe is not there (see the install step)')
  try {
    await openApp(facts)
    const person = lib.uniqueIdentity()
    if (FROM === '0.0.1') await registerByEmail(person)
    else {
      facts.screen = await lib.waitForFirstHeading(page, 60_000)
      await lib.registerViaUi(page, person)
    }
    identity = person
    await seed(facts)
  } finally {
    tryShot(CLEAN ? 'W2-data' : 'B3-data', facts)
    keepLogs()
  }
}

if (!CLEAN) await step('B3-data', 8, registerAndSeed)

if (!CLEAN) await step('B4-alert-old', 6, async (facts) => {
  needPage()
  // pushState keeps the page in memory, as a click on the menu does.
  await page.evaluate(() => {
    history.pushState({}, '', '/settings')
    dispatchEvent(new PopStateEvent('popstate'))
  })
  const allow = FROM === '0.0.1' ? 'Permitir alertas neste navegador' : 'Ativar notificações do Windows'
  await page.getByRole('button', { name: allow }).click({ timeout: 60_000 })
  await sleep(1500)
  await page.getByRole('button', { name: 'Salvar notificações' }).click()
  await sleep(2000)
  facts.preferences = await call('GET', '/notification-preferences')
  facts.permission = await page.evaluate(() => Notification.permission)
  if (!facts.preferences.browserEnabled || facts.permission !== 'granted') {
    throw new Error('the settings screen did not turn the Windows alerts on')
  }
  await causeAlert(facts, 'B4-alert-old')
  facts.shortcuts = shortcuts()
  facts.electronShortcut = named(facts.shortcuts, 'electron').length > 0
  // Only the versions before 1.3.1 are known to make it.
  if (FROM === '0.0.1' && !facts.electronShortcut) throw new NotProven('no "Electron" shortcut after the alert')
})

let before = null
let dataBefore = null

let logBefore = 0
let apiLogBefore = 0
const apiLog = () => (fs.existsSync(API_LOG) ? fs.readFileSync(API_LOG, 'utf8') : '')

async function installOver() {
  await step('C-install-over', 7, async (facts) => {
    await closeOpenApp(facts)
    dataBefore = { local: fingerprint(DATA_DIR), roaming: fingerprint(PROFILE_DIR) }
    logBefore = shellLog().length
    apiLogBefore = apiLog().length
    install(BUILT, facts)
    await sleep(5000)
    facts.shortcutsBeforeFirstStart = shortcuts()
    if (shellLog().length !== logBefore) throw new Error('the installer started the app')
    if (!exeFacts('exe-icon-new.png').exists) throw new Error('Finora.exe is not there')
  })
}

/* ---------- the taskbar button ---------- */

// One line per moment. A script cannot judge the icon: every line says to look at the picture.
const summary = []
const saveSummary = () =>
  fs.writeFileSync(path.join(OUT, 'summary.json'), `[\n${summary.map((line) => `  ${JSON.stringify(line)}`).join(',\n')}\n]\n`)

/** Prepares a moment and records it. The record is made even when the preparation failed. */
async function moment(id, prepare) {
  await step(id, 8, async (facts) => {
    const line = {
      moment: id, record: 'failed', buttonName: null, buttonId: null,
      desktopPicture: null, taskbarPicture: null, icon: 'see picture',
    }
    summary.push(line)
    saveSummary()
    const errors = []
    try {
      await prepare(facts)
    } catch (error) {
      errors.push(error.message)
    }
    try {
      facts.appOpen = Boolean(page)
      facts.electronLnk = fs.existsSync(ELECTRON_LNK)
      const seen = psJson('taskbar.ps1', ['-Prefix', path.join(OUT, id)])
      facts.taskbar = seen
      const [button] = seen.ours
      if (button) Object.assign(line, { buttonName: button.name, buttonId: button.id })
      if (seen.ours.length !== 1) throw new Error(`${seen.ours.length} taskbar buttons of the app`)
      line.record = 'recorded'
    } catch (error) {
      errors.push(error.message)
    }
    for (const picture of ['desktop', 'taskbar']) {
      if (fs.existsSync(path.join(OUT, `${id}-${picture}.png`))) line[`${picture}Picture`] = `${id}-${picture}.png`
    }
    if (errors.length) line.error = errors.join('; ').slice(0, 500)
    saveSummary()
    keepLogs()
    if (errors.length) throw new Error(errors.join('; '))
    return 'see picture'
  })
}

/** Closes the app when it is open and starts it again. */
async function startAgain(facts) {
  await closeOpenApp(facts)
  await openApp(facts)
  await sleep(5000)
}

async function taskbarRun() {
  await moment('T0-old', async () => {
    needPage()
    await sleep(5000)
  })
  await step('B5-closed', 4, async (facts) => {
    await closeOpenApp(facts)
    keepLogs()
  })
  await installOver()

  let openedAt = null
  await moment('T1-first-start', async (facts) => {
    await openApp(facts)
    openedAt = Date.now()
    await sleep(5000)
  })
  await moment('T2-45-seconds', async () => {
    if (!openedAt) throw new NotProven('the first start did not open the window (see T1-first-start)')
    await sleep(Math.max(0, openedAt + 45_000 - Date.now()))
  })
  await moment('T3-started-again', startAgain)
  // The last disturbance: it may repair everything.
  await moment('T4-explorer-restarted', async (facts) => {
    const open = Boolean(page)
    facts.explorer = psJson('explorer.ps1', [], 3 * 60_000)
    if (!open) throw new NotProven('the app was not open when Explorer restarted')
  })
  await moment('T5-started-after-explorer', startAgain)
  try {
    await closeOpenApp({})
  } catch (error) {
    console.log(`CLOSE FAILED ${error.message}`)
  }
}

/* ---------- the full upgrade ---------- */

async function fullRun() {
  await step('B5-saved', 6, async (facts) => {
    try {
      needPage()
      const answers = await records(true)
      fs.writeFileSync(path.join(OUT, 'before.json'), JSON.stringify(answers, null, 2))
      facts.sections = Object.keys(answers)
      before = answers
      // Signed out without "Sair", which would delete the offline copy.
      await page.context().clearCookies()
    } finally {
      await closeOpenApp(facts)
      keepLogs()
    }
  })

  await installOver()

  await step('D1-data-folder', 4, async (facts) => {
    if (!dataBefore) throw new NotProven('there is no fingerprint from before the install')
    const changed = {}
    for (const [name, dir] of [['local', DATA_DIR], ['roaming', PROFILE_DIR]]) {
      facts[`${name}Files`] = Object.keys(dataBefore[name]).length
      changed[name] = differences(dataBefore[name], fingerprint(dir))
    }
    facts.changed = changed
    if (!Object.keys(dataBefore.local).some((file) => file.startsWith('pgdata'))) {
      throw new NotProven('there was no database before the install (see B)')
    }
    const count = changed.local.length + changed.roaming.length
    if (count) throw new Error(`${count} files of the data folders differ after the install`)
  })

  await step('D2-sign-in', 8, async (facts) => {
    if (!fs.existsSync(EXE)) throw new Error('Finora.exe is not there (see C-install-over)')
    try {
      await openApp(facts)
      facts.screen = await lib.waitForFirstHeading(page, 60_000)
      if (!identity) throw new NotProven('no person was registered before (see B3-data)')
      if (facts.screen !== 'login') throw new Error(`the first screen is ${facts.screen}, not sign-in`)
      await lib.loginOnPage(page, identity)
      const me = await call('GET', '/auth/me')
      facts.signedInAs = { username: me.username, displayName: me.displayName }
      if (me.username !== identity.username) throw new Error('another person is signed in')
      if (me.displayName !== identity.displayName) throw new Error('the name of the person changed')
    } finally {
      tryShot('D2-sign-in', facts)
      keepLogs()
    }
  })

  await step('D3-update-log', 3, async (facts) => {
    const lines = shellLog().slice(logBefore).split(/\r?\n/)
    facts.lines = lines.filter((line) => /STARTUP|BACKUP|WEB CACHE|API HEALTHY|OLD SHORTCUT/.test(line))
    facts.backups = listing(path.join(DATA_DIR, 'backups'))
    const text = facts.lines.join('\n')
    if (!text.includes(`API HEALTHY version=${NEW}`)) throw new Error(`the ${NEW} API did not report healthy`)
    if (!text.includes('WEB CACHE CLEARED verdict=upgrade')) throw new Error('the web cache was not cleared')
    if (!facts.backups?.some((entry) => entry.name.startsWith(`pgdata-${FROM}-`))) throw new Error('no backup of the old data')
    if (FROM !== '0.0.1') return
    facts.migrations = apiLog().slice(apiLogBefore).split(/\r?\n/).filter((line) => /Migrating schema|Successfully applied/.test(line))
    const missing = ['19', '20'].filter((v) => !facts.migrations.some((line) => line.includes(`to version "${v} `)))
    if (missing.length) throw new NotProven(`api.log does not show migration ${missing.join(' and ')}`)
  })

  await step('D4-records', 5, async (facts) => {
    needPage()
    if (!before) throw new NotProven('there are no saved answers from before (see B5-saved)')
    const after = await records(false)
    fs.writeFileSync(path.join(OUT, 'after.json'), JSON.stringify(after, null, 2))
    facts.sections = Object.keys(before)
    Object.assign(facts, upgradeComparison(before, after))
    const count = facts.lostOrChanged.length
    if (count) throw new Error(`${count} values lost or changed, listed in facts.lostOrChanged`)
  })

  await step('D5-shortcuts', 4, async (facts) => {
    facts.shortcuts = shortcuts()
    const finora = named(facts.shortcuts, 'finora')
    if (finora.length !== 1 || facts.shortcuts.length !== 1) {
      throw new Error(`expected one shortcut called Finora, found: ${facts.shortcuts.map((l) => l.name).join(', ') || 'none'}`)
    }
    const [link] = finora
    const icon = `${path.join(INSTALL_DIR, 'resources', 'icon.ico')},0`
    if (link.target.toLowerCase() !== EXE.toLowerCase()) throw new Error(`target is ${link.target}`)
    if (link.icon.toLowerCase() !== icon.toLowerCase()) throw new Error(`icon is ${link.icon}`)
    if (!link.appUserModelId) throw new NotProven('neither method read the AppUserModelID')
    if (link.appUserModelId !== APP_ID) throw new Error(`AppUserModelID is ${link.appUserModelId}`)
    if (FROM === '0.0.1' && !named(results['B4-alert-old'].facts.shortcuts ?? [], 'electron').length) {
      throw new NotProven('there was no "Electron" shortcut before, so its removal was not exercised')
    }
  })

  await step('D6-exe', 4, async (facts) => {
    Object.assign(facts, exeFacts('exe-icon-new.png'))
    exeFacts('icon-expected.png', path.join(SHELL, 'build', 'icon.ico'))
    const picture = (name) => (fs.existsSync(path.join(OUT, name)) ? fs.readFileSync(path.join(OUT, name)) : null)
    const [old, current, expected] = ['exe-icon-old.png', 'exe-icon-new.png', 'icon-expected.png'].map(picture)
    facts.iconSameAsPackedIco = Boolean(current && expected && current.equals(expected))
    facts.iconDiffersFromOld = Boolean(current && old && !current.equals(old))
    if (facts.productName !== 'Finora') throw new Error(`ProductName is ${facts.productName}`)
    if (!String(facts.productVersion).startsWith(NEW)) throw new Error(`version is ${facts.productVersion}`)
    if (!facts.iconSameAsPackedIco) throw new Error('the exe icon is not the packed one, or was not read')
    // 1.3.1 already has this icon; only 0.0.1 had another.
    if (FROM === '0.0.1' && !facts.iconDiffersFromOld) throw new Error('the exe icon is still the one of 0.0.1')
  })

  await step('D7-installed-entry', 3, async (facts) => {
    facts.entries = exeFacts('exe-icon-new.png').uninstallEntries
    if (facts.entries.length !== 1) throw new Error(`${facts.entries.length} installed entries of Finora`)
    if (facts.entries[0].version !== NEW) throw new Error(`the entry says ${facts.entries[0].version}`)
  })

  const notifications = (action, name) =>
    psJson('notifications.ps1', ['-Action', action, '-Prefix', path.join(OUT, name)], 3 * 60_000)

  await step('E1-do-not-disturb', 4, async (facts) => {
    Object.assign(facts, notifications('DndOff', 'E1-dnd'))
    if (!facts.found) throw new NotProven('no "do not disturb" switch was found: see the E1 pictures and facts')
    if (facts.after !== 'Off') throw new Error(`do not disturb is ${facts.after}`)
  })

  await step('E2-alert', 7, async (facts) => {
    needPage()
    facts.doNotDisturb = results['E1-do-not-disturb'].facts.after ?? 'not read'
    await causeAlert(facts, 'E2-toast')
    facts.centre = notifications('Look', 'E2-after').centre
    throw new NotProven(
      'the page created an alert; a script cannot tell whether Windows drew it. ' +
        'Proven only if it is visible in an E2-toast-*.png or E2-after-*.png picture.',
    )
  })

  await step('F-uninstall', 7, async (facts) => {
    await closeOpenApp(facts)
    keepLogs()
    const uninstaller = path.join(INSTALL_DIR, 'Uninstall Finora.exe')
    if (!fs.existsSync(uninstaller)) throw new Error('there is no uninstaller')
    const r = spawnSync(uninstaller, ['/S'], { timeout: 3 * 60_000 })
    facts.exitCode = r.status
    if (r.error) throw r.error
    // The uninstaller returns at once and goes on from a copy of itself.
    for (let i = 0; i < 90 && fs.existsSync(EXE); i++) await sleep(2000)
    await sleep(10_000)
    const links = shortcuts()
    facts.left = {
      installDir: listing(INSTALL_DIR),
      localData: listing(DATA_DIR),
      roamingData: listing(PROFILE_DIR),
      shortcuts: links,
      electronShortcut: named(links, 'electron').length > 0,
      uninstallEntries: exeFacts('exe-icon-new.png').uninstallEntries,
    }
    if (fs.existsSync(EXE)) throw new Error('Finora.exe is still there')
  })
}

if (CLEAN) {
  await windowRun({
    step,
    NotProven,
    OUT,
    call,
    sleep,
    psJson,
    tryShot,
    keepLogs,
    closeOpenApp,
    registerAndSeed,
    page: () => page,
    origin: () => lib.ORIGIN,
    homeHeading: (on) => lib.homeHeading(on),
    summary: () => Object.entries(results).map(([id, entry]) => ({ step: id, status: entry.status, reason: entry.reason })),
    installBuilt: async (facts) => {
      if (fs.existsSync(EXE)) throw new Error('Finora was already installed on this runner')
      install(BUILT, facts)
      Object.assign(facts, exeFacts('exe-icon-new.png'))
      facts.shortcuts = shortcuts()
      if (!facts.exists) throw new Error('Finora.exe is not there')
      if (!String(facts.productVersion).startsWith(NEW)) throw new Error(`version is ${facts.productVersion}`)
    },
  })
} else await (TASKBAR ? taskbarRun() : fullRun())

// A step that hit its limit may have left handles open. A failed step makes the job red.
process.exit(Object.values(results).some((entry) => entry.status === 'failed') ? 1 : 0)
