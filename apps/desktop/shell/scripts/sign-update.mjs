// Signs an installer for the update channel: writes <installer>.sig (base64 Ed25519 signature
// over "finora-update-v1\n<version>\n<sha512 base64>", see src/updateSignature.js).
//
// Usage:  FINORA_UPDATE_SIGNING_KEY=<PKCS8 PEM> node scripts/sign-update.mjs <installer.exe> [--version <x.y.z>]
//
// The private key is read from the environment variable only (a CI secret). It is never read
// from a repository file and never printed, not even in an error message.
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const { buildMessage } = require('../src/updateSignature.js')

export const KEY_ENV = 'FINORA_UPDATE_SIGNING_KEY'

/** `Finora-Setup-0.0.2.exe` -> `0.0.2`; null when the name does not carry a version. */
export function versionFromFileName(fileName) {
  const match = /^Finora-Setup-(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\.exe$/.exec(path.basename(fileName))
  return match ? match[1] : null
}

function sha512Base64(file) {
  return crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64')
}

/**
 * Signs the installer and writes `<installer>.sig` (or `sigPath`). Throws on any problem and writes nothing then.
 * Messages never contain the key.
 */
export function signUpdate({ installerPath, version, privateKeyPem, sigPath = `${installerPath}.sig` }) {
  const resolved = version ?? versionFromFileName(installerPath)
  if (!resolved) throw new Error('cannot tell the version: pass --version <x.y.z> (the file name has none)')
  let privateKey
  try {
    privateKey = crypto.createPrivateKey(privateKeyPem)
  } catch {
    throw new Error(`${KEY_ENV} is not a readable private key (expected a PKCS8 PEM)`)
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error(`${KEY_ENV} must be an Ed25519 key`)
  const sha512b64 = sha512Base64(installerPath)
  const signature = crypto.sign(null, buildMessage(resolved, sha512b64), privateKey).toString('base64')
  fs.mkdirSync(path.dirname(sigPath), { recursive: true })
  fs.writeFileSync(sigPath, `${signature}\n`)
  return { sigPath, signature, sha512b64, version: resolved }
}

function main(argv, env) {
  const args = argv.slice(2)
  const versionIndex = args.indexOf('--version')
  const version = versionIndex >= 0 ? args[versionIndex + 1] : undefined
  const versionValueIndex = versionIndex >= 0 ? versionIndex + 1 : -1
  const installerPath = args.find((arg, index) => !arg.startsWith('--') && index !== versionValueIndex)
  if (!installerPath) {
    console.error('usage: node scripts/sign-update.mjs <installer.exe> [--version <x.y.z>]  (key in $' + KEY_ENV + ')')
    return 2
  }
  const privateKeyPem = env[KEY_ENV]
  if (!privateKeyPem) {
    console.error(`${KEY_ENV} is not set: it holds the PKCS8 PEM of the update signing key. Nothing was signed.`)
    return 1
  }
  try {
    const result = signUpdate({ installerPath: path.resolve(installerPath), version, privateKeyPem })
    console.log(`SIGNED ${result.version} ${path.basename(result.sigPath)} (sha512 ${result.sha512b64.slice(0, 12)}...)`)
    return 0
  } catch (error) {
    console.error(`sign-update failed: ${error.message}`)
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exit(main(process.argv, process.env))
}
