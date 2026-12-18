'use strict'

// The Ed25519 detached signature of an update. No Electron import: the signing script,
// the tests and the app share this file, so the message format cannot drift.
//
// The signed message binds the version and the installer's sha512 together:
//   UTF-8 "finora-update-v1\n<version>\n<sha512 of the installer, base64>"
// latest.yml is not signed, so a signature over the file alone would let an old, validly
// signed installer be offered under a new version number. Binding the version blocks that.

const crypto = require('node:crypto')

/**
 * Public keys the app trusts (SPKI PEM, Ed25519). The private half is held by the
 * maintainer outside the repository (CI secret) and is never committed.
 *
 * Rotation: ship a build that carries two keys (old and new), sign releases with the
 * new key, and drop the old key in a later build. Any one key that verifies is enough.
 *
 * Fingerprint (sha256 of the DER, base64): lIKJ7WLfdPgDSrjV4mfK5BPdVNouYxYAcucOhZtgKtg=
 */
const PUBLIC_KEYS = [
  `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAgRzmwHyIkHzBvdVbmqN8Ner1x87msdxMBOpCT8xr1e8=
-----END PUBLIC KEY-----
`,
]

const MESSAGE_PREFIX = 'finora-update-v1'
const SIGNATURE_BYTES = 64 // Ed25519
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const SHA512_BASE64 = /^[A-Za-z0-9+/]{86}==$/ // 64 bytes, padded

/** Strict base64: canonical text only (no whitespace, no missing padding, no stray bits). */
function decodeStrictBase64(text) {
  if (typeof text !== 'string' || text.length === 0) return null
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(text) || text.length % 4 !== 0) return null
  const bytes = Buffer.from(text, 'base64')
  return bytes.toString('base64') === text ? bytes : null
}

/** True when the text is the base64 of exactly one Ed25519 signature (64 bytes). */
function isWellFormedSignature(signatureB64) {
  const bytes = decodeStrictBase64(signatureB64)
  return bytes !== null && bytes.length === SIGNATURE_BYTES
}

/** The bytes that are signed. Throws on a version or hash that could shift the fields. */
function buildMessage(version, sha512b64) {
  if (typeof version !== 'string' || !VERSION.test(version)) throw new TypeError('invalid version')
  if (typeof sha512b64 !== 'string' || !SHA512_BASE64.test(sha512b64)) throw new TypeError('invalid sha512')
  return Buffer.from(`${MESSAGE_PREFIX}\n${version}\n${sha512b64}`, 'utf8')
}

function isValidVersion(version) {
  return typeof version === 'string' && VERSION.test(version)
}

function toEd25519Key(pem) {
  try {
    const key = crypto.createPublicKey(pem)
    return key.asymmetricKeyType === 'ed25519' ? key : null
  } catch {
    return null
  }
}

/**
 * True only when one of the keys verifies the signature over (version, sha512b64).
 * Every kind of error (bad base64, wrong length, bad key, no keys, bad input) is false:
 * this function never throws, so a hostile .sig cannot crash the updater.
 */
function verifyUpdate(input) {
  try {
    const { version, sha512b64, signatureB64, publicKeys } = input || {}
    if (!Array.isArray(publicKeys) || publicKeys.length === 0) return false
    const signature = decodeStrictBase64(signatureB64)
    if (signature === null || signature.length !== SIGNATURE_BYTES) return false
    const message = buildMessage(version, sha512b64)
    for (const pem of publicKeys) {
      const key = typeof pem === 'string' ? toEd25519Key(pem) : null
      if (key !== null && crypto.verify(null, message, key, signature)) return true
    }
    return false
  } catch {
    return false
  }
}

/** True when the text is a usable Ed25519 public key (SPKI PEM). */
function isUsablePublicKey(pem) {
  return typeof pem === 'string' && toEd25519Key(pem) !== null
}

module.exports = {
  PUBLIC_KEYS,
  SIGNATURE_BYTES,
  buildMessage,
  isUsablePublicKey,
  isValidVersion,
  isWellFormedSignature,
  verifyUpdate,
}
