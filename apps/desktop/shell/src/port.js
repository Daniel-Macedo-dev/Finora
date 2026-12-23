'use strict'

// The start-up check of the listen port. No Electron import.
// Only the listen port is checked: nothing has to listen on the origin port, so
// a reserved or taken one does not matter (see config.js).

const net = require('node:net')
const messages = require('./messages')

function messageFor(code, port) {
  if (code === 'EADDRINUSE') return messages.portBusy(port) // another program holds it
  if (code === 'EACCES') return messages.portRefused(port) // Windows reserved it
  return messages.portUnavailable(port)
}

/**
 * Resolves to null when the port can be bound on loopback, or to
 * { code, message } when it cannot. No other port is ever tried.
 */
function checkListenPort(port, createServer = net.createServer) {
  return new Promise((resolve) => {
    const server = createServer()
    server.once('error', (error) => resolve({ code: error.code, message: messageFor(error.code, port) }))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(null)))
  })
}

module.exports = { checkListenPort }
