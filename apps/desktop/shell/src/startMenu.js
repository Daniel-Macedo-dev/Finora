'use strict'

// While Finora.exe still carried the name "Electron", its first alert made a
// Start menu shortcut of that name. The exe is now called Finora, so that one is
// a leftover. It goes only when it opens this very exe: any other program's
// "Electron" shortcut, and one that cannot be read, stay.
// No Electron import: shell is injected.

const fs = require('node:fs')
const path = require('node:path')

/** Never throws: a failure is logged and the start goes on. */
function removeElectronShortcut({ appData, execPath, shell, log }) {
  const link = path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Electron.lnk')
  try {
    if (!fs.existsSync(link)) return
    if (shell.readShortcutLink(link).target.toLowerCase() !== execPath.toLowerCase()) return
    fs.unlinkSync(link)
    log(`OLD SHORTCUT REMOVED ${link}`)
  } catch (error) {
    log(`OLD SHORTCUT NOT REMOVED ${error.message}`)
  }
}

module.exports = { removeElectronShortcut }
