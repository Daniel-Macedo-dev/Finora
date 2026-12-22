'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const { pathToFileURL } = require('node:url')

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'update-test.mjs')
const MEASURE = path.resolve(__dirname, '..', 'scripts', 'measure.mjs')
const LIB = path.resolve(__dirname, '..', 'scripts', 'lib.mjs')
const FEED_PORT = 57801 // the one update-test.mjs serves its feed on
const windowsOnly = { skip: process.platform !== 'win32' }

/** A temp profile (LOCALAPPDATA, APPDATA) and dummy installers. The real profile is never used. */
function scratch() {
  // The long form of the path: a process is matched to the install dir by its executable path.
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'finora-guard-test-')))
  const local = path.join(dir, 'local')
  const roaming = path.join(dir, 'roaming')
  const v1 = path.join(dir, 'Finora-Setup-0.0.1.exe')
  const v2dir = path.join(dir, 'v2')
  for (const folder of [local, roaming, v2dir]) fs.mkdirSync(folder, { recursive: true })
  // Text files, not installers: nothing here can be executed.
  for (const file of [v1, path.join(v2dir, 'Finora-Setup-0.0.2.exe')]) fs.writeFileSync(file, 'dummy')
  return { dir, local, roaming, v1, v2dir }
}

/** Runs a node script inside the temp profile; it must end non-zero. */
function runFailing({ local, roaming }, ...args) {
  const env = { ...process.env, LOCALAPPDATA: local, APPDATA: roaming }
  delete env.FINORA_DESKTOP_DATA_DIR // it would point the script away from the temp profile
  const result = spawnSync(process.execPath, args, { env, encoding: 'utf8', timeout: 60000 })
  const output = `${result.stdout}${result.stderr}`
  assert.equal(result.error, undefined)
  assert.notEqual(result.status, 0, output)
  return output
}

/** Runs update-test without --force; it must refuse before its first step. */
function runUpdateTest(profile) {
  const output = runFailing(profile, SCRIPT, '--v1', profile.v1, '--v2dir', profile.v2dir)
  assert.doesNotMatch(output, /STEP /)
  return output
}

/** runMain's failure path (`FAIL update-test`) kills the PostgreSQL of the data dir: no refusal may take it. */
const assertOutsideRunMain = (output) => assert.doesNotMatch(output, /FAIL update-test/)

const remove = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })

function leaveDownload({ local }) {
  const pending = path.join(local, 'finora-desktop-updater', 'pending')
  fs.mkdirSync(pending, { recursive: true })
  fs.writeFileSync(path.join(pending, 'leftover.txt'), 'dummy')
  return pending
}

/** A copy of node under another name, doing nothing until it is killed. */
async function startSleeper(exe) {
  fs.mkdirSync(path.dirname(exe), { recursive: true })
  fs.copyFileSync(process.execPath, exe)
  const child = spawn(exe, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
  const exited = once(child, 'exit')
  await once(child, 'spawn')
  return { child, exited }
}

const isRunning = ({ child }) => child.exitCode === null && child.signalCode === null

async function stopSleeper(sleeper) {
  if (!sleeper || !isRunning(sleeper)) return
  sleeper.child.kill()
  await sleeper.exited
}

async function assertStillRunning(sleeper, output) {
  // spawnSync blocked the event loop: give a kill that happened meanwhile the time to be reported.
  await new Promise((resolve) => setTimeout(resolve, 1000))
  assert.ok(isRunning(sleeper), `the process was killed by a run that started nothing:\n${output}`)
}

/** Existing data whose postmaster.pid names a live process called postgres.exe. */
async function startFakePostgres({ dir, local }) {
  const sleeper = await startSleeper(path.join(dir, 'fake', 'postgres.exe'))
  const pgdata = path.join(local, 'Finora', 'pgdata')
  fs.mkdirSync(pgdata, { recursive: true })
  fs.writeFileSync(path.join(pgdata, 'postmaster.pid'), `${sleeper.child.pid}\n`)
  return sleeper
}

test('update-test refuses, before any step, when the updater cache still holds a download', () => {
  const profile = scratch()
  try {
    const pending = leaveDownload(profile)
    const output = runUpdateTest(profile)
    assert.match(output, /Refusing/)
    assert.ok(output.includes(pending), output)
    assertOutsideRunMain(output)
  } finally {
    remove(profile.dir)
  }
})

test('update-test refuses a busy port without going through its failure path', async () => {
  const profile = scratch()
  const blocker = net.createServer()
  try {
    await new Promise((resolve, reject) => {
      // Already taken by someone else: the script has to refuse all the same.
      blocker.once('error', (error) => (error.code === 'EADDRINUSE' ? resolve() : reject(error)))
      blocker.listen(FEED_PORT, '127.0.0.1', resolve)
    })
    const output = runUpdateTest(profile)
    assert.match(output, /already in use/)
    assertOutsideRunMain(output)
  } finally {
    blocker.close()
    remove(profile.dir)
  }
})

test('a refusal over an existing install leaves its running processes alone', windowsOnly, async () => {
  const profile = scratch()
  let app = null
  try {
    app = await startSleeper(path.join(profile.local, 'Programs', 'Finora', 'Finora.exe'))
    const output = runUpdateTest(profile)
    assert.match(output, /Refusing/)
    await assertStillRunning(app, output)
    assertOutsideRunMain(output)
  } finally {
    await stopSleeper(app)
    remove(profile.dir)
  }
})

test('a refusal over existing data leaves its PostgreSQL running', windowsOnly, async () => {
  const profile = scratch()
  let postgres = null
  try {
    postgres = await startFakePostgres(profile)
    const output = runUpdateTest(profile)
    assert.match(output, /Refusing/)
    await assertStillRunning(postgres, output)
    assertOutsideRunMain(output)
  } finally {
    await stopSleeper(postgres)
    remove(profile.dir)
  }
})

test('a script that fails before it launched anything leaves the PostgreSQL running', windowsOnly, async () => {
  const profile = scratch()
  let postgres = null
  try {
    postgres = await startFakePostgres(profile)
    const output = runFailing(profile, MEASURE) // no Finora.exe path: it fails before any launch
    assert.match(output, /pass the path of Finora\.exe/)
    await assertStillRunning(postgres, output)
  } finally {
    await stopSleeper(postgres)
    remove(profile.dir)
  }
})

test('a run that launched the app and then failed still stops the PostgreSQL', windowsOnly, async () => {
  const profile = scratch()
  let postgres = null
  try {
    postgres = await startFakePostgres(profile)
    const script = path.join(profile.dir, 'launch-then-fail.mjs')
    fs.writeFileSync(
      script,
      `import { launchApp, runMain } from ${JSON.stringify(pathToFileURL(LIB).href)}
await runMain('guard-test', async () => {
  launchApp(process.execPath, { port: null })
  throw new Error('failed after the launch')
})
`,
    )
    const output = runFailing(profile, script)
    assert.match(output, /failed after the launch/)
    await new Promise((resolve) => setTimeout(resolve, 1000))
    assert.equal(isRunning(postgres), false, output)
  } finally {
    await stopSleeper(postgres)
    remove(profile.dir)
  }
})

// postmaster.pid lives in pgdata, so here the existing-data check is the one that answers.
test('with a download left in the updater cache too, the PostgreSQL stays running', windowsOnly, async () => {
  const profile = scratch()
  let postgres = null
  try {
    leaveDownload(profile)
    postgres = await startFakePostgres(profile)
    const output = runUpdateTest(profile)
    assert.match(output, /Refusing/)
    await assertStillRunning(postgres, output)
    assertOutsideRunMain(output)
  } finally {
    await stopSleeper(postgres)
    remove(profile.dir)
  }
})
