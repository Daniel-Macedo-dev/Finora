'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { PUBLIC_KEYS, buildMessage } = require('../src/updateSignature')
const {
  configureAutoUpdater,
  createUpdateGate,
  fetchSignature,
  hashFileBase64,
  removeUpdateFiles,
  resolvePublicKeys,
  signatureUrlFor,
} = require('../src/updateGate')

/* ---------- helpers: keys live in memory only ---------- */

function keyPair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519')
  return { privateKey, publicPem: publicKey.export({ type: 'spki', format: 'pem' }) }
}

const sha512b64 = (text) => crypto.createHash('sha512').update(text).digest('base64')
const signFor = (privateKey, version, hash) => crypto.sign(null, buildMessage(version, hash), privateKey).toString('base64')

const K1 = keyPair()
const K2 = keyPair()
const INSTALLER = 'the real installer bytes'
const FILE = path.join(os.tmpdir(), 'finora-gate-test', 'pending', 'Finora-Setup-0.0.2.exe')
const SIG_URL = 'https://example.invalid/Finora-Setup-0.0.2.exe.sig'

/** A gate wired to fakes. `files` maps a downloaded path to its content (the hash is computed from it). */
function makeGate({ keys = [K1.publicPem], signature, sigError, files = { [FILE]: INSTALLER }, currentVersion = '0.0.1', installError } = {}) {
  const calls = { fetched: [], removed: [], installed: 0 }
  const lines = []
  const gate = createUpdateGate({
    publicKeys: keys,
    currentVersion,
    fetchSignature: async (url) => {
      calls.fetched.push(url)
      if (sigError) throw new Error(sigError)
      return signature
    },
    hashFile: async (file) => {
      if (!(file in files)) throw new Error(`ENOENT ${file}`)
      return sha512b64(files[file])
    },
    removeUpdate: async (file) => {
      calls.removed.push(file)
    },
    install: async () => {
      calls.installed += 1
      if (installError) throw installError
    },
    log: (line) => lines.push(line),
  })
  return { gate, calls, lines }
}

const goodSignature = (privateKey = K1.privateKey, version = '0.0.2', content = INSTALLER) =>
  signFor(privateKey, version, sha512b64(content))

const refusals = (lines) => lines.filter((line) => line.startsWith('update refused: '))

/* ---------- the update channel threat cases (1 to 5), at the unit level ---------- */

/* case 1: valid */

test('case 1: a valid update installs, once, and removes nothing', async () => {
  const { gate, calls, lines } = makeGate({ signature: goodSignature() })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), true)
  assert.equal(calls.installed, 1)
  assert.deepEqual(calls.removed, [])
  assert.deepEqual(refusals(lines), [])
  assert.deepEqual(calls.fetched, [SIG_URL])
})

test('a signature file with a trailing newline (as editors write it) is accepted', async () => {
  const { gate, calls } = makeGate({ signature: `${goodSignature()}\r\n` })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), true)
  assert.equal(calls.installed, 1)
})

/* ---------- case 2: tampered installer, sha512 of latest.yml recomputed ---------- */

test('case 2: a tampered installer (signature over the old hash) is refused and deleted', async () => {
  const signature = goodSignature() // signed over INSTALLER
  const { gate, calls, lines } = makeGate({ signature, files: { [FILE]: `${INSTALLER}!` } })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), false)
  assert.equal(calls.installed, 0)
  assert.deepEqual(calls.removed, [FILE])
  assert.equal(refusals(lines).length, 1)
  assert.match(refusals(lines)[0], /signature does not match/)
})

/* ---------- case 3: wrong key ---------- */

test('case 3: an update signed by another key (K2) is refused', async () => {
  const { gate, calls, lines } = makeGate({ signature: goodSignature(K2.privateKey) })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), false)
  assert.equal(calls.installed, 0)
  assert.deepEqual(calls.removed, [FILE])
  assert.equal(refusals(lines).length, 1)
})

test('a K1-signed update is refused by the packaged default key list (production key only)', async () => {
  const { gate, calls } = makeGate({ keys: PUBLIC_KEYS, signature: goodSignature(K1.privateKey) })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), false)
  assert.equal(calls.installed, 0)
  assert.deepEqual(calls.removed, [FILE])
})

/* ---------- case 4: replay of an old signed build, missing signature ---------- */

test('case 4a: an old build signed for 0.0.1 and presented as 0.0.3 is refused', async () => {
  const oldSignature = goodSignature(K1.privateKey, '0.0.1') // valid for 0.0.1 and this very file
  const { gate, calls, lines } = makeGate({ signature: oldSignature })
  assert.equal(await gate.prepare({ version: '0.0.3', sigUrl: SIG_URL }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.3', downloadedFile: FILE }), false)
  assert.equal(calls.installed, 0)
  assert.deepEqual(calls.removed, [FILE])
  assert.match(refusals(lines)[0], /signature does not match/)
})

test('case 4b: a missing .sig refuses before the download, and a download that happens anyway is refused', async () => {
  const { gate, calls, lines } = makeGate({ sigError: 'signature download failed: HTTP 404' })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), false)
  assert.match(refusals(lines)[0], /^update refused: .*404/)
  // electron-updater downloads anyway (a cached file, a misfire): nothing was captured, so nothing installs.
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), false)
  assert.equal(calls.installed, 0)
  assert.deepEqual(calls.removed, [FILE])
  assert.equal(refusals(lines).length, 2)
})

/* ---------- case 5: offline, 404, pre-seeded cache ---------- */

test('case 5a: offline (the fetch fails) refuses without throwing', async () => {
  const { gate, calls, lines } = makeGate({ sigError: 'signature download failed: fetch failed' })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), false)
  assert.equal(calls.installed, 0)
  assert.match(refusals(lines)[0], /fetch failed/)
})

test('case 5b: a pre-seeded tampered cache file (hash matches latest.yml, not the signature) is refused and removed', async () => {
  const { gate, calls } = makeGate({ signature: goodSignature(), files: { [FILE]: 'planted installer' } })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), false)
  assert.equal(calls.installed, 0)
  assert.deepEqual(calls.removed, [FILE])
})

/* ---------- more refusals ---------- */

test('an empty key list refuses at once, without fetching anything', async () => {
  const { gate, calls, lines } = makeGate({ keys: [], signature: goodSignature() })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), false)
  assert.deepEqual(calls.fetched, [])
  assert.match(refusals(lines)[0], /no public keys/)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), false)
  assert.equal(calls.installed, 0)
})

test('garbage in the .sig (bad base64, wrong length) is refused before the download', async () => {
  for (const signature of ['not base64 at all', '', 'AAAA', Buffer.alloc(63).toString('base64'), 'x'.repeat(2000)]) {
    const { gate, calls, lines } = makeGate({ signature })
    assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), false, signature.slice(0, 20))
    assert.equal(calls.installed, 0)
    assert.match(refusals(lines)[0], /signature (malformed|missing)/)
  }
})

test('the version that was verified must be the version that was downloaded', async () => {
  const { gate, calls, lines } = makeGate({ signature: goodSignature() })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.9', downloadedFile: FILE }), false)
  assert.equal(calls.installed, 0)
  assert.deepEqual(calls.removed, [FILE])
  assert.match(refusals(lines)[0], /version mismatch/)
})

test('a download event without a string version is refused, deleted and never installed (fail closed)', async () => {
  for (const version of [undefined, null, 2, {}, ['0.0.2'], '']) {
    const { gate, calls, lines } = makeGate({ signature: goodSignature() })
    assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), true)
    assert.equal(await gate.onDownloaded({ version, downloadedFile: FILE }), false, String(version))
    assert.equal(calls.installed, 0, String(version))
    assert.deepEqual(calls.removed, [FILE], String(version))
    assert.equal(refusals(lines).length, 1, String(version))
    assert.match(refusals(lines)[0], /version/, String(version))
  }
  // no event details at all
  const { gate, calls } = makeGate({ signature: goodSignature() })
  await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL })
  assert.equal(await gate.onDownloaded(undefined), false)
  assert.equal(calls.installed, 0)
})

test('a version that is not newer than the installed one is refused (no downgrade, no reinstall)', async () => {
  for (const version of ['0.0.1', '0.0.0']) {
    const { gate, calls, lines } = makeGate({ signature: goodSignature(K1.privateKey, version), currentVersion: '0.0.1' })
    assert.equal(await gate.prepare({ version, sigUrl: SIG_URL }), false, version)
    assert.deepEqual(calls.fetched, [])
    assert.match(refusals(lines)[0], /not newer/)
  }
})

test('an unreadable downloaded file is refused, not thrown', async () => {
  const { gate, calls, lines } = makeGate({ signature: goodSignature(), files: {} })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), false)
  assert.equal(calls.installed, 0)
  assert.match(refusals(lines)[0], /could not hash/)
})

test('a failing cleanup does not turn a refusal into a crash', async () => {
  const lines = []
  const gate = createUpdateGate({
    publicKeys: [K1.publicPem],
    currentVersion: '0.0.1',
    fetchSignature: async () => goodSignature(K2.privateKey),
    hashFile: async () => sha512b64(INSTALLER),
    removeUpdate: async () => {
      throw new Error('EBUSY')
    },
    install: async () => assert.fail('must not install'),
    log: (line) => lines.push(line),
  })
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), false)
  assert.ok(lines.some((line) => /cleanup failed/.test(line)))
  assert.equal(refusals(lines).length, 1)
})

test('the gate forgets a refused update: the next scheduled check starts clean and can succeed', async () => {
  const state = { signature: goodSignature(K2.privateKey) }
  const calls = { installed: 0, removed: [] }
  const gate = createUpdateGate({
    publicKeys: [K1.publicPem],
    currentVersion: '0.0.1',
    fetchSignature: async () => state.signature,
    hashFile: async () => sha512b64(INSTALLER),
    removeUpdate: async (file) => calls.removed.push(file),
    install: async () => {
      calls.installed += 1
    },
    log: () => {},
  })
  await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL })
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), false)
  // The refused state is gone: a bare download event with nothing prepared is refused again.
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), false)
  // A later check, with a good signature, installs.
  state.signature = goodSignature(K1.privateKey)
  assert.equal(await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), true)
  assert.equal(calls.installed, 1)
})

test('one verified download installs once: the same event again is refused', async () => {
  const { gate, calls } = makeGate({ signature: goodSignature() })
  await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL })
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), true)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), false)
  assert.equal(calls.installed, 1)
})

test('an install that throws is reported to the caller after the file was verified', async () => {
  const { gate } = makeGate({ signature: goodSignature(), installError: new Error('quit failed') })
  await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL })
  await assert.rejects(gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), /quit failed/)
})

/* ---------- the second gate: verifyUpdateCodeSignature ---------- */

test('checkInstaller (the electron-updater hook) answers null for a good file and a reason for a bad one', async () => {
  const good = makeGate({ signature: goodSignature(), files: { [FILE]: INSTALLER } })
  await good.gate.prepare({ version: '0.0.2', sigUrl: SIG_URL })
  assert.equal(await good.gate.checkInstaller(FILE), null)
  assert.deepEqual(good.lines.filter((line) => line.startsWith('update refused')), [])

  const tampered = makeGate({ signature: goodSignature(), files: { [FILE]: 'other bytes' } })
  await tampered.gate.prepare({ version: '0.0.2', sigUrl: SIG_URL })
  const reason = await tampered.gate.checkInstaller(FILE)
  assert.equal(typeof reason, 'string')
  assert.match(reason, /signature does not match/)
  assert.equal(refusals(tampered.lines).length, 1)
})

test('checkInstaller refuses when nothing was captured at update-available', async () => {
  const { gate } = makeGate({ signature: goodSignature() })
  assert.match(await gate.checkInstaller(FILE), /no signature/)
})

test('checkInstaller does not consume the capture: the downloaded event still verifies', async () => {
  const { gate, calls } = makeGate({ signature: goodSignature() })
  await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL })
  assert.equal(await gate.checkInstaller(FILE), null)
  assert.equal(await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }), true)
  assert.equal(calls.installed, 1)
})

test('the hook remembers its refusal once, so a manual check can tell the user', async () => {
  const bad = makeGate({ signature: goodSignature(), files: { [FILE]: 'other bytes' } })
  await bad.gate.prepare({ version: '0.0.2', sigUrl: SIG_URL })
  assert.equal(bad.gate.consumeInstallerRefusal(), null)
  const reason = await bad.gate.checkInstaller(FILE)
  assert.equal(bad.gate.consumeInstallerRefusal(), reason)
  assert.equal(bad.gate.consumeInstallerRefusal(), null, 'consumed')

  const good = makeGate({ signature: goodSignature() })
  await good.gate.prepare({ version: '0.0.2', sigUrl: SIG_URL })
  assert.equal(await good.gate.checkInstaller(FILE), null)
  assert.equal(good.gate.consumeInstallerRefusal(), null)
})

test('a stale hook refusal does not leak into the next update, and other refusals do not set it', async () => {
  const { gate } = makeGate({ signature: goodSignature(), files: { [FILE]: 'other bytes' } })
  await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL })
  await gate.checkInstaller(FILE)
  await gate.prepare({ version: '0.0.2', sigUrl: SIG_URL }) // a new check starts clean
  assert.equal(gate.consumeInstallerRefusal(), null)
  await gate.onDownloaded({ version: '0.0.2', downloadedFile: FILE }) // refused by the event gate: the caller already knows
  assert.equal(gate.consumeInstallerRefusal(), null)
})

/* ---------- electron-updater options ---------- */

test('configureAutoUpdater sets the fail-safe options (no auto download or install, no downgrade, no web installer)', () => {
  const fake = { autoDownload: true, autoInstallOnAppQuit: true, allowDowngrade: true, disableWebInstaller: false }
  const logger = { info() {} }
  assert.equal(configureAutoUpdater(fake, logger), fake)
  assert.equal(fake.autoDownload, false)
  assert.equal(fake.autoInstallOnAppQuit, false)
  assert.equal(fake.allowDowngrade, false)
  assert.equal(fake.disableWebInstaller, true)
  assert.equal(fake.logger, logger)
})

/* ---------- key list in use ---------- */

test('resolvePublicKeys: the packaged default is the production key only, even if the variable is set', () => {
  const env = { FINORA_DEV_UPDATE_PUBLIC_KEYS: K1.publicPem }
  assert.deepEqual(resolvePublicKeys({ env, devFeedActive: false }), PUBLIC_KEYS)
  assert.deepEqual(resolvePublicKeys({ env: {}, devFeedActive: true }), PUBLIC_KEYS)
})

test('resolvePublicKeys: with the loopback dev feed, the PEMs of the variable are added', () => {
  const env = { FINORA_DEV_UPDATE_PUBLIC_KEYS: `${K1.publicPem}\n${K2.publicPem}` }
  const keys = resolvePublicKeys({ env, devFeedActive: true })
  assert.deepEqual(keys, [...PUBLIC_KEYS, K1.publicPem.trim(), K2.publicPem.trim()])
})

test('resolvePublicKeys: PEMs written with literal \\n (one-line env value) work too, junk is ignored', () => {
  const oneLine = K1.publicPem.trim().replace(/\r?\n/g, '\\n')
  const keys = resolvePublicKeys({ env: { FINORA_DEV_UPDATE_PUBLIC_KEYS: `junk ${oneLine} more junk` }, devFeedActive: true })
  assert.deepEqual(keys, [...PUBLIC_KEYS, K1.publicPem.trim()])
  assert.deepEqual(resolvePublicKeys({ env: { FINORA_DEV_UPDATE_PUBLIC_KEYS: 'garbage' }, devFeedActive: true }), PUBLIC_KEYS)
})

/* ---------- where the signature lives ---------- */

test('signatureUrlFor puts .sig beside the installer and drops any query', () => {
  assert.equal(
    signatureUrlFor(new URL('https://github.com/o/r/releases/download/v0.0.2/Finora-Setup-0.0.2.exe?token=1')).href,
    'https://github.com/o/r/releases/download/v0.0.2/Finora-Setup-0.0.2.exe.sig',
  )
  assert.equal(signatureUrlFor('http://127.0.0.1:57801/Finora-Setup-0.0.2.exe').href, 'http://127.0.0.1:57801/Finora-Setup-0.0.2.exe.sig')
})

/* ---------- fetchSignature: the HTTP rules ---------- */

function response({ status = 200, url = SIG_URL, body = '', headers = {}, chunks } = {}) {
  const res = new Response(chunks ? new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(Buffer.from(chunk))
      controller.close()
    },
  }) : body, { status, headers })
  Object.defineProperty(res, 'url', { value: url })
  return res
}

const fetching = (res, seen = []) => async (url, options) => {
  seen.push({ url: String(url), options })
  if (res instanceof Error) throw res
  return res
}

test('fetchSignature returns the text of a 200 over https', async () => {
  const seen = []
  const text = await fetchSignature(SIG_URL, { fetchImpl: fetching(response({ body: ' c2ln\n' }), seen) })
  assert.equal(text, 'c2ln')
  assert.equal(seen.length, 1)
  assert.ok(seen[0].options.signal, 'a timeout signal is passed')
})

test('fetchSignature refuses http except loopback http for the dev feed', async () => {
  const http = 'http://updates.example.invalid/Finora-Setup-0.0.2.exe.sig'
  await assert.rejects(fetchSignature(http, { fetchImpl: fetching(response({ url: http, body: 'x' })) }), /not allowed/)
  const loop = 'http://127.0.0.1:57801/Finora-Setup-0.0.2.exe.sig'
  await assert.rejects(fetchSignature(loop, { fetchImpl: fetching(response({ url: loop, body: 'x' })) }), /not allowed/)
  assert.equal(await fetchSignature(loop, { allowLoopbackHttp: true, fetchImpl: fetching(response({ url: loop, body: 'x' })) }), 'x')
  // allowLoopbackHttp never opens a non-loopback http host
  await assert.rejects(fetchSignature(http, { allowLoopbackHttp: true, fetchImpl: fetching(response({ url: http, body: 'x' })) }), /not allowed/)
  await assert.rejects(fetchSignature('file:///C:/x.sig', { allowLoopbackHttp: true, fetchImpl: fetching(response()) }), /not allowed/)
})

test('fetchSignature refuses a redirect that lands on plain http', async () => {
  const landed = 'http://elsewhere.example.invalid/x.sig'
  await assert.rejects(fetchSignature(SIG_URL, { fetchImpl: fetching(response({ url: landed, body: 'x' })) }), /not allowed/)
})

test('fetchSignature: HTTP errors and network errors become readable failures', async () => {
  await assert.rejects(fetchSignature(SIG_URL, { fetchImpl: fetching(response({ status: 404 })) }), /HTTP 404/)
  await assert.rejects(fetchSignature(SIG_URL, { fetchImpl: fetching(response({ status: 500 })) }), /HTTP 500/)
  await assert.rejects(fetchSignature(SIG_URL, { fetchImpl: fetching(new TypeError('fetch failed')) }), /fetch failed/)
})

test('fetchSignature caps the body at 1 KB, by header and by bytes actually read', async () => {
  await assert.rejects(
    fetchSignature(SIG_URL, { fetchImpl: fetching(response({ body: 'x', headers: { 'content-length': '5000' } })) }),
    /too large/,
  )
  await assert.rejects(fetchSignature(SIG_URL, { fetchImpl: fetching(response({ body: 'x'.repeat(1025) })) }), /too large/)
  await assert.rejects(
    fetchSignature(SIG_URL, { fetchImpl: fetching(response({ chunks: ['x'.repeat(600), 'x'.repeat(600)] })) }),
    /too large/,
  )
  assert.equal((await fetchSignature(SIG_URL, { fetchImpl: fetching(response({ body: 'x'.repeat(1024) })) })).length, 1024)
})

test('fetchSignature refuses an http hop in the middle of a redirect chain, not only the landing page', async () => {
  const hop = 'http://hop.example.invalid/x.sig'
  const seen = []
  const steps = [
    new Response(null, { status: 302, headers: { location: hop } }),
    response({ url: SIG_URL, body: 'x' }), // would be fine, but must never be asked for
  ]
  const fetchImpl = async (url) => {
    seen.push(String(url))
    return steps.shift()
  }
  await assert.rejects(fetchSignature(SIG_URL, { fetchImpl }), /not allowed/)
  assert.deepEqual(seen, [SIG_URL])
})

test('fetchSignature follows https redirects (relative too), up to a few hops', async () => {
  const seen = []
  const steps = [
    new Response(null, { status: 302, headers: { location: '/moved/x.sig' } }),
    new Response(null, { status: 301, headers: { location: 'https://cdn.example.invalid/x.sig' } }),
    response({ url: 'https://cdn.example.invalid/x.sig', body: ' c2ln ' }),
  ]
  const fetchImpl = async (url, options) => {
    seen.push([String(url), options.redirect])
    return steps.shift()
  }
  assert.equal(await fetchSignature(SIG_URL, { fetchImpl }), 'c2ln')
  assert.deepEqual(seen, [
    [SIG_URL, 'manual'],
    ['https://example.invalid/moved/x.sig', 'manual'],
    ['https://cdn.example.invalid/x.sig', 'manual'],
  ])
  const loop = async () => new Response(null, { status: 302, headers: { location: SIG_URL } })
  await assert.rejects(fetchSignature(SIG_URL, { fetchImpl: loop }), /too many redirects/)
  const noLocation = async () => new Response(null, { status: 302 })
  await assert.rejects(fetchSignature(SIG_URL, { fetchImpl: noLocation }), /redirect/)
})

/* ---------- the real file helpers ---------- */

function scratch() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'finora-gate-files-'))
}

test('hashFileBase64 is the sha512 of the file in base64', async () => {
  const dir = scratch()
  const file = path.join(dir, 'a.exe')
  fs.writeFileSync(file, Buffer.from([1, 2, 3, 250, 251]))
  assert.equal(await hashFileBase64(file), crypto.createHash('sha512').update(Buffer.from([1, 2, 3, 250, 251])).digest('base64'))
  await assert.rejects(hashFileBase64(path.join(dir, 'missing.exe')))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('removeUpdateFiles empties the pending cache folder (installer, update-info.json), not the folders above it', async () => {
  const dir = scratch()
  const cache = path.join(dir, 'finora-updater')
  const pending = path.join(cache, 'pending')
  fs.mkdirSync(pending, { recursive: true })
  const file = path.join(pending, 'Finora-Setup-0.0.2.exe')
  fs.writeFileSync(file, 'x')
  fs.writeFileSync(path.join(pending, 'update-info.json'), '{}')
  fs.writeFileSync(path.join(pending, 'temp-Finora-Setup-0.0.2.exe'), 'half')
  fs.writeFileSync(path.join(cache, 'current.blockmap'), 'keep')
  await removeUpdateFiles(file)
  assert.deepEqual(fs.existsSync(pending) ? fs.readdirSync(pending) : [], [])
  assert.ok(fs.existsSync(path.join(cache, 'current.blockmap')))
  fs.rmSync(dir, { recursive: true, force: true })
})

test('removeUpdateFiles empties a folder called pending only inside an updater cache folder', async () => {
  const dir = scratch()
  const pending = path.join(dir, 'Downloads', 'pending') // not <name>-updater/pending: not ours to empty
  fs.mkdirSync(pending, { recursive: true })
  const file = path.join(pending, 'Finora-Setup-0.0.2.exe')
  const neighbour = path.join(pending, 'precious.docx')
  fs.writeFileSync(file, 'x')
  fs.writeFileSync(neighbour, 'y')
  await removeUpdateFiles(file)
  assert.equal(fs.existsSync(file), false)
  assert.equal(fs.existsSync(neighbour), true)
  fs.rmSync(dir, { recursive: true, force: true })
})

test('removeUpdateFiles outside a pending folder removes only that file, and a missing file is fine', async () => {
  const dir = scratch()
  const file = path.join(dir, 'Finora-Setup-0.0.2.exe')
  const neighbour = path.join(dir, 'other.txt')
  fs.writeFileSync(file, 'x')
  fs.writeFileSync(neighbour, 'y')
  await removeUpdateFiles(file)
  assert.equal(fs.existsSync(file), false)
  assert.equal(fs.existsSync(neighbour), true)
  await removeUpdateFiles(file) // already gone
  await removeUpdateFiles(undefined) // nothing to remove
  fs.rmSync(dir, { recursive: true, force: true })
})
