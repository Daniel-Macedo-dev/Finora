// The whole local update test: install 0.0.1, use it, then
//   - refuse five bad updates (no .sig, tampered installer with a recomputed latest.yml hash,
//     wrong key, replay of an old signed build as a newer version, a K1-signed update against the
//     packaged default key list) and stay on 0.0.1 with the data intact;
//   - update to 0.0.2 through electron-updater with an installer signed by test key K1;
//   - refuse a downgrade, reinstall 0.0.2, uninstall (data kept).
// Usage: node scripts/update-test.mjs [--v1 <Finora-Setup-0.0.1.exe>] [--v2dir <dist/v0.0.2>] [--force]
//        (defaults: dist/v0.0.1/Finora-Setup-0.0.1.exe and dist/v0.0.2, relative to apps/desktop/shell)
// Test keys exist in memory only: nothing private is written to disk or printed.
// Destructive for the per-user install and the Finora data dir: it refuses to run over existing ones,
// or over a download left in the updater cache.
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import {
  CDP_PORT, LISTEN_PORT, ROOT, closeApp, closeByExe, connectCdp, hasStaleMark, hasStarted, isMainProcess, killStarted,
  killTree, launchApp, listProcesses, log, markPrecachedPage, markStarted, portListening, processesUnder, pwaFacts, runMain,
  shot, sleep, waitForFirstHeading, waitForMain, waitForPage, waitUntil,
} from './lib.mjs'
import { signUpdate } from './sign-update.mjs'
import { UI } from './ui-texts.mjs'

delete process.env.FINORA_DESKTOP_DATA_DIR // the installed app always uses the default data dir
delete process.env.FINORA_DEV_UPDATE_PUBLIC_KEYS // only the scenarios below may inject test keys
const FEED_PORT = 57801
const FEED_URL = `http://127.0.0.1:${FEED_PORT}`
const args = process.argv.slice(2)
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
// Given paths are relative to the current directory (as before); the defaults sit in the shell folder.
const v1 = arg('--v1') ? path.resolve(arg('--v1')) : path.join(ROOT, 'dist', 'v0.0.1', 'Finora-Setup-0.0.1.exe')
const v2dir = arg('--v2dir') ? path.resolve(arg('--v2dir')) : path.join(ROOT, 'dist', 'v0.0.2')
if (!fs.existsSync(v1) || !fs.existsSync(v2dir)) {
  console.error('usage: node scripts/update-test.mjs [--v1 <Finora-Setup-0.0.1.exe>] [--v2dir <dist/v0.0.2>] [--force]')
  console.error(`  not found: ${[v1, v2dir].filter((p) => !fs.existsSync(p)).join(', ')}  (build them first: npm --prefix apps/desktop/shell run dist)`)
  process.exit(2)
}
const v2 = path.join(v2dir, fs.readdirSync(v2dir).find((n) => /^Finora-Setup-.*\.exe$/.test(n)) ?? 'missing')

const local = process.env.LOCALAPPDATA
const installDir = path.join(local, 'Programs', 'Finora')
const exe = path.join(installDir, 'Finora.exe')
const uninstaller = path.join(installDir, 'Uninstall Finora.exe')
const data = path.join(local, 'Finora')
const userData = path.join(process.env.APPDATA, 'Finora')
const shellLog = path.join(data, 'logs', 'shell.log')
const apiLog = path.join(data, 'logs', 'api.log')
const here = import.meta.dirname

/* ---------- feed server (latest.yml, installer, blockmaps; Range incl. multipart) ---------- */

// What the feed serves now; each scenario sets it. `dirs`: searched in order. `aliases`: a served
// name that is really another file. `blocked`: names that answer 404 whatever is on disk.
const feedState = { dirs: [], aliases: {}, blocked: new Set() }

function startFeed() {
  const server = http.createServer(async (req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname.slice(1))
    const { dirs, aliases, blocked } = feedState
    const file = !/^[\w.-]+$/.test(name) || blocked.has(name)
      ? null
      : aliases[name] ?? dirs.map((d) => path.join(d, name)).find((f) => fs.existsSync(f))
    log(`FEED ${req.method} ${req.url} range=${req.headers.range ?? '-'} -> ${file ? 'found' : '404'}`)
    if (!file) return res.writeHead(404).end()
    const size = fs.statSync(file).size
    const type = name.endsWith('.yml') ? 'text/yaml' : 'application/octet-stream'
    const spec = /^bytes=(.+)$/.exec(req.headers.range ?? '')
    if (!spec) {
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes' })
      return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res)
    }
    const ranges = spec[1].split(',').map((part) => {
      const [a, b] = part.trim().split('-')
      const start = a === '' ? size - Number(b) : Number(a)
      return [start, b === '' || a === '' ? size - 1 : Math.min(Number(b), size - 1)]
    })
    const piece = ([s, e]) => fs.createReadStream(file, { start: s, end: e })
    if (ranges.length === 1) {
      const [s, e] = ranges[0]
      res.writeHead(206, { 'Content-Type': type, 'Content-Length': e - s + 1, 'Content-Range': `bytes ${s}-${e}/${size}`, 'Accept-Ranges': 'bytes' })
      return piece(ranges[0]).pipe(res)
    }
    const boundary = 'finora-boundary'
    const heads = ranges.map(([s, e]) => `--${boundary}\r\nContent-Type: ${type}\r\nContent-Range: bytes ${s}-${e}/${size}\r\n\r\n`)
    const tail = `--${boundary}--\r\n`
    const length = ranges.reduce((t, [s, e], i) => t + heads[i].length + (e - s + 1) + 2, 0) + tail.length
    res.writeHead(206, { 'Content-Type': `multipart/byteranges; boundary=${boundary}`, 'Content-Length': length, 'Accept-Ranges': 'bytes' })
    for (const [i, r] of ranges.entries()) {
      res.write(heads[i])
      await new Promise((resolve) => piece(r).on('end', resolve).pipe(res, { end: false }))
      res.write('\r\n')
    }
    res.end(tail)
  })
  return new Promise((resolve, reject) => server.once('error', reject).listen(FEED_PORT, '127.0.0.1', () => resolve(server)))
}

/* ---------- helpers ---------- */

const runNode = (script, ...rest) =>
  spawnSync(process.execPath, [path.join(here, script), ...rest], { stdio: 'inherit', cwd: ROOT }).status === 0

function installedVersion() {
  const script =
    "Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*' -ErrorAction SilentlyContinue | " +
    "Where-Object { $_.DisplayName -like 'Finora*' } | ForEach-Object { $_.DisplayVersion }"
  const out = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { encoding: 'utf8' }).stdout
  return out.trim().split(/\r?\n/).filter(Boolean).pop() ?? null
}

function silentInstall(installer) {
  markStarted() // before the installer runs: even a failed one may leave the app running
  const result = spawnSync(installer, ['/S'], { stdio: 'ignore' })
  if (result.status !== 0) throw new Error(`${path.basename(installer)} /S exited with ${result.status}`)
}

const tailFrom = (file, offset) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').slice(offset) : '')
const sizeOf = (file) => (fs.existsSync(file) ? fs.statSync(file).size : 0)

async function stopStrayApp() {
  if (listProcesses().some((p) => p.path.toLowerCase() === exe.toLowerCase())) {
    log('WARN an app instance is running (the installer started it): closing it')
    await closeByExe(exe)
  }
}

let stepNo = 0
async function step(what, fn) {
  const t0 = Date.now()
  await fn()
  stepNo += 1
  log(`STEP ${stepNo} OK ${what} ${((Date.now() - t0) / 1000).toFixed(1)}`)
}

/* ---------- the test ---------- */

let feed = null
let work = null // temp folder with the signatures and the doctored feed files (no private key in it)
function cleanup() {
  killStarted()
  // by our own install path, not by image name; with --force, what runs there before our install is not ours
  if (hasStarted()) for (const p of processesUnder(installDir)) killTree(p.pid)
  feed?.close()
  if (work) fs.rmSync(work, { recursive: true, force: true })
}

/* ---------- update signing material (test keys K1 and K2, in memory only) ---------- */

function makeKey() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }
}

/** FINORA_DEV_UPDATE_PUBLIC_KEYS for the app under test (PEMs on one line, literal \n). */
const injectKeys = (...keys) => ({
  FINORA_DEV_UPDATE_PUBLIC_KEYS: keys.map((key) => key.publicPem.trim().replace(/\r?\n/g, '\\n')).join('\\n'),
})

function sha512File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512')
    fs.createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('base64')))
  })
}

/** Folders the updater caches downloads in (%LOCALAPPDATA%\<name>-updater\pending): installers still there. */
function leftoverInstallers() {
  const found = []
  for (const name of fs.readdirSync(local)) {
    if (name.toLowerCase() !== 'finora-desktop-updater') continue // only this app's cache (updaterCacheDirName)
    const pending = path.join(local, name, 'pending')
    if (fs.existsSync(pending)) for (const file of fs.readdirSync(pending)) if (/\.exe$/i.test(file)) found.push(path.join(pending, file))
  }
  return found
}

const SIG_NAME = `${path.basename(v2)}.sig`
let scenarios = null // built after the 0.0.1 install: { K1, K2, happy, nosig, tampered, wrongKey, replay, defaultKeys }

async function buildScenarios() {
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-update-test-'))
  const K1 = makeKey()
  const K2 = makeKey()
  const baseDirs = [v2dir, path.dirname(v1)]
  const dirFor = (name) => {
    const dir = path.join(work, name)
    fs.mkdirSync(dir, { recursive: true })
    return dir
  }
  const sigDir = (name, key) => {
    const dir = dirFor(name)
    signUpdate({ installerPath: v2, version: '0.0.2', privateKeyPem: key.privatePem, sigPath: path.join(dir, SIG_NAME) })
    return dir
  }

  // Happy path and "packaged default": 0.0.2 signed by K1 (valid), the original latest.yml and blockmaps.
  const k1Dir = sigDir('signed-k1', K1)
  const k2Dir = sigDir('signed-k2', K2)

  // Tampered: one flipped byte in a copy of the installer, latest.yml's sha512 recomputed so that
  // electron-updater's own check passes, the signature still the one over the original file.
  const tamperDir = sigDir('tampered', K1)
  const tamperedExe = path.join(tamperDir, path.basename(v2))
  fs.copyFileSync(v2, tamperedExe)
  const fd = fs.openSync(tamperedExe, 'r+')
  const at = Math.floor(fs.fstatSync(fd).size / 2)
  const one = Buffer.alloc(1)
  fs.readSync(fd, one, 0, 1, at)
  one[0] ^= 0xff
  fs.writeSync(fd, one, 0, 1, at)
  fs.closeSync(fd)
  const tamperedHash = await sha512File(tamperedExe)
  if (tamperedHash === (await sha512File(v2))) throw new Error('the tampered copy has the same hash as the original')
  const originalYml = fs.readFileSync(path.join(v2dir, 'latest.yml'), 'utf8')
  fs.writeFileSync(path.join(tamperDir, 'latest.yml'), originalYml.replace(/sha512: \S+/g, `sha512: ${tamperedHash}`))
  // no blockmap beside it: the differential download fails and electron-updater falls back to the full file

  // Replay: the old 0.0.1 installer, validly signed by K1 for 0.0.1, offered as 0.0.3.
  const replayDir = dirFor('replay')
  const oldName = path.basename(v1)
  const replayName = path.basename(v2).replace('0.0.2', '0.0.3')
  signUpdate({ installerPath: v1, version: '0.0.1', privateKeyPem: K1.privatePem, sigPath: path.join(replayDir, `${replayName}.sig`) })
  const replayYml = originalYml
    .replace(/^version: .*$/m, 'version: 0.0.3')
    .split(path.basename(v2)).join(replayName)
    .replace(/sha512: \S+/g, `sha512: ${await sha512File(v1)}`)
    .replace(/size: \d+/g, `size: ${fs.statSync(v1).size}`)
  fs.writeFileSync(path.join(replayDir, 'latest.yml'), replayYml)
  log(`SCENARIOS built in ${work} (${oldName} replayed as ${replayName}; keys K1 and K2 live in memory only)`)

  scenarios = {
    K1,
    K2,
    happy: { dirs: [k1Dir, ...baseDirs], env: injectKeys(K1) },
    nosig: { dirs: baseDirs, blocked: [SIG_NAME], env: injectKeys(K1), reason: /signature download failed: HTTP 404/, noDownload: true },
    tampered: { dirs: [tamperDir], env: injectKeys(K1), reason: /signature does not match/ },
    wrongKey: { dirs: [k2Dir, ...baseDirs], env: injectKeys(K1), reason: /signature does not match/ },
    replay: { dirs: [replayDir], aliases: { [replayName]: v1 }, env: injectKeys(K1), reason: /signature does not match/ },
    // The installed app's own key list: a K1-signed update, K1 not injected.
    defaultKeys: { dirs: [k1Dir, ...baseDirs], env: {}, reason: /signature does not match/ },
  }
}

/**
 * Launches the installed 0.0.1 against a bad update and checks the fail-closed outcome: an
 * `update refused:` line (once), no install, the app still up, version still 0.0.1, nothing left in
 * the updater cache. The feed is checked once per launch (8 s after the window), so a second
 * refusal line would mean a retry loop.
 */
async function expectRefused(title, scenario) {
  await step(`update refused: ${title}`, async () => {
    Object.assign(feedState, { dirs: scenario.dirs, aliases: scenario.aliases ?? {}, blocked: new Set(scenario.blocked ?? []) })
    const shellOffset = sizeOf(shellLog)
    launchApp(exe, {
      port: null,
      env: { FINORA_DEV_UPDATE_FEED: FEED_URL, FINORA_DEV_UPDATE_AUTOACCEPT: '1', ...scenario.env },
    })
    await waitUntil('an `update refused:` line', () => /update refused: /.test(tailFrom(shellLog, shellOffset)), { timeout: 300000, interval: 1000 })
    await sleep(10000) // a retry loop, a late install or a crash would show up here
    const text = tailFrom(shellLog, shellOffset)
    const refusals = text.split(/\r?\n/).filter((line) => /update refused: /.test(line))
    if (refusals.length !== 1) throw new Error(`expected exactly one refusal line, got ${refusals.length}:\n${refusals.join('\n')}`)
    const reason = /update refused: (.*)$/.exec(refusals[0])[1]
    if (scenario.reason && !scenario.reason.test(reason)) throw new Error(`refused for the wrong reason: ${reason}`)
    if (/UPDATE installing/.test(text)) throw new Error('the app handed a refused update to the installer')
    if (scenario.noDownload && /UPDATE downloaded|UPDATE progress/.test(text)) throw new Error('the update was downloaded although it had no signature')
    if (!listProcesses().some((p) => isMainProcess(p, exe))) throw new Error('the app is gone after the refusal: it must keep running')
    await closeByExe(exe)
    if (installedVersion() !== '0.0.1') throw new Error(`installed version is ${installedVersion()}, expected 0.0.1`)
    const left = leftoverInstallers()
    if (left.length > 0) throw new Error(`the refused download is still in the updater cache: ${left.join(', ')}`)
    log(`REFUSED ${title}: ${refusals[0].trim()}`)
  })
}

// Refusals stay outside runMain: its failure path kills the PostgreSQL of the data dir.
function refuse(message) {
  console.error(message)
  process.exit(1)
}
const pending = path.join(local, 'finora-desktop-updater', 'pending')
if (!args.includes('--force') && (fs.existsSync(installDir) || fs.existsSync(path.join(data, 'pgdata')))) {
  refuse(`found an existing install or data (${installDir} / ${data}). Refusing; remove it or pass --force`)
}
if (!args.includes('--force') && fs.existsSync(pending) && fs.readdirSync(pending).length > 0) {
  refuse(`found a downloaded update in ${pending}. Refusing; remove it or pass --force`)
}
if (await portListening(LISTEN_PORT) || await portListening(FEED_PORT)) refuse(`port ${LISTEN_PORT} or ${FEED_PORT} is already in use`)

await runMain('update-test', async () => {
  process.once('exit', cleanup)

  await step('feed server up', async () => {
    feed = await startFeed()
  })

  await step('silent install 0.0.1', async () => {
    silentInstall(v1)
    if (!fs.existsSync(exe)) throw new Error(`${exe} missing after install`)
    log(`installed version: ${installedVersion()}`)
    await stopStrayApp()
    // The second gate (verifyUpdateCodeSignature) only runs when app-update.yml names a publisher.
    const appUpdate = path.join(installDir, 'resources', 'app-update.yml')
    const yml = fs.existsSync(appUpdate) ? fs.readFileSync(appUpdate, 'utf8') : ''
    log(`APP-UPDATE.YML publisherName ${/^publisherName:/m.test(yml) ? 'PRESENT' : 'ABSENT'}: ${yml.split(/\r?\n/).filter((l) => /^(publisherName|url|provider)/.test(l)).join(' | ')}`)
  })

  await step('flow-pwa on 0.0.1', async () => {
    if (!runNode('flow-pwa.mjs', exe)) throw new Error('flow-pwa failed')
  })

  await step('update signing material (K1, K2 in memory; tampered, replayed and signed feeds)', buildScenarios)

  // Bad updates first, from the fresh 0.0.1 install: every one must leave 0.0.1 and its data alone.
  await expectRefused('no .sig (404): refused before any download', scenarios.nosig)
  await expectRefused('tampered installer, latest.yml sha512 recomputed', scenarios.tampered)
  await expectRefused('signed by another key (K2)', scenarios.wrongKey)
  await expectRefused('replay: old signed 0.0.1 installer offered as 0.0.3', scenarios.replay)
  await expectRefused('K1-signed, no key injection (packaged default key list)', scenarios.defaultKeys)

  await step('flow-relaunch on 0.0.1 after the refusals (data, vault, service worker)', async () => {
    if (!runNode('flow-relaunch.mjs', exe)) throw new Error('flow-relaunch failed: data not intact after the refused updates')
  })

  await step('mark the page cached by 0.0.1 and see the service worker serve it', async () => {
    const app = launchApp(exe)
    const browser = await connectCdp(app.port)
    const page = await waitForMain(browser)
    await waitForFirstHeading(page)
    await waitUntil('an activated service worker', async () => (await pwaFacts(page)).state === 'activated', { interval: 1000 })
    const marked = await markPrecachedPage(page)
    if (marked !== 1) throw new Error(`expected one precached index.html, marked ${marked}`)
    await page.reload()
    await waitForFirstHeading(page)
    if (!(await hasStaleMark(page))) throw new Error('the service worker did not serve the marked page')
    await closeApp(app, browser)
  })

  await step('update 0.0.1 -> 0.0.2 through electron-updater (signed with K1)', async () => {
    Object.assign(feedState, { dirs: scenarios.happy.dirs, aliases: {}, blocked: new Set() })
    const shellOffset = sizeOf(shellLog)
    const apiOffset = sizeOf(apiLog)
    if (/to version "?999/.test(tailFrom(apiLog, 0))) throw new Error('migration 999 applied before the update')
    const t0 = Date.now()
    launchApp(exe, { port: null, env: { FINORA_DEV_UPDATE_FEED: FEED_URL, FINORA_DEV_UPDATE_AUTOACCEPT: '1', ...scenarios.happy.env } })
    await waitUntil('UPDATE installing 0.0.2', () => /UPDATE installing 0\.0\.2/.test(tailFrom(shellLog, shellOffset)), { timeout: 240000, interval: 1000 })
    const tInstalling = Date.now()
    log(`update found, downloaded, verified and handed to the installer after ${((tInstalling - t0) / 1000).toFixed(1)} s`)
    await waitUntil('the new app healthy', () => /API HEALTHY version=0\.0\.2/.test(tailFrom(shellLog, shellOffset)), { timeout: 420000, interval: 1000 })
    log(`update total ${((Date.now() - t0) / 1000).toFixed(1)} s (installer + backup + migration after handoff: ${((Date.now() - tInstalling) / 1000).toFixed(1)} s)`)
    const text = tailFrom(shellLog, shellOffset)
    if (/update refused: /.test(text)) throw new Error('the signed update was refused')
    if (!/WEB CACHE CLEARED /.test(text)) throw new Error('no WEB CACHE CLEARED line in shell.log after the update')
    const backup = /BACKUP OK (.+)/.exec(text)
    if (!backup || !/pgdata-0\.0\.1-/.test(backup[1])) throw new Error('no BACKUP OK pgdata-0.0.1-* line in shell.log')
    if (!fs.readdirSync(path.join(data, 'backups')).some((n) => /^pgdata-0\.0\.1-/.test(n))) throw new Error('backup folder missing')
    if (!/to version "?999/.test(tailFrom(apiLog, apiOffset))) throw new Error('api.log has no Flyway migration to version 999')
    if (installedVersion() !== '0.0.2') throw new Error(`installed version is ${installedVersion()}, expected 0.0.2`)
    log(`backup ${backup[1]}; flyway version 999 applied`)
    await closeByExe(exe)
  })

  await step('flow-relaunch on 0.0.2 (new page, data, vault, service worker)', async () => {
    if (!runNode('flow-relaunch.mjs', exe, '--fresh-page')) throw new Error('flow-relaunch failed')
  })

  await step('downgrade refused (0.0.1 installer over 0.0.2)', async () => {
    silentInstall(v1)
    await stopStrayApp()
    const now = installedVersion()
    if (now !== '0.0.1') throw new Error(`the old installer left version ${now}; the in-app guard cannot be tested`)
    const app = launchApp(exe, { port: CDP_PORT })
    const browser = await connectCdp(CDP_PORT)
    const page = await waitForPage(browser, async (p) => p.url().startsWith('data:') && (await p.textContent('body')).includes(UI.downgradeNotice.text), { timeout: 60000 })
    await shot(page, 'downgrade-refused')
    if (await portListening(LISTEN_PORT)) throw new Error(`port ${LISTEN_PORT} is listening: the API started`)
    if (processesUnder(installDir).some((p) => /^FinoraApi/i.test(p.name))) throw new Error('an API process is running')
    const state = JSON.parse(fs.readFileSync(path.join(data, 'shell-state.json'), 'utf8'))
    if (state.lastRunVersion !== '0.0.2') throw new Error(`state changed to ${state.lastRunVersion}`)
    log('DOWNGRADE REFUSED window seen, no API, state untouched')
    await closeApp(app, browser)
    silentInstall(v2)
    await stopStrayApp()
    if (installedVersion() !== '0.0.2') throw new Error('reinstall of 0.0.2 failed')
    if (!runNode('flow-relaunch.mjs', exe)) throw new Error('data not intact after the reinstall')
  })

  await step('silent uninstall keeps the data', async () => {
    await stopStrayApp()
    spawn(uninstaller, ['/S'], { stdio: 'ignore', detached: true }).unref()
    await waitUntil('the install dir to disappear', () => !fs.existsSync(installDir), { timeout: 120000, interval: 1000 })
    for (const kept of [path.join(data, 'pgdata'), userData]) if (!fs.existsSync(kept)) throw new Error(`data removed: ${kept}`)
    log(`install dir gone; kept ${path.join(data, 'pgdata')} and ${userData}`)
    await sleep(500)
  })

  log('UPDATE TEST OK')
  feed.close()
})
