'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { ORIGIN } = require('../src/config')
const { decideStartup } = require('../src/guard')
const messages = require('../src/messages')
const { readState, writeState } = require('../src/state')
const { withFreshWebCache } = require('../src/webCache')

const WEB_CACHE_ONLY = { origin: ORIGIN, storages: ['serviceworkers', 'cachestorage'] }

/** A data dir on disk: the saved state (none by default) and, unless told otherwise, a database. */
function dataDir(t, { savedState, database = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-webcache-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const data = { stateFile: path.join(dir, 'shell-state.json'), pgdata: path.join(dir, 'pgdata'), logsDir: path.join(dir, 'logs') }
  if (database) fs.mkdirSync(data.pgdata)
  if (savedState !== undefined) fs.writeFileSync(data.stateFile, savedState)
  return data
}

const ranBefore = (version) => JSON.stringify({ lastRunVersion: version })

/**
 * One start of `version` with the real guard and state file. What follows the gate stands for the
 * rest of main.js's start: the API (which creates the database), the saved version, the window.
 */
async function start(data, version, { failure } = {}) {
  const run = { steps: [], calls: [], lines: [], errorWindows: [] }
  const verdict = decideStartup(readState(data.stateFile).lastRunVersion, version)
  await withFreshWebCache(
    {
      verdict,
      pgdata: data.pgdata,
      logsDir: data.logsDir,
      origin: ORIGIN,
      clearStorageData: async (options) => {
        run.calls.push(options)
        run.steps.push('clearing')
        await new Promise((resolve) => setImmediate(resolve))
        if (failure) throw new Error(failure)
        run.steps.push('cleared')
      },
      log: (line) => run.lines.push(line),
      refuse: (line, text) => {
        run.lines.push(line)
        run.errorWindows.push(text)
      },
    },
    async () => {
      fs.mkdirSync(data.pgdata, { recursive: true })
      run.steps.push('api')
      writeState(data.stateFile, { lastRunVersion: version })
      run.steps.push('version written')
      run.steps.push('window')
    },
  )
  return run
}

const START = ['api', 'version written', 'window']

test('an upgrade clears the old web cache before the API, the saved version and the window', async (t) => {
  const run = await start(dataDir(t, { savedState: ranBefore('1.1.0') }), '1.2.0')
  assert.deepEqual(run.steps, ['clearing', 'cleared', ...START])
  assert.deepEqual(run.calls, [WEB_CACHE_ONLY])
  assert.equal(run.lines.filter((line) => line.startsWith('WEB CACHE CLEARED ')).length, 1)
  assert.deepEqual(run.errorWindows, [])
})

test('the same version clears nothing', async (t) => {
  const run = await start(dataDir(t, { savedState: ranBefore('1.2.0') }), '1.2.0')
  assert.deepEqual(run.calls, [])
  assert.deepEqual(run.steps, START)
  assert.deepEqual(run.lines, [])
})

test('a true first run, with no database yet, clears nothing', async (t) => {
  const run = await start(dataDir(t, { database: false }), '1.2.0')
  assert.deepEqual(run.calls, [])
  assert.deepEqual(run.steps, START)
})

test('a first run over an existing database (state file missing or damaged) clears', async (t) => {
  for (const savedState of [undefined, '{"lastRunVer', '{}', ranBefore('not a version')]) {
    const run = await start(dataDir(t, { savedState }), '1.2.0')
    assert.deepEqual(run.steps, ['clearing', 'cleared', ...START], `saved state: ${savedState}`)
  }
})

test('a saved state that cannot be read is an error, never a first run', (t) => {
  const { stateFile } = dataDir(t, { savedState: ranBefore('1.1.0') })
  let waited = 0
  const clock = { now: () => waited, sleep: (ms) => (waited += ms) && undefined }
  const readFileSync = () => {
    throw Object.assign(new Error('busy'), { code: 'EBUSY' })
  }
  assert.throws(() => readState(stateFile, { clock, readFileSync }), { code: 'EBUSY' })
  assert.equal(waited, 10_000)
  assert.deepEqual(readState(`${stateFile}.none`, { clock }), {})
  assert.equal(waited, 10_000, 'a missing file is not waited for')
})

test('only the service workers and Cache Storage of the app origin are ever named', async (t) => {
  const calls = []
  for (const [savedState, database] of [[ranBefore('1.1.0'), true], [ranBefore('1.1.0'), false], [undefined, true]]) {
    calls.push(...(await start(dataDir(t, { savedState, database }), '1.2.0')).calls)
  }
  // Never IndexedDB, localStorage or cookies: the offline copy and the queued changes live there.
  assert.deepEqual(calls, [WEB_CACHE_ONLY, WEB_CACHE_ONLY, WEB_CACHE_ONLY])
})

test('when clearing fails: logged, error window, no API, version not written, and the next start clears again', async (t) => {
  const data = dataDir(t, { savedState: ranBefore('1.1.0') })
  const failed = await start(data, '1.2.0', { failure: 'storage is locked' })
  assert.deepEqual(failed.steps, ['clearing'])
  assert.deepEqual(failed.lines, ['WEB CACHE CLEAR FAILED storage is locked'])
  assert.deepEqual(failed.errorWindows, [messages.webCacheFailed(data.logsDir)])
  assert.match(failed.errorWindows[0], /Feche.*abra o Finora de novo/)
  assert.ok(failed.errorWindows[0].includes(data.logsDir))
  assert.equal(readState(data.stateFile).lastRunVersion, '1.1.0')

  const next = await start(data, '1.2.0')
  assert.deepEqual(next.steps, ['clearing', 'cleared', ...START])
  assert.equal(readState(data.stateFile).lastRunVersion, '1.2.0')
})
