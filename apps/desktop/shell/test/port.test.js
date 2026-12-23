'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const net = require('node:net')

const config = require('../src/config')
const messages = require('../src/messages')
const { checkListenPort } = require('../src/port')

/** A real loopback listener on a port chosen by the OS. */
function listenOnAnyPort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

const close = (server) => new Promise((resolve) => server.close(resolve))

/** A net.createServer stand-in whose listen fails with the given code; records the ports asked for. */
function refusingNet(code) {
  const asked = []
  const createServer = () => {
    let onError = null
    return {
      once: (event, listener) => {
        if (event === 'error') onError = listener
      },
      listen: (port) => {
        asked.push(port)
        process.nextTick(() => onError(Object.assign(new Error(`listen ${code}`), { code })))
      },
    }
  }
  return { asked, createServer }
}

test('the origin keeps port 57431 and the API listens on 27431', () => {
  assert.equal(config.ORIGIN, 'http://127.0.0.1:57431')
  assert.equal(config.ORIGIN_PORT, 57431)
  assert.equal(config.LISTEN_PORT, 27431)
})

test('Chromium is told to connect the origin to the listen port, and nothing else is mapped', () => {
  assert.equal(config.HOST_RESOLVER_RULES, 'MAP 127.0.0.1:57431 127.0.0.1:27431')
})

test('the Node requests of the shell go to the listen port, never to the origin port', () => {
  assert.equal(config.HEALTH_URL, 'http://127.0.0.1:27431/api/auth/csrf')
  assert.equal(config.SHUTDOWN_URL, 'http://127.0.0.1:27431/desktop/shutdown')
})

test('a free port passes the check and is released again', async () => {
  const server = await listenOnAnyPort()
  const { port } = server.address()
  await close(server)

  assert.equal(await checkListenPort(port), null)
  assert.equal(await checkListenPort(port), null) // the first check did not keep it
})

test('a port another program really holds is reported as in use', async () => {
  const server = await listenOnAnyPort()
  const { port } = server.address()
  try {
    const failure = await checkListenPort(port)
    assert.equal(failure.code, 'EADDRINUSE')
    assert.equal(failure.message, messages.portBusy(port))
    assert.match(failure.message, /já está em uso\. Feche o outro programa/)
    assert.doesNotMatch(failure.message, /reinicie/i)
  } finally {
    await close(server)
  }
})

test('a port Windows refuses (EACCES) asks to restart the computer', async () => {
  const fake = refusingNet('EACCES')

  const failure = await checkListenPort(config.LISTEN_PORT, fake.createServer)

  assert.equal(failure.code, 'EACCES')
  assert.equal(failure.message, messages.portRefused(config.LISTEN_PORT))
  assert.match(failure.message, /Windows/)
  assert.match(failure.message, /27431/)
  assert.match(failure.message, /[Rr]einicie o computador/)
  assert.doesNotMatch(failure.message, /outro programa/)
  assert.deepEqual(fake.asked, [27431]) // one try: no other port is picked
})

test('any other bind error still refuses to start', async () => {
  const fake = refusingNet('EADDRNOTAVAIL')

  const failure = await checkListenPort(config.LISTEN_PORT, fake.createServer)

  assert.equal(failure.code, 'EADDRNOTAVAIL')
  assert.equal(failure.message, messages.portUnavailable(config.LISTEN_PORT))
  assert.doesNotMatch(failure.message, /já está em uso/)
  assert.deepEqual(fake.asked, [27431])
})
