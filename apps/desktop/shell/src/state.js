'use strict'

const fs = require('node:fs')
const path = require('node:path')

/** {} when the file is missing or damaged (the guard then sees a first run). */
function readState(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
    return parsed !== null && typeof parsed === 'object' ? parsed : {}
  } catch {
    return {}
  }
}

/** Write to a temp file, then rename, so a crash never leaves half a file. */
function writeState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.tmp`
  fs.writeFileSync(temp, `${JSON.stringify(state)}\n`)
  fs.renameSync(temp, file)
}

module.exports = { readState, writeState }
