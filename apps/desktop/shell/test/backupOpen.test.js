'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Readable } = require('node:stream')
const zlib = require('node:zlib')
const yauzl = require('yauzl')

const format = require('../src/backupFormat')
const { makeBackup } = require('../src/backupMake')
const { openBackup, requireUnpackSpace, unpackBackup } = require('../src/backupOpen')

const MB = 1024 * 1024
const APP_VERSION = '1.3.2'

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-open-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** A place for one copy and, two folders down, where it is unpacked: what escapes shows above. */
function scratch(t) {
  const dir = temporary(t)
  const nest = path.join(dir, 'nest')
  fs.mkdirSync(nest)
  return { dir, nest, file: path.join(dir, 'copy.finora'), into: path.join(nest, 'into') }
}

const sha256 = (content) => crypto.createHash('sha256').update(content).digest('hex')

const CONTENTS = { PG_VERSION: '16\n', 'global/pg_control': 'control', 'base/1/1234': 'rows' }

function manifestOf(contents = CONTENTS, changes = {}) {
  const manifest = format.buildManifest({
    appVersion: APP_VERSION,
    createdAt: '2026-12-27T19:46:26Z',
    directories: ['base', 'base/1', 'global', 'pg_notify'],
    files: Object.entries(contents).map(([file, content]) => ({
      path: file,
      bytes: Buffer.byteLength(content),
      sha256: sha256(content),
    })),
  })
  return { ...manifest, ...changes }
}

/**
 * A ZIP written byte by byte, so that it can hold what a library refuses to write. `size` is the
 * declared size of the unpacked entry, `packed` the bytes stored for it. No CRC: yauzl reads none.
 */
function zipBytes(entries) {
  const locals = []
  const records = []
  let offset = 0
  for (const { name, content = '', method = 0, flags = 0, size, packed } of entries) {
    const data = Buffer.from(content)
    const stored = packed ?? (method === 8 ? zlib.deflateRawSync(data) : data)
    const raw = Buffer.from(name)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(flags | 0x800, 6)
    local.writeUInt16LE(method, 8)
    local.writeUInt32LE(stored.length, 18)
    local.writeUInt32LE(size ?? data.length, 22)
    local.writeUInt16LE(raw.length, 26)
    const record = Buffer.alloc(46)
    record.writeUInt32LE(0x02014b50, 0)
    record.writeUInt16LE(20, 4)
    record.writeUInt16LE(20, 6)
    local.copy(record, 8, 6, 26) // flags, method, time, date, CRC and the two sizes
    record.writeUInt16LE(raw.length, 28)
    record.writeUInt32LE(offset, 42)
    locals.push(local, raw, stored)
    records.push(record, raw)
    offset += local.length + raw.length + stored.length
  }
  const directory = Buffer.concat(records)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, directory, end])
}

const manifestEntry = (manifest) => ({ name: 'manifest.json', content: JSON.stringify(manifest), method: 8 })

function entriesOf(manifest, contents = CONTENTS) {
  return [
    manifestEntry(manifest),
    ...Object.entries(contents).map(([name, content]) => ({ name: `pgdata/${name}`, content, method: 8 })),
  ]
}

/** Writes the copy of `s` from entries, or from bytes. */
function put(s, content) {
  fs.writeFileSync(s.file, Array.isArray(content) ? zipBytes(content) : content)
}

const open = (s) => openBackup({ file: s.file, appVersion: APP_VERSION })

/** The offset of the record `index` of the central directory. */
function recordAt(bytes, index) {
  const signature = Buffer.from([0x50, 0x4b, 0x01, 0x02])
  let at = bytes.indexOf(signature)
  for (let left = index; left > 0; left -= 1) at = bytes.indexOf(signature, at + 1)
  return at
}

const systemError = (code, syscall) => Object.assign(new Error(code), { code, syscall })

// openBackup

test('a right copy gives its manifest, its date and the version that made it', async (t) => {
  const s = scratch(t)
  const manifest = manifestOf(CONTENTS, { appVersion: '1.2.0' })
  put(s, entriesOf(manifest))
  assert.deepEqual(await open(s), { manifest, createdAt: '2026-12-27T19:46:26Z', appVersion: '1.2.0' })
})

test('only the manifest is read: what is wrong further on does not stop the opening', async (t) => {
  const s = scratch(t)
  put(s, [manifestEntry(manifestOf()), { name: 'pgdata/other', content: 'x' }])
  assert.equal((await open(s)).appVersion, APP_VERSION)
})

test('a file that is not there or is a folder cannot be read: T7a', async (t) => {
  const s = scratch(t)
  await assert.rejects(open(s), (error) => error.code === 'T7a' && error.cause.code === 'ENOENT')
  fs.mkdirSync(s.file)
  await assert.rejects(open(s), (error) => error.code === 'T7a' && error.cause.syscall !== undefined)
})

test('a system error while opening or reading the file is T7a', async (t) => {
  for (const at of ['open', 'first read', 'later read']) {
    const s = scratch(t)
    put(s, entriesOf(manifestOf()))
    const real = fsp.open
    let reads = 0
    t.mock.method(fsp, 'open', async (file, ...rest) => {
      if (at === 'open') throw systemError('EPERM', 'open')
      const handle = await real(file, ...rest)
      const read = handle.read.bind(handle)
      handle.read = async (...args) => {
        reads += 1
        if (at === 'first read' || reads > 1) throw systemError('EIO', 'read')
        return read(...args)
      }
      return handle
    })
    await assert.rejects(open(s), { code: 'T7a' }, at)
    t.mock.restoreAll()
  }
})

test('what is not a copy is T7b', async (t) => {
  const s = scratch(t)
  const good = zipBytes(entriesOf(manifestOf()))
  // The local header of the manifest is first, but the central directory starts with another entry.
  const swapped = entriesOf(manifestOf())
  const reordered = Buffer.from(zipBytes(swapped))
  reordered.write('manifest.jsoN', recordAt(reordered, 0) + 46)
  const cases = {
    'a text file': Buffer.from('date;description;value\n'.repeat(20)),
    'an empty file': Buffer.alloc(0),
    'other bytes': crypto.randomBytes(4096),
    'a ZIP of something else': zipBytes([{ name: 'readme.txt', content: 'another ZIP' }]),
    'an empty ZIP': zipBytes([]),
    'the manifest in second place': zipBytes([{ name: 'readme.txt' }, ...entriesOf(manifestOf())]),
    'another first record': reordered,
    'a manifest that is not JSON': zipBytes([{ name: 'manifest.json', content: '{' }]),
    'another format': zipBytes([manifestEntry(manifestOf(CONTENTS, { format: 'other' }))]),
    'JSON that is null': zipBytes([{ name: 'manifest.json', content: 'null' }]),
    'bytes ahead of the copy': Buffer.concat([Buffer.from('x'), good]),
  }
  for (const [name, content] of Object.entries(cases)) {
    put(s, content)
    await assert.rejects(open(s), { code: 'T7b' }, name)
  }
})

/** A copy made by the app, with a manifest and data of some tens of KB. */
async function madeCopy(s) {
  const pgdata = path.join(s.dir, 'pgdata')
  const write = (relative, content) => {
    fs.mkdirSync(path.dirname(path.join(pgdata, relative)), { recursive: true })
    fs.writeFileSync(path.join(pgdata, relative), content)
  }
  write('PG_VERSION', '16\n')
  write('global/pg_control', crypto.randomBytes(8192))
  for (let index = 0; index < 40; index += 1) write(`base/1/${1000 + index}`, crypto.randomBytes(1024))
  write('base/1/large', crypto.randomBytes(300 * 1024))
  write('base/1/zeros', Buffer.alloc(200 * 1024))
  write('base/1/empty', '')
  write('base/dados de ações/é ü ç.dat', 'linhas')
  fs.mkdirSync(path.join(pgdata, 'pg_notify'))
  fs.mkdirSync(path.join(pgdata, 'pg_wal', 'archive_status'), { recursive: true })
  for (const name of ['epg-lock', 'postmaster.pid', 'postmaster.opts']) write(name, 'of a process')
  await makeBackup({
    pgdata,
    target: s.file,
    appVersion: APP_VERSION,
    log: () => {},
    requireStopped: () => false,
  })
  return pgdata
}

test('a copy that is cut short is damaged: T7c', async (t) => {
  const s = scratch(t)
  await madeCopy(s)
  const good = fs.readFileSync(s.file)
  assert.ok(good.length > 100 * 1024)
  for (const length of [1024, Math.floor(good.length / 2), good.length - 99, good.length - 1]) {
    put(s, good.subarray(0, length))
    await assert.rejects(open(s), { code: 'T7c' }, `cut at ${length}`)
  }
})

test('a copy whose directory or manifest is damaged is T7c', async (t) => {
  const s = scratch(t)
  const entries = entriesOf(manifestOf())
  const good = zipBytes(entries)
  const badRecord = Buffer.from(good)
  badRecord[recordAt(badRecord, 0)] = 0
  const [manifest, ...others] = entries
  const cases = {
    'a bad record in the directory': badRecord,
    'bad compressed data': zipBytes([{ ...manifest, packed: Buffer.from([0xff, 0xff, 0xff]) }, ...others]),
    'an encrypted manifest': zipBytes([{ ...manifest, flags: 1 }, ...others]),
    'a manifest packed in another way': zipBytes([{ ...manifest, method: 12 }, ...others]),
  }
  for (const [name, content] of Object.entries(cases)) {
    put(s, content)
    await assert.rejects(open(s), (error) => error.code === 'T7c' && error.cause !== undefined, name)
  }
})

test('a manifest declared larger than 64 MB is T7c, and is not read', async (t) => {
  const s = scratch(t)
  const [manifest, ...others] = entriesOf(manifestOf())
  put(s, [{ ...manifest, size: 64 * MB + 1 }, ...others])
  const opened = t.mock.method(yauzl.ZipFile.prototype, 'openReadStreamPromise')
  await assert.rejects(open(s), { code: 'T7c' })
  assert.equal(opened.mock.callCount(), 0)
})

test('of two problems of a manifest, the first of the order wins', async (t) => {
  const damaged = { directories: 'none' }
  const cases = [
    ['a newer app', { appVersion: '1.3.3' }, 'T7d'],
    ['a newer format', { formatVersion: 2 }, 'T7d'],
    ['another PostgreSQL', { postgresMajor: 17 }, 'T7e'],
    ['damaged lists', damaged, 'T7c'],
    ['newer and damaged', { formatVersion: 2, ...damaged }, 'T7d'],
    ['another PostgreSQL and a newer app', { postgresMajor: 17, appVersion: '2.0.0' }, 'T7d'],
    ['another PostgreSQL and damaged', { postgresMajor: 17, ...damaged }, 'T7e'],
    ['not a copy and newer', { format: 'other', formatVersion: 2 }, 'T7b'],
  ]
  for (const [name, changes, code] of cases) {
    const s = scratch(t)
    put(s, entriesOf(manifestOf(CONTENTS, changes)))
    await assert.rejects(open(s), { code }, name)
  }
})

// requireUnpackSpace

const freeBytes = (free) => async () => ({ bsize: 1, bavail: free })

test('the space for a restore is the one of backupMake, refused as T13', async (t) => {
  const s = scratch(t)
  const manifest = manifestOf()
  const bytes = manifest.files.reduce((sum, file) => sum + file.bytes, 0)
  const needed = 2 * bytes + 50 * MB
  const ask = (statfs) => requireUnpackSpace({ pgdata: path.join(s.dir, 'none'), finoraDir: s.dir, manifest, statfs })
  await ask(freeBytes(needed))
  await assert.rejects(ask(freeBytes(needed - 1)), { code: 'T13', needed, free: needed - 1 })
  await assert.rejects(ask(async () => Promise.reject(systemError('EIO', 'statfs'))), (error) => {
    return error.code === 'T7f' && error.cause !== undefined
  })
})

// unpackBackup

function unpack(s, manifest, options = {}) {
  return unpackBackup({
    file: s.file,
    manifest,
    appVersion: APP_VERSION,
    into: s.into,
    log: () => {},
    ...options,
  })
}

/** Every folder (null) and file (its bytes) under `root`, by path with "/". */
function snapshot(root, prefix = '') {
  const found = {}
  for (const entry of fs.readdirSync(path.join(root, prefix), { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) Object.assign(found, { [relative]: null }, snapshot(root, relative))
    else found[relative] = fs.readFileSync(path.join(root, relative))
  }
  return found
}

/** Nothing is left inside `into`, and nothing was written beside it. */
function assertNothingWritten(s, message) {
  if (fs.existsSync(s.into)) assert.deepEqual(fs.readdirSync(s.into), [], message)
  assert.deepEqual(fs.readdirSync(s.nest).filter((name) => name !== 'into'), [], message)
  const own = ['copy.finora', 'nest', 'pgdata']
  assert.deepEqual(fs.readdirSync(s.dir).filter((name) => !own.includes(name)), [], message)
}

/** Watches what is done through the handles of the paths under `into`. */
function watchInto(t, s, watch) {
  const open = fsp.open
  t.mock.method(fsp, 'open', async (file, flags, ...rest) => {
    const handle = await open(file, flags, ...rest)
    if (String(file) === s.into || String(file).startsWith(s.into + path.sep)) {
      watch(handle, path.relative(s.into, String(file)).split(path.sep).join('/'), flags)
    }
    return handle
  })
}

test('a copy made by the app comes back with every byte, path and empty folder', async (t) => {
  const s = scratch(t)
  const pgdata = await madeCopy(s)
  const { manifest } = await open(s)
  await unpack(s, manifest)
  const expected = snapshot(pgdata)
  for (const name of ['epg-lock', 'postmaster.pid', 'postmaster.opts']) delete expected[name]
  assert.deepEqual(snapshot(s.into), expected)
})

test('a minimal data folder, fields not known and folders that are only implied are right', async (t) => {
  const minimal = { PG_VERSION: ' 16 \r\n', 'global/pg_control': 'control' }
  const cases = [
    manifestOf(minimal, { directories: ['global'], note: 'of a later version' }),
    manifestOf(minimal, { directories: [] }),
  ]
  cases[0].files[0].note = 'also unknown'
  for (const manifest of cases) {
    const s = scratch(t)
    fs.mkdirSync(s.into) // an empty folder is as good as none
    put(s, entriesOf(manifest, minimal))
    await unpack(s, (await open(s)).manifest)
    assert.deepEqual(snapshot(s.into), {
      PG_VERSION: Buffer.from(minimal.PG_VERSION),
      global: null,
      'global/pg_control': Buffer.from('control'),
    })
  }
})

test('every file and folder is flushed, and `into` itself', async (t) => {
  const s = scratch(t)
  put(s, entriesOf(manifestOf()))
  const opened = []
  const flushed = []
  watchInto(t, s, (handle, relative, flags) => {
    opened.push(`${relative} ${flags}`)
    const sync = handle.sync.bind(handle)
    handle.sync = async () => {
      await sync()
      flushed.push(relative)
    }
  })
  await unpack(s, manifestOf())
  const folders = ['', 'base', 'base/1', 'global', 'pg_notify']
  const folderFlags = process.platform === 'win32' ? 'r+' : 'r'
  // In this order: the files, then each folder after what it holds, `into` last.
  assert.deepEqual(flushed, [...Object.keys(CONTENTS), 'pg_notify', 'global', 'base/1', 'base', ''])
  assert.deepEqual(
    opened.sort(),
    [...folders.map((name) => `${name} ${folderFlags}`), ...Object.keys(CONTENTS).map((name) => `${name} wx`)].sort(),
  )
})

test('a damaged copy is T7c, and nothing of it stays', async (t) => {
  const manifest = manifestOf()
  const all = entriesOf(manifest)
  const [first, version, control, rows] = all
  const last = (change) => [first, version, control, { ...rows, ...change }]
  const badRecord = zipBytes(all)
  badRecord[recordAt(badRecord, 2)] = 0
  const cases = {
    'an entry missing': [first, version, control],
    'an entry not listed': [...all, { name: 'pgdata/base/1/more', content: 'x' }],
    'a folder entry': [...all, { name: 'pgdata/base/' }],
    'an entry repeated': [...all, rows],
    'the manifest repeated': [...all, first],
    'an entry outside pgdata': [...all, { name: 'base/1/more', content: 'x' }],
    'an encrypted entry': last({ flags: 1 }),
    'an encrypted stored entry': last({ flags: 1, method: 0, packed: Buffer.alloc(16) }),
    'an entry packed in another way': last({ method: 12 }),
    'another size': last({ content: 'rows and more' }),
    'other bytes of the same size': last({ content: 'swor' }),
    'bad compressed data': last({ packed: Buffer.from([0xff, 0xff, 0xff]) }),
    'data shorter than declared': last({ packed: zlib.deflateRawSync('ro') }),
    'a stored entry that declares another size': last({ method: 0, size: 5 }),
    'a bad record in the directory': badRecord,
  }
  for (const [name, content] of Object.entries(cases)) {
    const s = scratch(t)
    put(s, content)
    await assert.rejects(unpack(s, manifest), { code: 'T7c' }, name)
    assertNothingWritten(s, name)
  }
})

test('a PG_VERSION that is not the version of the manifest is T7c', async (t) => {
  const s = scratch(t)
  const contents = { ...CONTENTS, PG_VERSION: '15\n' }
  put(s, entriesOf(manifestOf(contents), contents))
  await assert.rejects(unpack(s, manifestOf(contents)), { code: 'T7c' })
  assertNothingWritten(s)
})

test('a PG_VERSION declared larger than 64 MB is T7c, and is not read', async (t) => {
  const s = scratch(t)
  const manifest = manifestOf()
  manifest.files[0] = { ...manifest.files[0], bytes: 64 * MB + 1 }
  const [first, version, ...others] = entriesOf(manifest)
  put(s, [first, { ...version, size: 64 * MB + 1 }, ...others])
  const opened = t.mock.method(yauzl.ZipFile.prototype, 'openReadStreamPromise')
  await assert.rejects(unpack(s, manifest), { code: 'T7c' })
  const read = opened.mock.calls.map((call) => call.arguments[0].fileName)
  assert.deepEqual(read, ['manifest.json'])
  assertNothingWritten(s)
})

test('a file whose manifest is not the one that was opened is refused', async (t) => {
  const s = scratch(t)
  const cases = [
    [{ createdAt: '2026-01-01T00:00:00Z' }, 'T7c'],
    [{ formatVersion: 2 }, 'T7d'],
    [{ format: 'other' }, 'T7b'],
  ]
  for (const [changes, code] of cases) {
    put(s, entriesOf(manifestOf(CONTENTS, changes)))
    await assert.rejects(unpack(s, manifestOf()), { code }, code)
    assertNothingWritten(s)
  }
})

test('a file that is gone, is a folder, is another or was cut since it was opened', async (t) => {
  const s = scratch(t)
  const good = zipBytes(entriesOf(manifestOf()))
  put(s, good)
  const { manifest } = await open(s)
  fs.rmSync(s.file)
  await assert.rejects(unpack(s, manifest), { code: 'T7a' })
  fs.mkdirSync(s.file)
  await assert.rejects(unpack(s, manifest), { code: 'T7a' })
  fs.rmdirSync(s.file)
  for (const [content, code] of [
    [Buffer.from('a text'), 'T7b'],
    [good.subarray(0, good.length - 10), 'T7c'],
  ]) {
    put(s, content)
    await assert.rejects(unpack(s, manifest), { code }, code)
  }
  assertNothingWritten(s)
})

const UNSAFE_PATHS = [
  '/absolute',
  'base\\back',
  'C:drive',
  'base/name:stream',
  'base/a\u0001b',
  'base/a\u007fb',
  'base//empty',
  'base/',
  '',
  './dot',
  'base/./dot',
  '../up',
  'base/../../up',
  '..',
  'base/dot.',
  'base/space ',
  'CON',
  'base/nul.txt',
  'Com1',
  'base/LPT9.dat',
  'AUX/inside',
  'PRN',
]

test('an unsafe path, listed or only as the name of an entry, is T7c and writes nothing', async (t) => {
  for (const unsafe of UNSAFE_PATHS) {
    const s = scratch(t)
    const contents = { ...CONTENTS, [unsafe]: 'x' }
    put(s, entriesOf(manifestOf(contents), contents))
    await assert.rejects(open(s), { code: 'T7c' }, `listed ${JSON.stringify(unsafe)}`)
    await assert.rejects(unpack(s, manifestOf(contents)), { code: 'T7c' }, `listed ${JSON.stringify(unsafe)}`)
    assertNothingWritten(s, unsafe)

    for (const name of [`pgdata/${unsafe}`, unsafe]) {
      if (name === '') continue
      put(s, [...entriesOf(manifestOf()), { name, content: 'x' }])
      await assert.rejects(unpack(s, manifestOf()), { code: 'T7c' }, `entry ${JSON.stringify(name)}`)
      assertNothingWritten(s, name)
    }
  }
})

test('two paths that differ only in capitals, or one path as file and as folder, are T7c', async (t) => {
  for (const extra of [
    { 'base/1/AB': 'x', 'base/1/ab': 'y' },
    { 'base/x': 'x', 'base/x/y': 'y' },
    { 'base/X': 'x', 'base/x/y': 'y' },
    { 'BASE/1': 'x' },
  ]) {
    const s = scratch(t)
    const contents = { ...CONTENTS, ...extra }
    put(s, entriesOf(manifestOf(contents), contents))
    await assert.rejects(unpack(s, manifestOf(contents)), { code: 'T7c' }, Object.keys(extra).join(' '))
    assertNothingWritten(s)
  }
})

test('a file or a folder that the disk says is already there is T7c', async (t) => {
  // Two names that Windows treats as one: the second to be created finds the first.
  for (const [method, suffix] of [
    ['open', '1234'],
    ['mkdir', '1'],
  ]) {
    const s = scratch(t)
    put(s, entriesOf(manifestOf()))
    const real = fsp[method]
    t.mock.method(fsp, method, async (file, ...rest) => {
      if (String(file).startsWith(s.into + path.sep) && String(file).endsWith(suffix)) {
        throw systemError('EEXIST', method)
      }
      return real(file, ...rest)
    })
    await assert.rejects(unpack(s, manifestOf()), { code: 'T7c' }, method)
    assertNothingWritten(s, method)
    t.mock.restoreAll()
  }
  const s = scratch(t)
  put(s, entriesOf(manifestOf()))
  watchInto(t, s, (handle, relative) => {
    if (relative === 'PG_VERSION') fs.mkdirSync(path.join(s.into, 'global', 'pg_control'))
  })
  await assert.rejects(unpack(s, manifestOf()), { code: 'T7c' }, 'a folder where a file goes')
  assertNothingWritten(s)
})

/** Counts the bytes written to each file under `into`. */
function countWrites(t, s) {
  const written = {}
  watchInto(t, s, (handle, relative) => {
    const writeFile = handle.writeFile.bind(handle)
    handle.writeFile = async (chunk) => {
      written[relative] = (written[relative] ?? 0) + chunk.length
      await writeFile(chunk)
    }
  })
  return written
}

test('an entry that unpacks to more than listed stops, and no more than that is written', async (t) => {
  const s = scratch(t)
  const [first, version, control, rows] = entriesOf(manifestOf())
  put(s, [first, version, control, { ...rows, packed: zlib.deflateRawSync(Buffer.alloc(4 * MB)) }])
  const written = countWrites(t, s)
  await assert.rejects(unpack(s, manifestOf()), { code: 'T7c' })
  assert.ok((written['base/1/1234'] ?? 0) <= 4, `${written['base/1/1234']} bytes written`)
  assertNothingWritten(s)
})

test('the bytes are counted before each write, without relying on yauzl', async (t) => {
  const s = scratch(t)
  put(s, entriesOf(manifestOf()))
  const real = yauzl.ZipFile.prototype.openReadStreamPromise
  t.mock.method(yauzl.ZipFile.prototype, 'openReadStreamPromise', function (entry, ...rest) {
    if (entry.fileName !== 'pgdata/base/1/1234') return real.call(this, entry, ...rest)
    return Promise.resolve(Readable.from(['ro', 'ws', 'more'].map((part) => Buffer.from(part))))
  })
  const written = countWrites(t, s)
  await assert.rejects(unpack(s, manifestOf()), { code: 'T7c' })
  assert.equal(written['base/1/1234'], 4)
  assertNothingWritten(s)
})

test('an `into` that holds anything is T7f, and is not touched', async (t) => {
  const s = scratch(t)
  put(s, entriesOf(manifestOf()))
  fs.mkdirSync(path.join(s.into, 'base'), { recursive: true })
  fs.writeFileSync(path.join(s.into, 'PG_VERSION'), 'mine')
  await assert.rejects(unpack(s, manifestOf()), { code: 'T7f' })
  assert.deepEqual(snapshot(s.into), { PG_VERSION: Buffer.from('mine'), base: null })

  fs.rmSync(s.into, { recursive: true })
  fs.writeFileSync(s.into, 'a file')
  await assert.rejects(unpack(s, manifestOf()), { code: 'T7f' })
  assert.equal(fs.readFileSync(s.into, 'utf8'), 'a file')
})

test('a right copy with a name that cannot be written here is T7f, and nothing of it stays', async (t) => {
  for (const character of ['<', '>', '"', '|', '?', '*']) {
    const s = scratch(t)
    const contents = { ...CONTENTS, [`base/a${character}b`]: 'x' }
    put(s, entriesOf(manifestOf(contents), contents))
    const { manifest } = await open(s)
    await assert.rejects(unpack(s, manifest), { code: 'T7f' }, character)
    assertNothingWritten(s, character)
  }
})

test('folders missing above `into` are created and flushed, with the one that holds the first', async (t) => {
  for (const absent of [[], ['restore-work'], ['outer', 'restore-work']]) {
    const s = scratch(t)
    put(s, entriesOf(manifestOf()))
    const into = path.join(s.nest, ...absent, 'pgdata')
    const flushed = []
    const open = fsp.open
    t.mock.method(fsp, 'open', async (file, ...rest) => {
      const handle = await open(file, ...rest)
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        await sync()
        flushed.push(String(file))
      }
      return handle
    })
    await unpack(s, manifestOf(), { into })
    const above = [s.nest, ...absent.map((name, index) => path.join(s.nest, ...absent.slice(0, index + 1)))]
    const outside = flushed.filter((file) => file !== into && !file.startsWith(into + path.sep))
    assert.deepEqual(outside.sort(), above.sort(), absent.join('/'))
    assert.ok(flushed.includes(into))
    assert.equal(fs.readFileSync(path.join(into, 'base', '1', '1234'), 'utf8'), 'rows')
    t.mock.restoreAll()
  }
})

test('a file where a folder above `into` should be is T7f, and stays', async (t) => {
  const s = scratch(t)
  put(s, entriesOf(manifestOf()))
  fs.writeFileSync(path.join(s.nest, 'restore-work'), 'a file')
  const into = path.join(s.nest, 'restore-work', 'pgdata')
  await assert.rejects(unpack(s, manifestOf(), { into }), { code: 'T7f' })
  assert.equal(fs.readFileSync(path.join(s.nest, 'restore-work'), 'utf8'), 'a file')
})

/** Makes one step of the writing under `into` fail with the system code `code`. */
function failWriting(t, s, step, code) {
  const fail = async () => {
    throw systemError(code, step)
  }
  const inside = (file) => String(file).startsWith(s.into + path.sep)
  if (step.startsWith('mkdir')) {
    const mkdir = fsp.mkdir
    t.mock.method(fsp, 'mkdir', (file, ...rest) =>
      (step === 'mkdir into' ? String(file) === s.into : inside(file)) ? fail() : mkdir(file, ...rest),
    )
    return
  }
  const open = fsp.open
  t.mock.method(fsp, 'open', async (file, flags, ...rest) => {
    const isFile = inside(file) && flags === 'wx'
    const isFolder = flags !== 'wx' && (inside(file) || String(file) === s.into)
    if ((step === 'open a file' && isFile) || (step === 'open a folder' && isFolder)) return fail()
    const handle = await open(file, flags, ...rest)
    if (step === 'write' && isFile) handle.writeFile = fail
    if ((step === 'flush a file' && isFile) || (step === 'flush a folder' && isFolder)) handle.sync = fail
    if (step === 'flush into' && String(file) === s.into) handle.sync = fail
    if (step === 'flush above' && String(file) === s.nest) handle.sync = fail
    return handle
  })
}

const STEPS = [
  'mkdir into',
  'mkdir',
  'open a file',
  'write',
  'flush a file',
  'open a folder',
  'flush a folder',
  'flush into',
  'flush above',
]

const unpackedBytes = (manifest) => manifest.files.reduce((sum, file) => sum + file.bytes, 0)

test('a disk that is full at any step of the writing is T13, with the space needed and left', async (t) => {
  for (const step of STEPS) {
    const s = scratch(t)
    put(s, entriesOf(manifestOf()))
    const asked = []
    failWriting(t, s, step, 'ENOSPC')
    t.mock.method(fsp, 'statfs', async (folder) => {
      // As the system does: nothing is measured of a folder that is not there.
      if (!fs.existsSync(folder)) throw systemError('ENOENT', 'statfs')
      // Measured before what was written is removed.
      asked.push([folder, fs.existsSync(s.into) && fs.readdirSync(s.into).length > 0])
      return { bsize: 4096, bavail: 3 }
    })
    const expected = { code: 'T13', needed: unpackedBytes(manifestOf()), free: 3 * 4096 }
    await assert.rejects(unpack(s, manifestOf()), expected, step)
    const written = !['mkdir into', 'mkdir'].includes(step)
    // `into` itself, or the first folder above it that is there.
    assert.deepEqual(asked, [[step === 'mkdir into' ? s.nest : s.into, written]], step)
    assertNothingWritten(s, step)
    t.mock.restoreAll()
  }
})

test('free space that cannot be measured is given as 0', async (t) => {
  const s = scratch(t)
  put(s, entriesOf(manifestOf()))
  failWriting(t, s, 'write', 'ENOSPC')
  t.mock.method(fsp, 'statfs', async () => {
    throw systemError('EIO', 'statfs')
  })
  await assert.rejects(unpack(s, manifestOf()), { code: 'T13', free: 0 })
  assertNothingWritten(s)
})

test('writing that is refused or fails for any other reason is T7f', async (t) => {
  for (const step of STEPS) {
    for (const code of ['EPERM', 'EACCES', 'EIO']) {
      const s = scratch(t)
      put(s, entriesOf(manifestOf()))
      failWriting(t, s, step, code)
      await assert.rejects(
        unpack(s, manifestOf()),
        (error) => error.code === 'T7f' && error.cause.code === code,
        `${step} ${code}`,
      )
      assertNothingWritten(s, `${step} ${code}`)
      t.mock.restoreAll()
    }
  }
})

test('a read error in the middle of the unpacking is T7a', async (t) => {
  const cases = {
    'at the next entry': (s) => fs.existsSync(path.join(s.into, 'PG_VERSION')),
    'inside a large entry': (s) => {
      const large = path.join(s.into, 'base', '1', 'large')
      return fs.existsSync(large) && fs.statSync(large).size > 0
    },
  }
  for (const [name, failsNow] of Object.entries(cases)) {
    const s = scratch(t)
    await madeCopy(s)
    const { manifest } = await open(s)
    const real = fsp.open
    let failed = 0
    t.mock.method(fsp, 'open', async (file, ...rest) => {
      const handle = await real(file, ...rest)
      if (String(file) !== s.file) return handle
      const read = handle.read.bind(handle)
      handle.read = async (...args) => {
        if (!failsNow(s)) return read(...args)
        failed += 1
        throw systemError('EIO', 'read')
      }
      return handle
    })
    await assert.rejects(unpack(s, manifest), (error) => error.code === 'T7a' && error.cause.code === 'EIO', name)
    assert.ok(failed > 0, name)
    assertNothingWritten(s, name)
    t.mock.restoreAll()
  }
})

const isReason = (reason) => (error) => error === reason

test('an abort before the start rejects with its reason and writes nothing', async (t) => {
  const s = scratch(t)
  put(s, entriesOf(manifestOf()))
  const signal = AbortSignal.abort()
  await assert.rejects(unpack(s, manifestOf(), { signal }), isReason(signal.reason))
  assert.equal(fs.existsSync(s.into), false)
})

test('an abort inside an entry stops at the next piece', async (t) => {
  const s = scratch(t)
  await madeCopy(s)
  const { manifest } = await open(s)
  const controller = new AbortController()
  const reason = new Error('the person gave up')
  let writes = 0
  watchInto(t, s, (handle, relative) => {
    if (relative !== 'base/1/large') return
    const writeFile = handle.writeFile.bind(handle)
    handle.writeFile = async (chunk) => {
      writes += 1
      controller.abort(reason)
      await writeFile(chunk)
    }
  })
  await assert.rejects(unpack(s, manifest, { signal: controller.signal }), isReason(reason))
  assert.equal(writes, 1)
  assertNothingWritten(s)
})

test('an abort between entries, or at the last flush, leaves nothing', async (t) => {
  for (const [at, filesOpened] of [
    ['PG_VERSION', 1],
    ['', 3],
  ]) {
    const s = scratch(t)
    put(s, entriesOf(manifestOf()))
    const controller = new AbortController()
    let opened = 0
    watchInto(t, s, (handle, relative, flags) => {
      if (flags === 'wx') opened += 1
      if (relative !== at) return
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        await sync()
        controller.abort()
      }
    })
    await assert.rejects(unpack(s, manifestOf(), { signal: controller.signal }), { name: 'AbortError' }, at)
    assert.equal(opened, filesOpened, at)
    assertNothingWritten(s, at)
    t.mock.restoreAll()
  }
})

test('an abort at the flush of the folder above, the last of all, leaves an empty folder', async (t) => {
  const s = scratch(t)
  put(s, entriesOf(manifestOf()))
  const controller = new AbortController()
  const open = fsp.open
  t.mock.method(fsp, 'open', async (file, ...rest) => {
    const handle = await open(file, ...rest)
    if (String(file) !== s.nest) return handle
    const sync = handle.sync.bind(handle)
    handle.sync = async () => {
      await sync()
      controller.abort()
    }
    return handle
  })
  await assert.rejects(unpack(s, manifestOf(), { signal: controller.signal }), { name: 'AbortError' })
  assert.deepEqual(fs.readdirSync(s.into), [])
  assertNothingWritten(s)
})

test('an abort while the file is being checked writes nothing', async (t) => {
  const s = scratch(t)
  put(s, entriesOf(manifestOf()))
  const controller = new AbortController()
  const real = yauzl.ZipFile.prototype.openReadStreamPromise
  t.mock.method(yauzl.ZipFile.prototype, 'openReadStreamPromise', function (...args) {
    controller.abort()
    return real.call(this, ...args)
  })
  await assert.rejects(unpack(s, manifestOf(), { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(fs.existsSync(s.into), false)
})

test('what was written is removed only when every handle is closed, with retries', async (t) => {
  const s = scratch(t)
  put(s, entriesOf(manifestOf()))
  const open = fsp.open
  const stillOpen = new Set()
  t.mock.method(fsp, 'open', async (file, flags, ...rest) => {
    const handle = await open(file, flags, ...rest)
    stillOpen.add(handle)
    const close = handle.close.bind(handle)
    handle.close = async () => {
      await close()
      stillOpen.delete(handle)
    }
    if (String(file).endsWith('1234')) {
      handle.sync = async () => {
        throw systemError('EIO', 'fsync')
      }
    }
    return handle
  })
  const rm = fsp.rm
  const removals = []
  t.mock.method(fsp, 'rm', (file, options) => {
    removals.push([stillOpen.size, options.maxRetries > 0])
    return rm(file, options)
  })
  await assert.rejects(unpack(s, manifestOf()), { code: 'T7f' })
  assert.ok(removals.length > 0)
  for (const removal of removals) assert.deepEqual(removal, [0, true])
  assertNothingWritten(s)
})

test('a removal that fails is logged, and the first error is still the one thrown', async (t) => {
  const controller = new AbortController()
  const reason = new Error('the person gave up')
  const cases = [
    ['T13', (s) => failWriting(t, s, 'write', 'ENOSPC'), { code: 'T13' }, {}],
    [
      'an abort',
      (s) =>
        watchInto(t, s, (handle) => {
          handle.writeFile = async () => controller.abort(reason)
        }),
      isReason(reason),
      { signal: controller.signal },
    ],
  ]
  for (const [name, arrange, expected, options] of cases) {
    const s = scratch(t)
    put(s, entriesOf(manifestOf()))
    arrange(s)
    t.mock.method(fsp, 'rm', async () => {
      throw systemError('EBUSY', 'rm')
    })
    const lines = []
    await assert.rejects(unpack(s, manifestOf(), { ...options, log: (line) => lines.push(line) }), expected, name)
    assert.ok(lines.length > 0 && lines.every((line) => line.includes(s.into) && line.includes('EBUSY')), name)
    t.mock.restoreAll()
  }
})
