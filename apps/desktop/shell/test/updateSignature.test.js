'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')

const { PUBLIC_KEYS, buildMessage, verifyUpdate } = require('../src/updateSignature')

// Test keys exist only in memory: nothing is written to disk and nothing is printed.
function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  return { privateKey, publicPem: publicKey.export({ type: 'spki', format: 'pem' }) }
}

const HASH = crypto.createHash('sha512').update('installer bytes').digest('base64')
const OTHER_HASH = crypto.createHash('sha512').update('other installer bytes').digest('base64')

function sign(privateKey, version, hash) {
  return crypto.sign(null, buildMessage(version, hash), privateKey).toString('base64')
}

test('buildMessage is the documented UTF-8 text', () => {
  const message = buildMessage('0.0.2', HASH)
  assert.ok(Buffer.isBuffer(message))
  assert.equal(message.toString('utf8'), `finora-update-v1\n0.0.2\n${HASH}`)
})

test('buildMessage refuses a version or hash that could shift the fields', () => {
  assert.throws(() => buildMessage('0.0.2\nabc', HASH))
  assert.throws(() => buildMessage('', HASH))
  assert.throws(() => buildMessage('0.0.2', `${HASH}\nextra`))
  assert.throws(() => buildMessage('0.0.2', 'not-a-sha512'))
  assert.throws(() => buildMessage('0.0.2', undefined))
})

test('a signature over the same version and hash verifies', () => {
  const { privateKey, publicPem } = keyPair()
  const signature = sign(privateKey, '0.0.2', HASH)
  assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: HASH, signatureB64: signature, publicKeys: [publicPem] }), true)
})

test('any one of several keys may verify (rotation: two keys shipped)', () => {
  const old = keyPair()
  const fresh = keyPair()
  const signature = sign(fresh.privateKey, '0.0.2', HASH)
  assert.equal(
    verifyUpdate({ version: '0.0.2', sha512b64: HASH, signatureB64: signature, publicKeys: [old.publicPem, fresh.publicPem] }),
    true,
  )
})

test('a different hash, version or key does not verify', () => {
  const signer = keyPair()
  const stranger = keyPair()
  const signature = sign(signer.privateKey, '0.0.2', HASH)
  assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: OTHER_HASH, signatureB64: signature, publicKeys: [signer.publicPem] }), false)
  assert.equal(verifyUpdate({ version: '0.0.3', sha512b64: HASH, signatureB64: signature, publicKeys: [signer.publicPem] }), false)
  assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: HASH, signatureB64: signature, publicKeys: [stranger.publicPem] }), false)
})

test('an empty key list refuses, even for a good signature', () => {
  const { privateKey } = keyPair()
  const signature = sign(privateKey, '0.0.2', HASH)
  assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: HASH, signatureB64: signature, publicKeys: [] }), false)
  assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: HASH, signatureB64: signature, publicKeys: undefined }), false)
})

test('garbage never throws: bad base64, wrong length, bad key, bad inputs all give false', () => {
  const { privateKey, publicPem } = keyPair()
  const good = sign(privateKey, '0.0.2', HASH)
  const attempts = [
    { signatureB64: '!!!not base64!!!', publicKeys: [publicPem] },
    { signatureB64: '', publicKeys: [publicPem] },
    { signatureB64: null, publicKeys: [publicPem] },
    { signatureB64: 42, publicKeys: [publicPem] },
    { signatureB64: good.slice(0, 40), publicKeys: [publicPem] }, // short and not padded
    { signatureB64: Buffer.alloc(63).toString('base64'), publicKeys: [publicPem] },
    { signatureB64: Buffer.alloc(65).toString('base64'), publicKeys: [publicPem] },
    { signatureB64: `${good}\n`, publicKeys: [publicPem] }, // strict: the caller trims
    { signatureB64: good.replace(/=+$/, ''), publicKeys: [publicPem] }, // padding is part of the format
    { signatureB64: good, publicKeys: ['-----BEGIN PUBLIC KEY-----\nAAAA\n-----END PUBLIC KEY-----'] },
    { signatureB64: good, publicKeys: ['not a pem'] },
    { signatureB64: good, publicKeys: [null, 7, {}] },
    { signatureB64: good, publicKeys: 'not a list' },
  ]
  for (const attempt of attempts) {
    assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: HASH, ...attempt }), false, JSON.stringify(attempt))
  }
  assert.equal(verifyUpdate({ version: 'bad\nversion', sha512b64: HASH, signatureB64: good, publicKeys: [publicPem] }), false)
  assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: 'x', signatureB64: good, publicKeys: [publicPem] }), false)
  assert.equal(verifyUpdate(undefined), false)
  assert.equal(verifyUpdate(null), false)
})

test('a bad key in the list does not hide a good one', () => {
  const { privateKey, publicPem } = keyPair()
  const signature = sign(privateKey, '0.0.2', HASH)
  assert.equal(
    verifyUpdate({ version: '0.0.2', sha512b64: HASH, signatureB64: signature, publicKeys: ['not a pem', publicPem] }),
    true,
  )
})

test('a key that is not Ed25519 is skipped', () => {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 })
  const rsaPem = publicKey.export({ type: 'spki', format: 'pem' })
  const signature = crypto.sign('sha256', buildMessage('0.0.2', HASH), privateKey).toString('base64')
  assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: HASH, signatureB64: signature, publicKeys: [rsaPem] }), false)
})

test('PUBLIC_KEYS is exactly the one production Ed25519 key, with its known fingerprint', () => {
  assert.equal(PUBLIC_KEYS.length, 1)
  const key = crypto.createPublicKey(PUBLIC_KEYS[0])
  assert.equal(key.asymmetricKeyType, 'ed25519')
  const der = key.export({ type: 'spki', format: 'der' })
  assert.equal(crypto.createHash('sha256').update(der).digest('base64'), 'lIKJ7WLfdPgDSrjV4mfK5BPdVNouYxYAcucOhZtgKtg=')
})

test('a test-key signature is not accepted by the production key list', () => {
  const { privateKey } = keyPair()
  const signature = sign(privateKey, '0.0.2', HASH)
  assert.equal(verifyUpdate({ version: '0.0.2', sha512b64: HASH, signatureB64: signature, publicKeys: PUBLIC_KEYS }), false)
})
