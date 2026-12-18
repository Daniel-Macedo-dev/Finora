'use strict'

// The update integrity gate, with no Electron import: everything it touches (network, disk,
// hashing, the installer) is injected, so node:test runs the whole decision under plain node.
//
// Fail closed: every failure (no keys, missing / 404 / oversized / garbage .sig, wrong key,
// tampered file, version mismatch, offline, unreadable file) means "no install": the downloaded
// file is deleted, the reason is logged as `update refused: <reason>`, and the gate forgets the
// update. Nothing here retries; the next scheduled check starts from a clean state.

const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')

const config = require('./config')
const { compareSemver } = require('./guard')
const {
  PUBLIC_KEYS,
  isUsablePublicKey,
  isValidVersion,
  isWellFormedSignature,
  verifyUpdate,
} = require('./updateSignature')

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost'])
const PEM_BLOCK = /-----BEGIN PUBLIC KEY-----[\s\S]*?-----END PUBLIC KEY-----/g
const MAX_REDIRECTS = 3

/* ---------- where the signature lives, and how it is fetched ---------- */

/** `<installer url>.sig`, same folder, no query string. */
function signatureUrlFor(installerUrl) {
  const url = new URL(String(installerUrl))
  url.search = ''
  url.hash = ''
  url.pathname = `${url.pathname}.sig`
  return url
}

/** https always; http only on loopback, and only when the dev feed is active. */
function urlAllowed(url, allowLoopbackHttp) {
  if (url.protocol === 'https:') return true
  return allowLoopbackHttp && url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
}

function notAllowed(url) {
  return new Error(`signature url not allowed (${url.protocol}//${url.host})`)
}

/**
 * GET the detached signature as text (trimmed). The same HTTP rules as the feed: https in the
 * installed app, loopback http only for the dev feed; a redirect may not land on plain http.
 * The body is capped (1 KB): the header is checked, and so are the bytes actually read.
 * Throws an Error whose message is the reason that goes to the log.
 */
async function fetchSignature(
  rawUrl,
  {
    fetchImpl = globalThis.fetch,
    allowLoopbackHttp = false,
    maxBytes = config.SIG_MAX_BYTES,
    timeoutMs = config.SIG_TIMEOUT_MS,
  } = {},
) {
  let url
  try {
    url = new URL(String(rawUrl))
  } catch {
    throw new Error('signature url not allowed (not a URL)')
  }
  if (!urlAllowed(url, allowLoopbackHttp)) throw notAllowed(url)

  // Redirects are followed by hand, so every hop is checked, not only the landing page: an
  // https -> http -> https chain would otherwise expose the request on the plain-http hop.
  const signal = AbortSignal.timeout(timeoutMs)
  let response
  let current = url
  for (let hop = 0; ; hop += 1) {
    try {
      response = await fetchImpl(current.href, { redirect: 'manual', signal })
    } catch (error) {
      throw new Error(`signature download failed: ${error && error.message ? error.message : error}`)
    }
    if (response.status < 300 || response.status >= 400) break
    await response.body?.cancel().catch(() => {})
    if (hop >= MAX_REDIRECTS) throw new Error('signature download failed: too many redirects')
    const location = response.headers && response.headers.get('location')
    if (!location) throw new Error(`signature download failed: redirect (HTTP ${response.status}) without a location`)
    let next
    try {
      next = new URL(location, current)
    } catch {
      throw new Error('signature url not allowed (unreadable redirect)')
    }
    if (!urlAllowed(next, allowLoopbackHttp)) throw notAllowed(next)
    current = next
  }
  if (response.url) {
    let landed
    try {
      landed = new URL(response.url)
    } catch {
      throw new Error('signature url not allowed (unreadable final URL)')
    }
    if (!urlAllowed(landed, allowLoopbackHttp)) throw notAllowed(landed)
  }
  if (response.status !== 200) throw new Error(`signature download failed: HTTP ${response.status}`)

  const declared = Number(response.headers && response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {})
    throw new Error(`signature too large (${declared} bytes, limit ${maxBytes})`)
  }

  const chunks = []
  let total = 0
  try {
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new Error(`signature too large (more than ${maxBytes} bytes)`)
      }
      chunks.push(Buffer.from(value))
    }
  } catch (error) {
    if (/too large/.test(error.message)) throw error
    throw new Error(`signature download failed: ${error && error.message ? error.message : error}`)
  }
  return Buffer.concat(chunks).toString('utf8').trim()
}

/* ---------- keys ---------- */

/**
 * The keys the app trusts: the production key only. Test-only extras (PEMs in
 * FINORA_DEV_UPDATE_PUBLIC_KEYS) are honoured only when the loopback dev feed is active,
 * so an installed app started without that feed can never be pointed at a test key.
 */
function resolvePublicKeys({ env = process.env, devFeedActive = false } = {}) {
  const keys = [...PUBLIC_KEYS]
  if (!devFeedActive) return keys
  const raw = env[config.DEV_UPDATE_KEYS_ENV]
  if (typeof raw !== 'string') return keys
  // A one-line environment value cannot hold newlines: accept the literal two characters \n too.
  for (const block of raw.replace(/\\n/g, '\n').match(PEM_BLOCK) ?? []) {
    if (isUsablePublicKey(block)) keys.push(block.trim())
  }
  return keys
}

/* ---------- the real disk helpers ---------- */

/** sha512 of a file, base64 (the same encoding as latest.yml), streamed. */
function hashFileBase64(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha512')
    fs.createReadStream(file)
      .on('error', reject)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('base64')))
  })
}

/**
 * Deletes the downloaded installer and, when it sits in electron-updater's own cache
 * (`<name>-updater/pending`), everything else in that folder (update-info.json, half-written
 * temp files), so nothing refused can be picked up again as "already downloaded". A folder that
 * merely happens to be called `pending` elsewhere is not emptied. The folders above stay.
 */
async function removeUpdateFiles(file) {
  if (!file) return
  await fsp.rm(file, { force: true })
  const dir = path.dirname(file)
  const inUpdaterCache = /-updater$/i.test(path.basename(path.dirname(dir)))
  if (path.basename(dir).toLowerCase() !== 'pending' || !inUpdaterCache) return
  let names
  try {
    names = await fsp.readdir(dir)
  } catch {
    return
  }
  for (const name of names) await fsp.rm(path.join(dir, name), { recursive: true, force: true })
}

/* ---------- electron-updater options ---------- */

/**
 * The fail-safe options, in one place so a test can pin them: nothing downloads or installs
 * on its own, no downgrade, and no web installer (a stub that fetches the real payload later,
 * outside the signed file).
 */
function configureAutoUpdater(autoUpdater, logger) {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = false
  autoUpdater.allowDowngrade = false
  autoUpdater.disableWebInstaller = true
  if (logger) autoUpdater.logger = logger
  return autoUpdater
}

/* ---------- the gate ---------- */

/**
 * @param {object} deps
 * @param {string[]} deps.publicKeys        keys in use (PEM)
 * @param {string}   deps.currentVersion    the installed version
 * @param {(url: string) => Promise<string>} deps.fetchSignature   text of the .sig, or throws a reason
 * @param {(file: string) => Promise<string>} deps.hashFile        sha512 base64
 * @param {(file: string) => Promise<void>} deps.removeUpdate      deletes the file and the pending cache
 * @param {() => Promise<void>} deps.install                       runs only after a verified download
 * @param {(line: string) => void} deps.log
 */
function createUpdateGate({ publicKeys, currentVersion, fetchSignature: fetchText, hashFile, removeUpdate, install, log }) {
  const keys = Array.isArray(publicKeys) ? publicKeys : []
  let pending = null // { version, signatureB64 } captured at update-available
  let installerRefusal = null // reason of the last refusal by the verifyUpdateCodeSignature hook

  function refuse(reason) {
    log(`update refused: ${reason}`)
  }

  /** The version and signature of the update being offered. false = refused (nothing to download). */
  async function prepare({ version, sigUrl }) {
    pending = null
    installerRefusal = null // a new check starts clean
    if (keys.length === 0) return refuse('no public keys configured'), false
    if (!isValidVersion(version)) return refuse(`version is not a semantic version (${String(version).slice(0, 40)})`), false
    if (compareSemver(version, currentVersion) <= 0) {
      return refuse(`version ${version} is not newer than the installed ${currentVersion}`), false
    }
    let text
    try {
      text = await fetchText(sigUrl)
    } catch (error) {
      return refuse(error && error.message ? error.message : String(error)), false
    }
    const signatureB64 = typeof text === 'string' ? text.trim() : ''
    if (signatureB64 === '') return refuse('signature missing (empty file)'), false
    if (!isWellFormedSignature(signatureB64)) return refuse('signature malformed (not a base64 Ed25519 signature)'), false
    pending = { version, signatureB64 }
    return true
  }

  /**
   * null when `file` is the signed installer of the captured update; otherwise the reason.
   * `requireVersion`: the caller has a version to compare (the download event), so a missing or
   * non-string one is a refusal, never a pass. Only the signature hook has no version to give.
   */
  async function evaluate(file, version, requireVersion) {
    if (pending === null) return 'no signature was captured for this update'
    if (requireVersion && typeof version !== 'string') return 'version missing in the download event'
    if (requireVersion && version !== pending.version) {
      return `version mismatch (verified ${pending.version}, downloaded ${version})`
    }
    let sha512b64
    try {
      sha512b64 = await hashFile(file)
    } catch (error) {
      return `could not hash the downloaded file (${error && error.message ? error.message : error})`
    }
    const ok = verifyUpdate({ version: pending.version, sha512b64, signatureB64: pending.signatureB64, publicKeys: keys })
    return ok ? null : 'signature does not match the downloaded file'
  }

  /** `update-downloaded`: install only a verified file; otherwise delete it and forget the update. */
  async function onDownloaded(info) {
    const file = info && info.downloadedFile
    const reason = await evaluate(file, info ? info.version : undefined, true)
    if (reason !== null) {
      pending = null
      refuse(reason)
      try {
        await removeUpdate(file)
      } catch (error) {
        log(`update cleanup failed: ${error && error.message ? error.message : error}`)
      }
      return false
    }
    pending = null // one verified download, one install
    await install()
    return true
  }

  /**
   * electron-updater's `verifyUpdateCodeSignature` hook (a second gate, run on a fresh download only):
   * null accepts, a string aborts the download with that reason. It only reads the capture.
   */
  async function checkInstaller(file) {
    const reason = await evaluate(file, undefined, false)
    if (reason !== null) {
      installerRefusal = reason
      refuse(reason)
    }
    return reason
  }

  /**
   * The reason the hook refused the last fresh download, once (null if it did not). The download
   * promise only rejects with a generic electron-updater error, so the caller asks this to know
   * the refusal was ours and to tell the user. Other refusals are reported by their own callers.
   */
  function consumeInstallerRefusal() {
    const reason = installerRefusal
    installerRefusal = null
    return reason
  }

  function reset() {
    pending = null
  }

  return { prepare, onDownloaded, checkInstaller, consumeInstallerRefusal, reset }
}

module.exports = {
  configureAutoUpdater,
  createUpdateGate,
  fetchSignature,
  hashFileBase64,
  removeUpdateFiles,
  resolvePublicKeys,
  signatureUrlFor,
}
