'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')

const config = require('../src/config')
const { isOwnOrigin, navigationVerdict, isAbortedLoad, isLoadFailure } = require('../src/navigation')

test('isOwnOrigin accepts only the fixed origin of the API', () => {
  assert.equal(isOwnOrigin(`${config.ORIGIN}/`), true)
  assert.equal(isOwnOrigin(`${config.ORIGIN}/transactions?x=1#y`), true)
  for (const url of [
    'http://127.0.0.1:57432/',
    'http://localhost:57431/',
    'https://127.0.0.1:57431/',
    `${config.ORIGIN}.evil.example/`,
    'http://127.0.0.1:57431@evil.example/',
    'http://evil.example/',
    'file:///C:/Windows/win.ini',
    'data:text/html,hi',
    'javascript:alert(1)',
    'not a url',
    '',
    undefined,
    null,
  ]) {
    assert.equal(isOwnOrigin(url), false, String(url))
  }
})

test('navigationVerdict: own origin stays, everything else goes to the system browser', () => {
  assert.equal(navigationVerdict(`${config.ORIGIN}/settings`), 'stay')
  assert.equal(navigationVerdict('https://example.com/'), 'external')
  assert.equal(navigationVerdict('http://127.0.0.1:9999/'), 'external')
  assert.equal(navigationVerdict('garbage'), 'external')
})

test('the redirect check is the navigation check: a redirect off the origin is external', () => {
  // will-navigate and will-redirect share navigationVerdict, so a server-side redirect cannot leave the origin.
  assert.equal(navigationVerdict('http://evil.example/landing'), 'external')
  assert.equal(navigationVerdict(`${config.ORIGIN}/login`), 'stay')
})

test('isAbortedLoad recognises Chromium ERR_ABORTED (-3) from loadURL and did-fail-load', () => {
  assert.equal(isAbortedLoad({ errno: -3, code: 'ERR_ABORTED' }), true)
  assert.equal(isAbortedLoad({ code: 'ERR_ABORTED' }), true)
  assert.equal(isAbortedLoad({ errno: -3 }), true)
  assert.equal(isAbortedLoad({ errno: -102, code: 'ERR_CONNECTION_REFUSED' }), false)
  assert.equal(isAbortedLoad(new Error('boom')), false)
  assert.equal(isAbortedLoad(null), false)
  assert.equal(isAbortedLoad(undefined), false)
})

test('isLoadFailure: a main-frame failure other than ERR_ABORTED opens the error window', () => {
  assert.equal(isLoadFailure({ errorCode: -102, isMainFrame: true }), true) // connection refused
  assert.equal(isLoadFailure({ errorCode: -105, isMainFrame: true }), true) // name not resolved
  assert.equal(isLoadFailure({ errorCode: -3, isMainFrame: true }), false) // aborted
  assert.equal(isLoadFailure({ errorCode: -102, isMainFrame: false }), false) // a sub-frame is not the app
  assert.equal(isLoadFailure({ errorCode: 0, isMainFrame: true }), false)
})
