'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const childProcess = require('node:child_process')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')

test('the API is started to listen on 27431 and told that the origin port is 57431', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-supervisor-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'FinoraApi.exe'), '')

  const spawned = []
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    spawned.push({ file, args, options })
    return Object.assign(new EventEmitter(), { pid: 4242 })
  })
  // Loaded after the mock: the module takes spawn when it is required.
  delete require.cache[require.resolve('../src/supervisor')]
  const { ApiSupervisor } = require('../src/supervisor')

  new ApiSupervisor({
    imageDir: dir,
    paths: { dataDir: dir, logsDir: path.join(dir, 'logs'), apiLog: path.join(dir, 'logs', 'api.log') },
    token: 'token',
    log: () => {},
  }).start()

  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].options.env.FINORA_DESKTOP_PORT, '27431')
  assert.equal(spawned[0].options.env.FINORA_DESKTOP_ORIGIN_PORT, '57431')
})

test('an API that already ended has its postgres stopped once the data lock is free', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-supervisor-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'epg-lock'), '')
  fs.writeFileSync(path.join(dir, 'postmaster.pid'), '5555\n')

  // Every Windows call is replaced: no real process is listed or killed.
  const killed = []
  let alive = true
  t.mock.method(childProcess, 'spawnSync', (file, args) => {
    const tool = path.basename(file).toLowerCase()
    if (tool === 'tasklist.exe') return { status: 0, stdout: '"postgres.exe","5555","Console","1","1 K"\r\n' }
    if (tool === 'powershell.exe') return { status: 0, stdout: 'END\r\n' }
    assert.equal(tool, 'taskkill.exe')
    killed.push(Number(args[1]))
    alive = false
    return { status: 0 }
  })
  t.mock.method(process, 'kill', () => {
    if (alive) return true
    throw Object.assign(new Error('kill ESRCH'), { code: 'ESRCH' })
  })
  // The lock of the ended API is released a few reads late.
  const { readSync } = fs
  let busyReads = 3
  t.mock.method(fs, 'readSync', (...args) => {
    if (busyReads-- > 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
    return readSync(...args)
  })
  for (const name of ['../src/processes', '../src/supervisor']) delete require.cache[require.resolve(name)]
  const { ApiSupervisor } = require('../src/supervisor')

  const supervisor = new ApiSupervisor({ imageDir: '', paths: { pgdata: dir }, token: 'token', log: () => {} })
  supervisor.child = { pid: 4242 }
  supervisor.exited = true
  supervisor.killLeftoversSync()

  assert.deepEqual(killed, [5555]) // the ended API's own pid is never killed
})

test('health and shutdown requests reach the listen port and keep their own Host', async (t) => {
  // http.get and http.request are replaced: nothing leaves the process.
  const calls = []
  const answer = (status) => (url, options, onResponse) => {
    calls.push({ url: String(url), headers: options.headers ?? {} })
    const request = Object.assign(new EventEmitter(), { end: () => {} })
    process.nextTick(() => onResponse({ statusCode: status, resume: () => {} }))
    return request
  }
  t.mock.method(http, 'get', answer(204))
  t.mock.method(http, 'request', answer(204))
  delete require.cache[require.resolve('../src/supervisor')]
  const { ApiSupervisor } = require('../src/supervisor')
  // The stop timeout keeps a timer alive; shorten it so the test ends at once.
  const config = require('../src/config')
  const stopTimeout = config.STOP_TIMEOUT_MS
  config.STOP_TIMEOUT_MS = 10
  t.after(() => {
    config.STOP_TIMEOUT_MS = stopTimeout
  })

  const supervisor = new ApiSupervisor({ imageDir: '', paths: { pgdata: '' }, token: 'token', log: () => {} })
  await supervisor.waitHealthy(5000)
  supervisor.child = { pid: 4242 }
  supervisor.killLeftoversSync = () => {} // no process of this test to kill
  const stopping = supervisor.stop()
  supervisor.resolveExit()
  await stopping

  assert.deepEqual(
    calls.map((call) => call.url),
    ['http://127.0.0.1:27431/api/auth/csrf', 'http://127.0.0.1:27431/desktop/shutdown'],
  )
  for (const call of calls) {
    const names = Object.keys(call.headers).map((name) => name.toLowerCase())
    assert.ok(!names.includes('host') && !names.includes('origin'), 'Host and Origin are not rewritten')
  }
})
