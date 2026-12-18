'use strict'

const fs = require('node:fs')
const path = require('node:path')

/** Starts a fresh file when the previous runs grew it past maxBytes. */
function truncateIfOver(file, maxBytes) {
  try {
    if (fs.statSync(file).size > maxBytes) fs.truncateSync(file, 0)
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

/** Simple synchronous append logger: `<ISO time> <line>`. Never throws. */
function createLogger(file, maxBytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  truncateIfOver(file, maxBytes)
  return function log(line) {
    try {
      fs.appendFileSync(file, `${new Date().toISOString()} ${line}\n`)
    } catch {
      // A full disk must not take the app down.
    }
  }
}

module.exports = { createLogger, truncateIfOver }
