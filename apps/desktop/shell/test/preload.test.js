'use strict'

// Loads src/preload.js with a stand-in for Electron's bridge: what the page of the app gets.
// test/main.test.js sends these requests to src/main.js, which holds the channel name together.

const test = require('node:test')
const assert = require('node:assert/strict')
const Module = require('node:module')

function loadPreload(t) {
  const exposed = []
  const sent = []
  const requested = []
  const electron = {
    contextBridge: { exposeInMainWorld: (name, api) => exposed.push({ name, api }) },
    ipcRenderer: { send: (...args) => sent.push(args) },
  }
  const load = Module._load
  t.mock.method(Module, '_load', function (request, ...rest) {
    requested.push(request)
    return request === 'electron' ? electron : load.call(this, request, ...rest)
  })
  delete require.cache[require.resolve('../src/preload')]
  require('../src/preload')
  return { exposed, sent, requested }
}

test('the page gets finoraDesktop with exactly the two requests', (t) => {
  const { exposed } = loadPreload(t)

  assert.equal(exposed.length, 1)
  assert.equal(exposed[0].name, 'finoraDesktop')
  assert.deepEqual(Object.keys(exposed[0].api), ['requestBackup', 'requestRestore'])
  for (const request of Object.values(exposed[0].api)) assert.equal(typeof request, 'function')
})

test('a request sends only its name on one channel, and gives nothing back', (t) => {
  const { exposed, sent } = loadPreload(t)
  const { api } = exposed[0]

  assert.equal(api.requestBackup('C:\\elsewhere', { startDir: 'x' }), undefined)
  assert.equal(api.requestRestore('C:\\elsewhere'), undefined)

  const [channel] = sent[0]
  assert.equal(typeof channel, 'string')
  assert.deepEqual(sent, [
    [channel, 'backup'],
    [channel, 'restore'],
  ])
})

test('it requires nothing but electron, as a sandboxed preload must', (t) => {
  const { requested } = loadPreload(t)

  assert.deepEqual(
    requested.filter((name) => !name.endsWith('preload')),
    ['electron'],
  )
})
