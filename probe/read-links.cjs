// Run by Electron: shell.readShortcutLink for each .lnk listed in the input JSON file.
'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app, shell } = require('electron')

const [input, output] = process.argv.slice(2)
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'probe-links-')))
app.whenReady().then(() => {
  const links = JSON.parse(fs.readFileSync(input, 'utf8')).map((file) => {
    try {
      return { path: file, ...shell.readShortcutLink(file) }
    } catch (error) {
      return { path: file, error: error.message }
    }
  })
  fs.writeFileSync(output, JSON.stringify(links, null, 2))
  app.quit()
})
