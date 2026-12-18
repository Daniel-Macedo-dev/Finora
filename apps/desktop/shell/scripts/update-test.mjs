// The whole local update test: install 0.0.1, use it, update to 0.0.2 through electron-updater,
// refuse a downgrade, reinstall 0.0.2, uninstall (data kept).
// Usage: node scripts/update-test.mjs --v1 <Finora-Setup-0.0.1.exe> --v2dir <dist/v0.0.2> [--force]
// Destructive for the per-user install and the Finora data dir: it refuses to run over existing ones.
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import {
  CDP_PORT, PORT, ROOT, closeApp, closeByExe, connectCdp, killStarted, killTree, launchApp,
  listProcesses, log, portListening, processesUnder, runMain, shot, sleep, waitForPage, waitUntil,
} from './lib.mjs'

delete process.env.FINORA_DESKTOP_DATA_DIR // the installed app always uses the default data dir
const FEED_PORT = 57801
const args = process.argv.slice(2)
const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined)
const v1 = arg('--v1') && path.resolve(arg('--v1'))
const v2dir = arg('--v2dir') && path.resolve(arg('--v2dir'))
if (!v1 || !v2dir || !fs.existsSync(v1) || !fs.existsSync(v2dir)) {
  console.error('usage: node scripts/update-test.mjs --v1 <Finora-Setup-0.0.1.exe> --v2dir <dist/v0.0.2> [--force]')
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

function startFeed(dirs) {
  const server = http.createServer(async (req, res) => {
    const name = decodeURIComponent(new URL(req.url, 'http://x').pathname.slice(1))
    const file = /^[\w.-]+$/.test(name) ? dirs.map((d) => path.join(d, name)).find((f) => fs.existsSync(f)) : null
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
function cleanup() {
  killStarted()
  for (const p of processesUnder(installDir)) killTree(p.pid) // by our own install path, not by image name
  feed?.close()
}

await runMain('update-test', async () => {
  process.once('exit', cleanup)
  if (!args.includes('--force') && (fs.existsSync(installDir) || fs.existsSync(path.join(data, 'pgdata')))) {
    throw new Error(`found an existing install or data (${installDir} / ${data}). Refusing; remove it or pass --force`)
  }
  if (await portListening(PORT) || await portListening(FEED_PORT)) throw new Error(`port ${PORT} or ${FEED_PORT} is already in use`)

  await step('feed server up', async () => {
    feed = await startFeed([v2dir, path.dirname(v1)])
  })

  await step('silent install 0.0.1', async () => {
    silentInstall(v1)
    if (!fs.existsSync(exe)) throw new Error(`${exe} missing after install`)
    log(`installed version: ${installedVersion()}`)
    await stopStrayApp()
  })

  await step('flow-pwa on 0.0.1', async () => {
    if (!runNode('flow-pwa.mjs', exe)) throw new Error('flow-pwa failed')
  })

  await step('update 0.0.1 -> 0.0.2 through electron-updater', async () => {
    const shellOffset = sizeOf(shellLog)
    const apiOffset = sizeOf(apiLog)
    if (/to version "?999/.test(tailFrom(apiLog, 0))) throw new Error('migration 999 applied before the update')
    const t0 = Date.now()
    launchApp(exe, { port: null, env: { FINORA_DEV_UPDATE_FEED: `http://127.0.0.1:${FEED_PORT}`, FINORA_DEV_UPDATE_AUTOACCEPT: '1' } })
    await waitUntil('UPDATE installing 0.0.2', () => /UPDATE installing 0\.0\.2/.test(tailFrom(shellLog, shellOffset)), { timeout: 240000, interval: 1000 })
    const tInstalling = Date.now()
    log(`update found, downloaded and handed to the installer after ${((tInstalling - t0) / 1000).toFixed(1)} s`)
    await waitUntil('the new app healthy', () => /API HEALTHY version=0\.0\.2/.test(tailFrom(shellLog, shellOffset)), { timeout: 420000, interval: 1000 })
    log(`update total ${((Date.now() - t0) / 1000).toFixed(1)} s (installer + backup + migration after handoff: ${((Date.now() - tInstalling) / 1000).toFixed(1)} s)`)
    const text = tailFrom(shellLog, shellOffset)
    const backup = /BACKUP OK (.+)/.exec(text)
    if (!backup || !/pgdata-0\.0\.1-/.test(backup[1])) throw new Error('no BACKUP OK pgdata-0.0.1-* line in shell.log')
    if (!fs.readdirSync(path.join(data, 'backups')).some((n) => /^pgdata-0\.0\.1-/.test(n))) throw new Error('backup folder missing')
    if (!/to version "?999/.test(tailFrom(apiLog, apiOffset))) throw new Error('api.log has no Flyway migration to version 999')
    if (installedVersion() !== '0.0.2') throw new Error(`installed version is ${installedVersion()}, expected 0.0.2`)
    log(`backup ${backup[1]}; flyway version 999 applied`)
    await closeByExe(exe)
  })

  await step('flow-relaunch on 0.0.2 (data, vault, service worker)', async () => {
    if (!runNode('flow-relaunch.mjs', exe)) throw new Error('flow-relaunch failed')
  })

  await step('downgrade refused (0.0.1 installer over 0.0.2)', async () => {
    silentInstall(v1)
    await stopStrayApp()
    const now = installedVersion()
    if (now !== '0.0.1') throw new Error(`the old installer left version ${now}; the in-app guard cannot be tested`)
    const app = launchApp(exe, { port: CDP_PORT })
    const browser = await connectCdp(CDP_PORT)
    const page = await waitForPage(browser, async (p) => p.url().startsWith('data:') && /mais antiga/.test(await p.textContent('body')), { timeout: 60000 })
    await shot(page, 'downgrade-refused')
    if (await portListening(PORT)) throw new Error(`port ${PORT} is listening: the API started`)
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
