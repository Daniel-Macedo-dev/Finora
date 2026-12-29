'use strict'

const { spawn } = require('node:child_process')
const fs = require('node:fs')
const http = require('node:http')
const path = require('node:path')

const config = require('./config')
const { truncateIfOver } = require('./logger')
const { killTreeSync, stopPostgresFromPidFile, waitForDataLock } = require('./processes')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// The first start over restored data may have much to migrate.
const RESTORED_HEALTH_TIMEOUT_MS = 10 * 60_000

/** A clock for `retry` (state.js) that is past its deadline at once: one try, no wait. */
const NO_WAIT = { now: () => Infinity, sleep: () => {} }

// The embedded PostgreSQL library (io.zonky) logs this free text when another
// process holds pgdata; the API itself exits with the generic code 1.
const DATA_LOCK_LINE = /could not lock [^\r\n]*epg-lock/

/** The jpackage launcher is FinoraApi.exe, or FinoraApiV2.exe in the update test image. */
function findLauncher(imageDir) {
  const name = fs.readdirSync(imageDir).find((entry) => /^FinoraApi.*\.exe$/i.test(entry))
  if (!name) throw new Error(`no FinoraApi*.exe launcher in ${imageDir}`)
  return path.join(imageDir, name)
}

/** True when the API answers 204 on /api/auth/csrf. */
function probeHealth() {
  return new Promise((resolve) => {
    const request = http.get(config.HEALTH_URL, { timeout: 2000, agent: false }, (response) => {
      response.resume()
      resolve(response.statusCode === 204)
    })
    request.on('timeout', () => request.destroy())
    request.on('error', () => resolve(false))
  })
}

/** POST /desktop/shutdown with the per-launch token. Resolves to the status code. */
function postShutdown(token) {
  return new Promise((resolve, reject) => {
    const request = http.request(
      config.SHUTDOWN_URL,
      { method: 'POST', timeout: 5000, agent: false, headers: { 'X-Finora-Shell-Token': token, 'Content-Length': 0 } },
      (response) => {
        response.resume()
        resolve(response.statusCode)
      },
    )
    request.on('timeout', () => request.destroy(new Error('shutdown request timed out')))
    request.on('error', reject)
    request.end()
  })
}

class ApiSupervisor {
  /** `restored`: the data folder was just restored from a copy, and the API is told so. */
  constructor({ imageDir, paths, token, log, restored = false }) {
    this.imageDir = imageDir
    this.paths = paths
    this.token = token // never logged
    this.log = log
    this.restored = restored
    this.postmasterUnread = false // the last stop failed because postmaster.pid could not be read
    this.child = null
    this.exited = false
    this.exitCode = null
    this.stopping = false
    this.stopPromise = null
    this.logStart = null // size of api.log before this launch wrote to it
    this.onUnexpectedExit = null
    this.exitSignal = new Promise((resolve) => {
      this.resolveExit = resolve
    })
  }

  start() {
    const launcher = findLauncher(this.imageDir)
    fs.mkdirSync(this.paths.logsDir, { recursive: true })
    truncateIfOver(this.paths.apiLog, config.LOG_MAX_BYTES)
    const out = fs.openSync(this.paths.apiLog, 'a')
    const env = {
      ...process.env,
      FINORA_DESKTOP_DATA_DIR: this.paths.dataDir,
      FINORA_DESKTOP_SHUTDOWN_TOKEN: this.token,
      FINORA_DESKTOP_PORT: String(config.LISTEN_PORT),
      // The window's requests say Host: <origin port>; the API accepts that one too.
      FINORA_DESKTOP_ORIGIN_PORT: String(config.ORIGIN_PORT),
    }
    delete env.FINORA_DESKTOP_RESTORED // only this launch may say it, never an inherited value
    if (this.restored) env.FINORA_DESKTOP_RESTORED = '1'
    try {
      this.logStart = fs.fstatSync(out).size
      this.child = spawn(launcher, [], {
        cwd: this.imageDir,
        windowsHide: true,
        stdio: ['ignore', out, out],
        env,
      })
    } finally {
      fs.closeSync(out) // the child keeps its own copy of the handle
    }
    this.log(`API SPAWN pid=${this.child.pid} launcher=${launcher}`)
    this.child.on('error', (error) => this.log(`API SPAWN ERROR ${error.message}`))
    this.child.on('exit', (code, signal) => {
      this.exited = true
      this.exitCode = code
      this.log(`API EXIT code=${code} signal=${signal} stopping=${this.stopping}`)
      this.resolveExit()
      if (!this.stopping && this.onUnexpectedExit) this.onUnexpectedExit(code)
    })
  }

  /** True when this launch's API exited after being refused the data lock. False if api.log cannot be read. */
  refusedByDataLock() {
    if (!this.exited) return false
    try {
      const file = fs.openSync(this.paths.apiLog, 'r')
      try {
        const appended = Buffer.alloc(Math.max(0, fs.fstatSync(file).size - this.logStart))
        const length = fs.readSync(file, appended, 0, appended.length, this.logStart)
        return DATA_LOCK_LINE.test(appended.toString('utf8', 0, length))
      } finally {
        fs.closeSync(file)
      }
    } catch {
      return false
    }
  }

  /** Resolves when healthy; rejects when the API exits first or the time runs out. */
  async waitHealthy(timeoutMs = this.restored ? RESTORED_HEALTH_TIMEOUT_MS : config.HEALTH_TIMEOUT_MS) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const answered = !this.exited && (await probeHealth())
      // Looked at after the probe: its answer may arrive after the API ended.
      if (this.exited) throw new Error(`the API exited with code ${this.exitCode} before it was healthy`)
      if (answered) return
      await sleep(config.HEALTH_POLL_MS)
    }
    throw new Error(`the API was not healthy after ${timeoutMs} ms`)
  }

  /** Graceful stop; a tree kill only when it did not work. Safe to call many times. */
  stop() {
    if (!this.stopPromise) this.stopPromise = this.stopOnce()
    return this.stopPromise
  }

  async stopOnce() {
    if (!this.child) return
    this.stopping = true
    if (!this.exited) {
      this.log('API STOP requested')
      try {
        this.log(`API shutdown endpoint answered ${await postShutdown(this.token)}`)
      } catch (error) {
        this.log(`API shutdown request failed: ${error.message}`)
      }
      const timeout = sleep(config.STOP_TIMEOUT_MS).then(() => false)
      const exited = await Promise.race([this.exitSignal.then(() => true), timeout])
      if (!exited) this.log(`API did not exit within ${config.STOP_TIMEOUT_MS} ms, killing its tree`)
    }
    this.killLeftoversSync()
  }

  /**
   * Last-resort cleanup, synchronous so it also works from process 'exit'.
   * Kills the API tree only while the API has not exited (a finished pid may
   * belong to someone else now), then the PostgreSQL a hard kill leaves behind.
   * That PostgreSQL stays when another live API holds the data lock.
   *
   * `atExit` is for the exit handlers: after a stop that could not read postmaster.pid for the whole
   * wait, they look once and do not wait for it again, with every window already hidden.
   */
  killLeftoversSync({ atExit = false } = {}) {
    if (this.child && !this.exited && this.child.pid) {
      this.log(`API TREE KILL pid=${this.child.pid} ok=${killTreeSync(this.child.pid)}`)
    }
    // The lock of our API, just killed or just ended, can take a moment to be released.
    if (this.child) waitForDataLock(this.paths.pgdata)
    let unread = false
    const deps = {
      readFileSync: (file, encoding) => {
        unread = false
        try {
          return fs.readFileSync(file, encoding)
        } catch (error) {
          unread = error.code !== 'ENOENT'
          throw error
        }
      },
      ...(atExit && this.postmasterUnread ? { clock: NO_WAIT } : {}),
    }
    let state = null
    try {
      state = stopPostgresFromPidFile(this.paths.pgdata, this.log, deps).state
    } catch {
      // best effort: this also runs from an exit handler, which must not throw
    }
    if (!atExit) this.postmasterUnread = state === 'failed' && unread
  }
}

module.exports = { ApiSupervisor }
