'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'update-test.mjs')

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

function runUpdateTest({ local, roaming, v1, v2dir }) {
  const result = spawnSync(process.execPath, [SCRIPT, '--v1', v1, '--v2dir', v2dir], {
    env: { ...process.env, LOCALAPPDATA: local, APPDATA: roaming },
    encoding: 'utf8',
    timeout: 60000,
  })
  const output = `${result.stdout}${result.stderr}`
  assert.equal(result.error, undefined)
  assert.notEqual(result.status, 0, output)
  assert.doesNotMatch(output, /STEP /)
  assert.match(output, /Refusing/)
  return output
}

const remove = (dir) => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })

test('update-test refuses, before any step, when the updater cache still holds a download', () => {
  const profile = scratch()
  try {
    const pending = path.join(profile.local, 'finora-desktop-updater', 'pending')
    fs.mkdirSync(pending, { recursive: true })
    fs.writeFileSync(path.join(pending, 'leftover.txt'), 'dummy')

    const output = runUpdateTest(profile)
    assert.ok(output.includes(pending), output)
  } finally {
    remove(profile.dir)
  }
})

test('a refusal over an existing install leaves its running processes alone', { skip: process.platform !== 'win32' }, async () => {
  const profile = scratch()
  let sleeper = null
  let exited = null
  try {
    const installDir = path.join(profile.local, 'Programs', 'Finora')
    const exe = path.join(installDir, 'Finora.exe')
    fs.mkdirSync(installDir, { recursive: true })
    fs.copyFileSync(process.execPath, exe)
    sleeper = spawn(exe, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
    exited = once(sleeper, 'exit')
    await once(sleeper, 'spawn')

    const output = runUpdateTest(profile)
    assert.match(output, /existing install/)
    // spawnSync blocked the event loop: give a kill that happened meanwhile the time to be reported.
    await new Promise((resolve) => setTimeout(resolve, 1000))
    assert.deepEqual({ code: sleeper.exitCode, signal: sleeper.signalCode }, { code: null, signal: null }, output)
  } finally {
    if (sleeper && sleeper.pid && sleeper.exitCode === null && sleeper.signalCode === null) {
      sleeper.kill()
      await exited
    }
    remove(profile.dir)
  }
})
