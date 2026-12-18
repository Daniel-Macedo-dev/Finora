'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { pathToFileURL } = require('node:url')

const { verifyUpdate } = require('../src/updateSignature')

const SCRIPT = path.resolve(__dirname, '..', 'scripts', 'sign-update.mjs')
const load = () => import(pathToFileURL(SCRIPT).href)

// Keys live in memory only: the private PEM goes to a child process through its environment and nowhere else.
function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  }
}

function scratch(name = 'Finora-Setup-0.0.2.exe', content = 'installer bytes') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-sign-test-'))
  const installer = path.join(dir, name)
  fs.writeFileSync(installer, content)
  return { dir, installer }
}

const hashOf = (file) => crypto.createHash('sha512').update(fs.readFileSync(file)).digest('base64')

function runCli(args, env) {
  const clean = { ...process.env }
  delete clean.FINORA_UPDATE_SIGNING_KEY
  return spawnSync(process.execPath, [SCRIPT, ...args], { env: { ...clean, ...env }, encoding: 'utf8' })
}

test('the signature written by signUpdate verifies with verifyUpdate', async () => {
  const { signUpdate } = await load()
  const { publicPem, privatePem } = keyPair()
  const { dir, installer } = scratch()
  const result = signUpdate({ installerPath: installer, version: '0.0.2', privateKeyPem: privatePem })
  assert.equal(result.sigPath, `${installer}.sig`)
  assert.equal(result.sha512b64, hashOf(installer))
  const written = fs.readFileSync(result.sigPath, 'utf8')
  assert.equal(written.trim(), result.signature)
  assert.equal(
    verifyUpdate({ version: '0.0.2', sha512b64: hashOf(installer), signatureB64: written.trim(), publicKeys: [publicPem] }),
    true,
  )
  fs.rmSync(dir, { recursive: true, force: true })
})

test('a changed installer or version no longer verifies against the written signature', async () => {
  const { signUpdate } = await load()
  const { publicPem, privatePem } = keyPair()
  const { dir, installer } = scratch()
  const { signature } = signUpdate({ installerPath: installer, version: '0.0.2', privateKeyPem: privatePem })
  fs.appendFileSync(installer, 'x')
  assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: hashOf(installer), signatureB64: signature, publicKeys: [publicPem] }), false)
  fs.rmSync(dir, { recursive: true, force: true })
  const again = scratch()
  const signed = signUpdate({ installerPath: again.installer, version: '0.0.2', privateKeyPem: privatePem })
  assert.equal(
    verifyUpdate({ version: '0.0.3', sha512b64: hashOf(again.installer), signatureB64: signed.signature, publicKeys: [publicPem] }),
    false,
  )
  fs.rmSync(again.dir, { recursive: true, force: true })
})

test('signUpdate can write the .sig elsewhere (update-test signs the same installer with several keys)', async () => {
  const { signUpdate } = await load()
  const { publicPem, privatePem } = keyPair()
  const { dir, installer } = scratch()
  const target = path.join(dir, 'elsewhere', 'Finora-Setup-0.0.2.exe.sig')
  const result = signUpdate({ installerPath: installer, version: '0.0.2', privateKeyPem: privatePem, sigPath: target })
  assert.equal(result.sigPath, target)
  assert.equal(fs.existsSync(`${installer}.sig`), false)
  assert.equal(
    verifyUpdate({ version: '0.0.2', sha512b64: hashOf(installer), signatureB64: fs.readFileSync(target, 'utf8').trim(), publicKeys: [publicPem] }),
    true,
  )
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the version defaults to the one in the installer file name', async () => {
  const { signUpdate, versionFromFileName } = await load()
  assert.equal(versionFromFileName('Finora-Setup-0.0.2.exe'), '0.0.2')
  assert.equal(versionFromFileName('Finora-Setup-1.2.3-beta.1.exe'), '1.2.3-beta.1')
  assert.equal(versionFromFileName('installer.exe'), null)
  const { publicPem, privatePem } = keyPair()
  const { dir, installer } = scratch('Finora-Setup-0.0.7.exe')
  const { signature, version } = signUpdate({ installerPath: installer, privateKeyPem: privatePem })
  assert.equal(version, '0.0.7')
  assert.equal(verifyUpdate({ version: '0.0.7', sha512b64: hashOf(installer), signatureB64: signature, publicKeys: [publicPem] }), true)
  assert.throws(() => signUpdate({ installerPath: path.join(dir, 'missing.exe'), version: '0.0.7', privateKeyPem: privatePem }))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('signUpdate refuses a private key that is not Ed25519 and does not write a .sig', async () => {
  const { signUpdate } = await load()
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' })
  const { dir, installer } = scratch()
  assert.throws(() => signUpdate({ installerPath: installer, version: '0.0.2', privateKeyPem: rsa }), /Ed25519/)
  assert.equal(fs.existsSync(`${installer}.sig`), false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the CLI exits non-zero with a clear message when FINORA_UPDATE_SIGNING_KEY is missing', () => {
  const { dir, installer } = scratch()
  const result = runCli([installer], {})
  assert.notEqual(result.status, 0)
  assert.match(result.stderr, /FINORA_UPDATE_SIGNING_KEY/)
  assert.equal(fs.existsSync(`${installer}.sig`), false)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the CLI signs from the environment and writes <installer>.sig', () => {
  const { publicPem, privatePem } = keyPair()
  const { dir, installer } = scratch()
  const result = runCli([installer], { FINORA_UPDATE_SIGNING_KEY: privatePem })
  assert.equal(result.status, 0, result.stderr)
  assert.ok(!result.stdout.includes('PRIVATE KEY') && !result.stderr.includes('PRIVATE KEY'))
  const signature = fs.readFileSync(`${installer}.sig`, 'utf8').trim()
  assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: hashOf(installer), signatureB64: signature, publicKeys: [publicPem] }), true)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('the CLI takes --version, and a bad key value is never echoed back', () => {
  const { dir, installer } = scratch('renamed.exe')
  const secret = 'super-secret-value-that-must-not-leak'
  const noVersion = runCli([installer], { FINORA_UPDATE_SIGNING_KEY: secret })
  assert.notEqual(noVersion.status, 0)
  const bad = runCli([installer, '--version', '0.0.2'], { FINORA_UPDATE_SIGNING_KEY: secret })
  assert.notEqual(bad.status, 0)
  for (const output of [noVersion.stdout, noVersion.stderr, bad.stdout, bad.stderr]) {
    assert.ok(!output.includes(secret), 'the key value must not appear in any output')
  }
  assert.equal(fs.existsSync(`${installer}.sig`), false)
  const { publicPem, privatePem } = keyPair()
  const ok = runCli([installer, '--version', '0.0.2'], { FINORA_UPDATE_SIGNING_KEY: privatePem })
  assert.equal(ok.status, 0, ok.stderr)
  const signature = fs.readFileSync(`${installer}.sig`, 'utf8').trim()
  assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: hashOf(installer), signatureB64: signature, publicKeys: [publicPem] }), true)
  fs.rmSync(dir, { recursive: true, force: true })
})
