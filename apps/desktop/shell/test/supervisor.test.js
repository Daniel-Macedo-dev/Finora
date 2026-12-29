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

test('only a start over restored data tells the API so, whatever the shell inherited', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-supervisor-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'FinoraApi.exe'), '')
  const inherited = process.env.FINORA_DESKTOP_RESTORED
  process.env.FINORA_DESKTOP_RESTORED = '1'
  t.after(() => {
    if (inherited === undefined) delete process.env.FINORA_DESKTOP_RESTORED
    else process.env.FINORA_DESKTOP_RESTORED = inherited
  })

  const environments = []
  t.mock.method(childProcess, 'spawn', (file, args, options) => {
    environments.push(options.env)
    return Object.assign(new EventEmitter(), { pid: 4242 })
  })
  delete require.cache[require.resolve('../src/supervisor')]
  const { ApiSupervisor } = require('../src/supervisor')
  const paths = { dataDir: dir, logsDir: path.join(dir, 'logs'), apiLog: path.join(dir, 'logs', 'api.log') }

  for (const restored of [false, true]) {
    new ApiSupervisor({ imageDir: dir, paths, token: 'token', log: () => {}, restored }).start()
  }

  assert.equal('FINORA_DESKTOP_RESTORED' in environments[0], false)
  assert.equal(environments[1].FINORA_DESKTOP_RESTORED, '1')
})

test('the API over restored data gets 10 minutes to be healthy, the usual one 2', async (t) => {
  // Each look at the clock is a minute later; the API never answers and nothing leaves the process.
  let now = 0
  t.mock.method(Date, 'now', () => (now += 60_000))
  t.mock.method(http, 'get', (url, options, onResponse) => {
    process.nextTick(() => onResponse({ statusCode: 503, resume: () => {} }))
    return new EventEmitter()
  })
  delete require.cache[require.resolve('../src/supervisor')]
  const { ApiSupervisor } = require('../src/supervisor')
  const config = require('../src/config')
  const poll = config.HEALTH_POLL_MS
  config.HEALTH_POLL_MS = 1
  t.after(() => {
    config.HEALTH_POLL_MS = poll
  })

  for (const [restored, ms] of [
    [false, 120_000],
    [true, 600_000],
  ]) {
    const supervisor = new ApiSupervisor({ imageDir: '', paths: {}, token: 'token', log: () => {}, restored })
    await assert.rejects(supervisor.waitHealthy(), { message: `the API was not healthy after ${ms} ms` })
  }
})

test('an API that ended is not healthy, also when its 204 arrives after the exit', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-supervisor-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  fs.writeFileSync(path.join(dir, 'FinoraApi.exe'), '')

  const child = Object.assign(new EventEmitter(), { pid: 4242 })
  t.mock.method(childProcess, 'spawn', () => child)
  t.mock.method(http, 'get', (url, options, onResponse) => {
    process.nextTick(() => {
      child.emit('exit', 1, null)
      onResponse({ statusCode: 204, resume: () => {} })
    })
    return new EventEmitter()
  })
  delete require.cache[require.resolve('../src/supervisor')]
  const { ApiSupervisor } = require('../src/supervisor')
  const paths = { dataDir: dir, logsDir: path.join(dir, 'logs'), apiLog: path.join(dir, 'logs', 'api.log') }
  const supervisor = new ApiSupervisor({ imageDir: dir, paths, token: 'token', log: () => {} })
  supervisor.start()

  await assert.rejects(supervisor.waitHealthy(5000), { message: 'the API exited with code 1 before it was healthy' })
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
