'use strict'

// Given to the app window only, when the shell has both the backup copy and the restore. It runs
// sandboxed and can require only `electron`, so the channel name is written here and in main.js
// (test/main.test.js holds them together). The page asks; it learns nothing back.

const { contextBridge, ipcRenderer } = require('electron')

const CHANNEL = 'finora:operation'

const request = (name) => () => {
  ipcRenderer.send(CHANNEL, name)
}

contextBridge.exposeInMainWorld('finoraDesktop', {
  requestBackup: request('backup'),
  requestRestore: request('restore'),
})
