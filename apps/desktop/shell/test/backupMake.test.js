'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { Readable } = require('node:stream')
const { pipeline } = require('node:stream/promises')
const zlib = require('node:zlib')
const crc32 = require('buffer-crc32') // the CRC that yazl uses
const yauzl = require('yauzl')
const yazl = require('yazl')

const format = require('../src/backupFormat')
const backup = require('../src/backupMake')

const MB = 1024 * 1024
const GB = 1024 * MB
const APP_VERSION = '1.3.2'
const DAY = 24 * 60 * 60 * 1000

function write(folder, relative, content) {
  const file = path.join(folder, relative)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

/** A small data folder and an empty folder for the copy. */
function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-copy-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const pgdata = path.join(dir, 'pgdata')
  write(pgdata, 'PG_VERSION', '16\n')
  write(pgdata, 'global/pg_control', crypto.randomBytes(8192))
  write(pgdata, 'base/1/1234', crypto.randomBytes(300 * 1024))
  write(pgdata, 'base/1/empty', '')
  write(pgdata, 'base/dados de ações/é ü ç.dat', 'linhas')
  fs.mkdirSync(path.join(pgdata, 'pg_notify'))
  fs.mkdirSync(path.join(pgdata, 'pg_wal', 'archive_status'), { recursive: true })
  write(pgdata, 'epg-lock', '')
  write(pgdata, 'postmaster.pid', 'not a pid')
  write(pgdata, 'postmaster.opts', 'options')
  const out = path.join(dir, 'out')
  fs.mkdirSync(out)
  const target = path.join(out, 'copia.finora')
  return { dir, pgdata, out, target, partial: `${target}.partial` }
}

function make(s, options = {}) {
  return backup.makeBackup({
    pgdata: s.pgdata,
    target: s.target,
    appVersion: APP_VERSION,
    log: () => {},
    requireStopped: () => false,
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

/** Extracts a copy with yauzl, as something outside the app would. */
async function extract(file, folder) {
  const zip = await yauzl.openPromise(file, { autoClose: false, strictFileNames: true })
  const names = []
  let manifest
  try {
    for await (const entry of zip.eachEntry()) {
      names.push(entry.fileName)
      const stream = await zip.openReadStreamPromise(entry)
      if (entry.fileName === 'manifest.json') {
        manifest = JSON.parse(Buffer.concat(await stream.toArray()).toString('utf8'))
        for (const directory of manifest.directories) fs.mkdirSync(path.join(folder, directory), { recursive: true })
      } else {
        const to = path.join(folder, entry.fileName.slice('pgdata/'.length))
        fs.mkdirSync(path.dirname(to), { recursive: true })
        await pipeline(stream, fs.createWriteStream(to))
      }
    }
  } finally {
    zip.close()
  }
  return { names, manifest }
}

/** Runs `change(handle)` on the handle through which the unfinished copy is written. */
function onPartial(t, change) {
  const open = fsp.open
  t.mock.method(fsp, 'open', async (file, flags, ...rest) => {
    const handle = await open(file, flags, ...rest)
    if (String(file).endsWith('.partial') && flags.startsWith('w')) change(handle)
    return handle
  })
}

/** Runs `before(count)` ahead of each opening of a source file whose path ends in `suffix`. */
function onRead(t, suffix, before) {
  const createReadStream = fs.createReadStream
  let count = 0
  t.mock.method(fs, 'createReadStream', (file, ...rest) => {
    if (String(file).endsWith(suffix)) before((count += 1), file)
    return createReadStream(file, ...rest)
  })
}

const failWith = (code) => async () => {
  throw Object.assign(new Error(code), { code })
}

/** The chosen name already has a file: a failure must leave it as it is, and no ".partial". */
async function assertFails(s, code, expected = {}) {
  fs.writeFileSync(s.target, 'the copy of yesterday')
  await assert.rejects(make(s), { code, ...expected })
  assert.equal(fs.readFileSync(s.target, 'utf8'), 'the copy of yesterday')
  assert.deepEqual(fs.readdirSync(s.out), ['copia.finora'])
}

// Round trip

test('a copy brings back every byte, path and empty folder, without the three process files', async (t) => {
  const s = scratch(t)
  // The three names stay out at the root of the data folder only.
  write(s.pgdata, 'base/postmaster.opts', 'a file of the data')
  const lines = []
  const opened = t.mock.method(fs, 'createReadStream')
  const result = await make(s, { requireStopped: undefined, log: (line) => lines.push(line) })
  const read = opened.mock.calls.map((call) => path.relative(s.pgdata, call.arguments[0]))
  t.mock.restoreAll()

  const restored = path.join(s.dir, 'restored')
  const { names, manifest } = await extract(s.target, restored)
  const expected = snapshot(s.pgdata)
  for (const name of ['epg-lock', 'postmaster.pid', 'postmaster.opts']) {
    delete expected[name]
    assert.equal(read.includes(name), false, `${name} is never read into the copy`)
  }
  assert.deepEqual(snapshot(restored), expected)

  assert.equal(names[0], 'manifest.json')
  assert.equal(names.some((name) => name.endsWith('/')), false, 'no folder entries')
  assert.deepEqual(names.slice(1), manifest.files.map((file) => `pgdata/${file.path}`))
  assert.equal(manifest.appVersion, APP_VERSION)
  for (const file of manifest.files) assert.deepEqual(Object.keys(file), ['path', 'bytes', 'sha256'])
  assert.deepEqual(result, { bytes: fs.statSync(s.target).size, manifest })
  assert.deepEqual(fs.readdirSync(s.out), ['copia.finora'])
  assert.deepEqual(lines, [`COPY OK ${s.target}`])
})

test('createdAt is the moment in which PostgreSQL is already stopped', async (t) => {
  const s = scratch(t)
  let stopped = false
  const { manifest } = await make(s, {
    requireStopped: () => {
      stopped = true
    },
    clock: () => new Date(stopped ? '2026-12-27T19:46:26.789Z' : '2000-01-01T00:00:00Z'),
  })
  assert.equal(manifest.createdAt, '2026-12-27T19:46:26Z')
})

test('a ".partial" left by an earlier run is replaced', async (t) => {
  const s = scratch(t)
  fs.writeFileSync(s.partial, crypto.randomBytes(2 * MB))
  await make(s)
  assert.deepEqual(fs.readdirSync(s.out), ['copia.finora'])
  await extract(s.target, path.join(s.dir, 'restored'))
})

// A ".partial" that is another name of the old copy: writing into it would empty the old copy.

test('a failed copy leaves the old one whole when ".partial" is a hard link to it', async (t) => {
  const s = scratch(t)
  fs.writeFileSync(s.target, 'the copy of yesterday')
  fs.linkSync(s.target, s.partial)
  onPartial(t, (handle) => {
    handle.writeFile = failWith('ENOSPC')
  })
  await assert.rejects(make(s), { code: 'NO_SPACE' })
  assert.equal(fs.readFileSync(s.target, 'utf8'), 'the copy of yesterday')
  assert.deepEqual(fs.readdirSync(s.out), ['copia.finora'])
})

test('a successful copy does not write through a hard link either', async (t) => {
  const s = scratch(t)
  const kept = path.join(s.out, 'kept.finora')
  fs.writeFileSync(s.target, 'the copy of yesterday')
  fs.linkSync(s.target, kept)
  fs.linkSync(s.target, s.partial)
  await make(s)
  assert.equal(fs.readFileSync(kept, 'utf8'), 'the copy of yesterday')
  await extract(s.target, path.join(s.dir, 'restored'))
})

test('a symbolic link as ".partial" is replaced, not followed', async (t) => {
  const s = scratch(t)
  fs.writeFileSync(s.target, 'the copy of yesterday')
  try {
    fs.symlinkSync(s.target, s.partial, 'file')
  } catch (error) {
    if (error.code !== 'EPERM') throw error
    return t.skip('this account cannot create symbolic links to files')
  }
  onPartial(t, (handle) => {
    handle.writeFile = failWith('ENOSPC')
  })
  await assert.rejects(make(s), { code: 'NO_SPACE' })
  assert.equal(fs.readFileSync(s.target, 'utf8'), 'the copy of yesterday')
  assert.deepEqual(fs.readdirSync(s.out), ['copia.finora'])
})

// A chosen file that is a link to ".partial": removing ".partial" would remove the old copy.

test('a chosen file that is a link to its own ".partial" is refused, and its bytes stay', async (t) => {
  for (const chain of [false, true]) {
    const s = scratch(t)
    fs.writeFileSync(s.partial, 'the copy of yesterday')
    const middle = chain ? path.join(s.out, 'middle') : s.target
    try {
      fs.symlinkSync(s.partial, middle, 'file')
      if (chain) fs.symlinkSync(middle, s.target, 'file')
    } catch (error) {
      if (error.code !== 'EPERM') throw error
      return t.skip('this account cannot create symbolic links to files')
    }
    await assert.rejects(make(s), { code: 'OTHER' })
    assert.equal(fs.readFileSync(s.target, 'utf8'), 'the copy of yesterday')
  }
})

/**
 * Makes the chosen file look like a link, without one on disk: `lstat` says that it is, and
 * `realpath` of it gives what `leadsTo` returns.
 */
function asLink(t, s, leadsTo) {
  const { lstat, realpath } = fsp
  t.mock.method(fsp, 'lstat', async (file, ...rest) => {
    const stats = await lstat(file, ...rest)
    if (String(file) === s.target) stats.isSymbolicLink = () => true
    return stats
  })
  t.mock.method(fsp, 'realpath', (file, ...rest) =>
    String(file) === s.target ? leadsTo(realpath) : realpath(file, ...rest),
  )
}

/** The only bytes are in ".partial", and the chosen name stands for the link to it. */
function linkToPartial(t) {
  const s = scratch(t)
  fs.writeFileSync(s.partial, 'the copy of yesterday')
  fs.writeFileSync(s.target, 'stands for the link')
  return s
}

function assertUntouched(s) {
  assert.equal(fs.readFileSync(s.partial, 'utf8'), 'the copy of yesterday')
  assert.equal(fs.readFileSync(s.target, 'utf8'), 'stands for the link')
}

test('nothing is removed when the chosen file leads to ".partial", whatever would happen next', async (t) => {
  const later = {
    nothing: () => {},
    'no space': () =>
      onPartial(t, (handle) => {
        handle.writeFile = failWith('ENOSPC')
      }),
    'a data folder that cannot be listed': () => t.mock.method(fsp, 'readdir', failWith('EPERM')),
  }
  for (const [name, arrange] of Object.entries(later)) {
    const s = linkToPartial(t)
    // In capital letters: the same place on this system.
    asLink(t, s, async (realpath) => (await realpath(s.partial)).toUpperCase())
    arrange()
    await assert.rejects(make(s), { code: 'OTHER' }, name)
    assertUntouched(s)
    t.mock.restoreAll()
  }
})

test('nothing is removed when the app cannot tell where the chosen file leads', async (t) => {
  const cases = [
    ['lstat', 'target', 'EPERM', 'NO_PERMISSION'],
    ['lstat', 'target', 'EIO', 'OTHER'],
    ['realpath', 'target', 'EACCES', 'NO_PERMISSION'],
    ['realpath', 'target', 'ELOOP', 'OTHER'],
    ['realpath', 'partial', 'EPERM', 'NO_PERMISSION'],
    ['realpath', 'partial', 'EIO', 'OTHER'],
  ]
  for (const [method, of, system, code] of cases) {
    const s = linkToPartial(t)
    asLink(t, s, async (realpath) => realpath(s.partial))
    const real = fsp[method]
    t.mock.method(fsp, method, (file, ...rest) => (String(file) === s[of] ? failWith(system)() : real(file, ...rest)))
    await assert.rejects(make(s), (error) => error.code === code && error.cause.code === system, `${method} ${of}`)
    assertUntouched(s)
    t.mock.restoreAll()
  }
})

test('a chosen file that is a link to any other place, or to nothing, is replaced by the copy', async (t) => {
  const places = {
    'another file': (s) => async (realpath) => realpath(path.join(s.pgdata, 'PG_VERSION')),
    nothing: () => failWith('ENOENT'),
  }
  for (const [name, place] of Object.entries(places)) {
    for (const partial of [false, true]) {
      const s = scratch(t)
      fs.writeFileSync(s.target, 'stands for the link')
      if (partial) fs.writeFileSync(s.partial, 'left by a power cut')
      asLink(t, s, place(s))
      await make(s)
      t.mock.restoreAll()
      assert.deepEqual(fs.readdirSync(s.out), ['copia.finora'], name)
      await extract(s.target, path.join(s.dir, 'restored'))
    }
  }
})

// ZIP64. A real file above 4 GB would take gigabytes and minutes, so the two halves are proven
// apart: the library is told the size of every entry (from which it chooses ZIP64 by itself), and
// an archive written entirely in the ZIP64 form passes the check and comes back.

test('every file is declared with its size, so that one above 4 GB is written as ZIP64', async (t) => {
  const s = scratch(t)
  const declared = {}
  const add = yazl.ZipFile.prototype.addReadStreamLazy
  t.mock.method(yazl.ZipFile.prototype, 'addReadStreamLazy', function (name, options, open) {
    declared[name] = options.size
    return add.call(this, name, options, open)
  })
  const { manifest } = await make(s)
  assert.deepEqual(declared, Object.fromEntries(manifest.files.map((file) => [`pgdata/${file.path}`, file.bytes])))
})

/** Makes every ZIP written from here on use the ZIP64 form for all that it holds. */
function forceZip64(t) {
  const { addReadStreamLazy, end } = yazl.ZipFile.prototype
  t.mock.method(yazl.ZipFile.prototype, 'addReadStreamLazy', function (name, options, open) {
    return addReadStreamLazy.call(this, name, { ...options, forceZip64Format: true }, open)
  })
  t.mock.method(yazl.ZipFile.prototype, 'end', function () {
    return end.call(this, { forceZip64Format: true })
  })
}

test('a copy written in the ZIP64 form passes the check and comes back', async (t) => {
  const s = scratch(t)
  forceZip64(t)
  await make(s)
  const zip64EndOfCentralDirectory = Buffer.from([0x50, 0x4b, 0x06, 0x06])
  assert.ok(fs.readFileSync(s.target).includes(zip64EndOfCentralDirectory))
  const restored = path.join(s.dir, 'restored')
  await extract(s.target, restored)
  assert.deepEqual(fs.readFileSync(path.join(restored, 'base/1/1234')), fs.readFileSync(path.join(s.pgdata, 'base/1/1234')))
})

/** Makes one source file look and read as `size` bytes of zeros, none of them on disk. */
function simulate(t, suffix, size) {
  const block = Buffer.alloc(8 * MB)
  function* zeros() {
    for (let left = size; left > 0; left -= block.length) yield block.subarray(0, Math.min(left, block.length))
  }
  const { lstat } = fsp
  const { createReadStream } = fs
  t.mock.method(fsp, 'lstat', async (file, ...rest) => {
    const stats = await lstat(file, ...rest)
    if (String(file).endsWith(suffix)) stats.size = size
    return stats
  })
  t.mock.method(fs, 'createReadStream', (file, ...rest) =>
    String(file).endsWith(suffix) ? Readable.from(zeros(), { objectMode: false }) : createReadStream(file, ...rest),
  )
}

/**
 * Cuts the work that does not depend on sizes, so that 4 GiB pass in seconds: the hash of the
 * copy becomes a count of its bytes, the CRC of the ZIP (which the check does not read) is not
 * taken, the packing is the lightest and the unpacking hands out larger pieces.
 */
function onlySizes(t) {
  // Replaced by assignment: a mock of the runner keeps the arguments of every call, and with them
  // every block of the 4 GiB.
  const replace = (object, name, value) => {
    const original = object[name]
    object[name] = value
    t.after(() => {
      object[name] = original
    })
  }
  const hash = Object.getPrototypeOf(crypto.createHash('sha256'))
  replace(hash, 'update', function (chunk) {
    this.counted = (this.counted ?? 0) + chunk.length
    return this
  })
  replace(hash, 'digest', function () {
    return String(this.counted ?? 0).padStart(64, '0')
  })
  replace(crc32, 'unsigned', () => 0)
  const add = yazl.ZipFile.prototype.addReadStreamLazy
  t.mock.method(yazl.ZipFile.prototype, 'addReadStreamLazy', function (name, options, open) {
    return add.call(this, name, { ...options, compressionLevel: 1 }, open)
  })
  const { createInflateRaw } = zlib
  t.mock.method(zlib, 'createInflateRaw', () => createInflateRaw({ chunkSize: 4 * MB }))
}

test('a file of more than 4 GiB goes into the copy as ZIP64 and passes the check', { timeout: 300_000 }, async (t) => {
  const s = scratch(t)
  const size = 4 * GB + 1
  simulate(t, '1234', size)
  onlySizes(t)

  const { manifest, bytes } = await make(s)

  assert.equal(manifest.files.find((file) => file.path === 'base/1/1234').bytes, size)
  assert.ok(bytes < 100 * MB, 'zeros pack small')
  await backup.withZip(s.target, async (zip) => {
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName !== 'pgdata/base/1/1234') continue
      assert.equal(entry.uncompressedSize, size)
      assert.ok(entry.extraFields.some((field) => field.id === 0x0001), 'its sizes are in the ZIP64 field')
      return
    }
    assert.fail('the large entry is not there')
  })
})

// A failure at each point leaves the chosen file as it was

test('a failure while writing leaves the chosen file as it was', async (t) => {
  const s = scratch(t)
  onPartial(t, (handle) => {
    handle.writeFile = failWith('ENOSPC')
  })
  await assertFails(s, 'NO_SPACE')
})

test('a failure while flushing leaves the chosen file as it was', async (t) => {
  const s = scratch(t)
  onPartial(t, (handle) => {
    handle.sync = failWith('EIO')
  })
  await assertFails(s, 'OTHER')
})

test('a finished file that does not pass the check never takes the chosen name', async (t) => {
  const s = scratch(t)
  onPartial(t, (handle) => {
    const sync = handle.sync.bind(handle)
    handle.sync = async () => {
      await handle.truncate(1000)
      await sync()
    }
  })
  await assertFails(s, 'OTHER')
})

test('a rename that is refused leaves the chosen file as it was', async (t) => {
  const s = scratch(t)
  t.mock.method(fsp, 'rename', failWith('EPERM'))
  await assertFails(s, 'NO_PERMISSION')
})

test('the file is flushed, then checked, and only then takes the chosen name', async (t) => {
  const s = scratch(t)
  const order = []
  const { open, rename } = fsp
  t.mock.method(fsp, 'open', async (file, flags, ...rest) => {
    const handle = await open(file, flags, ...rest)
    if (String(file) === s.partial) {
      order.push(`open ${flags}`)
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        order.push('flush')
        await sync()
      }
    }
    return handle
  })
  t.mock.method(fsp, 'rename', async (from, to) => {
    order.push('rename')
    await rename(from, to)
  })
  await make(s)
  // 'wx': the copy is always a new file, never one that another name may share.
  assert.deepEqual(order, ['open wx', 'flush', 'open r', 'rename'])
})

// The source during the copy

test('a file changed while it is copied makes the copy fail', { timeout: 30_000 }, async (t) => {
  for (const changed of [crypto.randomBytes(300 * 1024), Buffer.from('shorter')]) {
    const s = scratch(t)
    onRead(t, '1234', (count) => {
      if (count === 2) write(s.pgdata, 'base/1/1234', changed)
    })
    // Caught while it is streamed into the copy, before the check of the finished file.
    await assertFails(s, 'OTHER', { message: /changed during the copy: base\/1\/1234/ })
    t.mock.restoreAll()
  }
})

test('a file that disappears during the copy makes it fail, and not as a destination problem', { timeout: 30_000 }, async (t) => {
  for (const at of [1, 2]) {
    const s = scratch(t)
    onRead(t, '1234', (count, file) => {
      if (count === at) fs.rmSync(file)
    })
    await assertFails(s, 'OTHER')
    t.mock.restoreAll()
  }
})

test('files and folders that appear or go away after they were copied make the copy fail', async (t) => {
  const changes = [
    (pgdata) => write(pgdata, 'base/1/new', 'x'),
    (pgdata) => fs.mkdirSync(path.join(pgdata, 'pg_new'), { recursive: true }),
    (pgdata) => fs.rmSync(path.join(pgdata, 'pg_notify'), { recursive: true, force: true }),
    (pgdata) => fs.appendFileSync(path.join(pgdata, 'PG_VERSION'), ' '),
  ]
  for (const change of changes) {
    const s = scratch(t)
    onPartial(t, (handle) => {
      const sync = handle.sync.bind(handle)
      handle.sync = async () => {
        change(s.pgdata)
        await sync()
      }
    })
    await assertFails(s, 'OTHER')
    t.mock.restoreAll()
  }
})

test('a file replaced by another of the same size after it was copied makes the copy fail', async (t) => {
  const s = scratch(t)
  const file = path.join(s.pgdata, 'base/1/1234')
  const before = new Date(Date.now() - 60_000)
  fs.utimesSync(file, before, before)
  onPartial(t, (handle) => {
    const sync = handle.sync.bind(handle)
    handle.sync = async () => {
      fs.writeFileSync(file, crypto.randomBytes(300 * 1024))
      await sync()
    }
  })
  await assertFails(s, 'OTHER', { message: /the data folder changed/ })
})

test('a link inside the data folder makes the copy fail', async (t) => {
  const s = scratch(t)
  const elsewhere = path.join(s.dir, 'elsewhere')
  write(elsewhere, 'file', 'not part of the data')
  fs.symlinkSync(elsewhere, path.join(s.pgdata, 'base', 'link'), 'junction')
  await assertFails(s, 'OTHER')
})

// Only a regular file at the root, with one of the three names, stays out

const PROCESS_FILES = ['epg-lock', 'postmaster.pid', 'postmaster.opts']

/** Replaces the process file of that name, capital letters aside, with nothing. */
function withoutProcessFile(t, name) {
  const s = scratch(t)
  fs.rmSync(path.join(s.pgdata, name.toLowerCase()))
  return s
}

test('a folder with the name of a process file is copied like any folder', async (t) => {
  for (const name of [...PROCESS_FILES, 'Epg-Lock']) {
    const s = withoutProcessFile(t, name)
    write(s.pgdata, `${name}/inside`, 'data')
    const { manifest } = await make(s)
    assert.ok(manifest.directories.includes(name), name)
    const restored = path.join(s.dir, 'restored')
    await extract(s.target, restored)
    assert.equal(fs.readFileSync(path.join(restored, name, 'inside'), 'utf8'), 'data', name)
  }
})

test('a link with the name of a process file fails like any link', async (t) => {
  for (const name of PROCESS_FILES) {
    const s = withoutProcessFile(t, name)
    fs.mkdirSync(path.join(s.dir, 'elsewhere'))
    fs.symlinkSync(path.join(s.dir, 'elsewhere'), path.join(s.pgdata, name), 'junction')
    await assertFails(s, 'OTHER', { message: /a link or a special file/ })
  }
})

test('the three names are told apart without capital letters', async (t) => {
  for (const name of ['EPG-LOCK', 'Postmaster.PID', 'postmaster.Opts']) {
    const s = withoutProcessFile(t, name)
    write(s.pgdata, name, 'of a process')
    const { manifest } = await make(s)
    assert.equal(manifest.files.some((file) => file.path === name), false, name)
  }
})

// PostgreSQL must be stopped

/** Nothing of the data folder is read, and nothing at the destination is touched. */
async function assertDataInUse(t, s, options) {
  const spies = [t.mock.method(fsp, 'readdir'), t.mock.method(fsp, 'lstat'), t.mock.method(fs, 'createReadStream')]
  const opened = t.mock.method(fsp, 'open')
  fs.writeFileSync(s.partial, 'left by a power cut')
  await assert.rejects(make(s, options), { code: 'DATA_IN_USE' })
  for (const spy of [...spies, opened]) assert.equal(spy.mock.callCount(), 0)
  assert.deepEqual(fs.readdirSync(s.out), ['copia.finora.partial'])
}

test('PostgreSQL that cannot be stopped is DATA_IN_USE, although its error has no code', async (t) => {
  const s = scratch(t)
  await assertDataInUse(t, s, {
    requireStopped: () => {
      throw new Error('PostgreSQL (pid 4242) is still running and could not be stopped')
    },
  })
})

test('a held data lock is DATA_IN_USE, with the real check', async (t) => {
  const s = scratch(t)
  t.mock.method(fs, 'readSync', () => {
    throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
  })
  await assertDataInUse(t, s, { requireStopped: undefined })
})

// Error codes

test('an error writing in the destination is told apart by its cause', async (t) => {
  const cases = [
    ['ENOSPC', 'NO_SPACE'],
    ['EACCES', 'NO_PERMISSION'],
    ['EPERM', 'NO_PERMISSION'],
    ['EROFS', 'NO_PERMISSION'],
    ['EIO', 'OTHER'],
  ]
  for (const [system, code] of cases) {
    const s = scratch(t)
    const open = fsp.open
    t.mock.method(fsp, 'open', (file, flags, ...rest) =>
      flags.startsWith('w') ? failWith(system)() : open(file, flags, ...rest),
    )
    await assert.rejects(make(s), (error) => error.code === code && error.cause.code === system, system)
    t.mock.restoreAll()
  }
})

/** Fails the opening of the finished file for its check, or else what is read from it. */
function failCheck(t, system, at) {
  const open = fsp.open
  t.mock.method(fsp, 'open', async (file, flags, ...rest) => {
    const reading = String(file).endsWith('.partial') && flags === 'r'
    if (reading && at === 'open') return failWith(system)()
    const handle = await open(file, flags, ...rest)
    if (reading) handle.read = failWith(system)
    return handle
  })
}

test('a finished file that cannot be read back is told by its cause, as when it is written', async (t) => {
  const cases = [
    ['EACCES', 'NO_PERMISSION'],
    ['EPERM', 'NO_PERMISSION'],
    ['EIO', 'OTHER'],
  ]
  for (const at of ['open', 'read']) {
    for (const [system, code] of cases) {
      const s = scratch(t)
      failCheck(t, system, at)
      await assertFails(s, code)
      t.mock.restoreAll()
    }
  }
})

test('a drive removed before the finished file is read back is TARGET_GONE', async (t) => {
  const s = scratch(t)
  const stat = fsp.stat
  t.mock.method(fsp, 'stat', (file, ...rest) =>
    String(file) === s.out ? failWith('ENOENT')() : stat(file, ...rest),
  )
  failCheck(t, 'ENOENT', 'open')
  await assert.rejects(make(s), { code: 'TARGET_GONE' })
})

test('a destination folder that does not exist is TARGET_GONE, and is not created', async (t) => {
  const s = scratch(t)
  const target = path.join(s.dir, 'removed', 'copia.finora')
  await assert.rejects(make(s, { target }), { code: 'TARGET_GONE' })
  assert.equal(fs.existsSync(path.dirname(target)), false)
})

test('a drive removed while writing is TARGET_GONE', async (t) => {
  const s = scratch(t)
  const stat = fsp.stat
  let removed = false
  t.mock.method(fsp, 'stat', (file, ...rest) =>
    removed && String(file) === s.out ? failWith('ENOENT')() : stat(file, ...rest),
  )
  onPartial(t, (handle) => {
    handle.writeFile = () => {
      removed = true
      return failWith('EIO')()
    }
  })
  await assert.rejects(make(s), { code: 'TARGET_GONE' })
})

test('a read error in the data folder is OTHER, never a destination problem', { timeout: 30_000 }, async (t) => {
  // The first opening takes the hash, the second one goes into the copy.
  for (const at of [1, 2]) {
    const s = scratch(t)
    const createReadStream = fs.createReadStream
    let count = 0
    t.mock.method(fs, 'createReadStream', (file, ...rest) => {
      const stream = createReadStream(file, ...rest)
      if (String(file).endsWith('1234') && (count += 1) === at) {
        stream.destroy(Object.assign(new Error('EACCES'), { code: 'EACCES' }))
      }
      return stream
    })
    fs.writeFileSync(s.target, 'the copy of yesterday')
    await assert.rejects(make(s), (error) => error.code === 'OTHER' && error.cause.code === 'EACCES')
    assert.equal(fs.readFileSync(s.target, 'utf8'), 'the copy of yesterday')
    assert.deepEqual(fs.readdirSync(s.out), ['copia.finora'])
    t.mock.restoreAll()
  }
})

test('a data folder that cannot be listed is OTHER', async (t) => {
  const s = scratch(t)
  t.mock.method(fsp, 'readdir', failWith('EPERM'))
  await assert.rejects(make(s), { code: 'OTHER' })
})

// The check of a finished file

const sha256 = (content) => crypto.createHash('sha256').update(content).digest('hex')

const CONTENTS = { PG_VERSION: '16\n', 'global/pg_control': 'control', 'base/1/1234': 'rows' }

function manifestOf(contents) {
  return format.buildManifest({
    appVersion: APP_VERSION,
    createdAt: '2026-12-27T19:46:26Z',
    directories: ['base', 'base/1', 'global'],
    files: Object.entries(contents).map(([file, content]) => ({
      path: file,
      bytes: Buffer.byteLength(content),
      sha256: sha256(content),
    })),
  })
}

/** Writes a ZIP with the given [name, content] entries; a null content is a folder entry. */
async function zipOf(file, entries) {
  const zip = new yazl.ZipFile()
  for (const [name, content] of entries) {
    if (content === null) zip.addEmptyDirectory(name)
    else zip.addBuffer(Buffer.from(content), name)
  }
  zip.end()
  await pipeline(zip.outputStream, fs.createWriteStream(file))
}

function entriesOf(manifest, contents) {
  return [
    ['manifest.json', JSON.stringify(manifest)],
    ...Object.entries(contents).map(([name, content]) => [`pgdata/${name}`, content]),
  ]
}

test('a finished file that is what was asked for passes the check', async (t) => {
  const s = scratch(t)
  const contents = { ...CONTENTS, PG_VERSION: ' 16 \r\n' }
  const manifest = manifestOf(contents)
  await zipOf(s.target, entriesOf(manifest, contents))
  await backup.checkBackupFile(s.target, manifest, APP_VERSION)
})

test('a finished file that was altered or damaged is rejected', async (t) => {
  const s = scratch(t)
  const manifest = manifestOf(CONTENTS)
  const good = entriesOf(manifest, CONTENTS)
  const replaced = (name, content) => good.map((entry) => (entry[0] === name ? [name, content] : entry))
  const cases = {
    'no entries': [],
    'manifest not first': [good[1], good[0], ...good.slice(2)],
    'manifest of another copy': replaced('manifest.json', JSON.stringify({ ...manifest, createdAt: '2026-01-01T00:00:00Z' })),
    'manifest that is not JSON': replaced('manifest.json', '{'),
    'an entry missing': good.slice(0, -1),
    'an entry not listed': [...good, ['pgdata/base/1/more', 'x']],
    'an entry repeated': [...good, good.at(-1)],
    'a folder entry': [...good, ['pgdata/base/', null]],
    'other bytes of the same size': replaced('pgdata/base/1/1234', 'swor'),
    'another size': replaced('pgdata/base/1/1234', 'rows and more'),
  }
  for (const [name, entries] of Object.entries(cases)) {
    await zipOf(s.target, entries)
    await assert.rejects(backup.checkBackupFile(s.target, manifest, APP_VERSION), Error, name)
  }
})

test('the check rejects a PG_VERSION that is not the one of the manifest', async (t) => {
  const s = scratch(t)
  const contents = { ...CONTENTS, PG_VERSION: '15\n' }
  const manifest = manifestOf(contents)
  await zipOf(s.target, entriesOf(manifest, contents))
  await assert.rejects(backup.checkBackupFile(s.target, manifest, APP_VERSION), /PG_VERSION/)
})

test('the check rejects unsafe paths although the list and the entries agree', async (t) => {
  const s = scratch(t)
  const contents = { ...CONTENTS, 'base/CON': 'x' }
  const manifest = manifestOf(contents)
  await zipOf(s.target, entriesOf(manifest, contents))
  await assert.rejects(backup.checkBackupFile(s.target, manifest, APP_VERSION), /manifest/)
})

test('the check rejects an encrypted entry, another packing, a cut file and what is not a ZIP', async (t) => {
  const s = scratch(t)
  const manifest = manifestOf(CONTENTS)
  await zipOf(s.target, entriesOf(manifest, CONTENTS))
  const good = fs.readFileSync(s.target)
  // The record of the second entry in the central directory: flags at 8, packing method at 10.
  const header = Buffer.from([0x50, 0x4b, 0x01, 0x02])
  const second = good.indexOf(header, good.indexOf(header) + 1)
  const patched = (offset, value) => {
    const copy = Buffer.from(good)
    copy.writeUInt16LE(value, second + offset)
    return copy
  }
  const cases = {
    encrypted: patched(8, good.readUInt16LE(second + 8) | 1),
    'another packing': patched(10, 12),
    cut: good.subarray(0, good.length - 30),
    'not a ZIP': Buffer.from('rows'),
  }
  for (const [name, content] of Object.entries(cases)) {
    fs.writeFileSync(s.target, content)
    await assert.rejects(backup.checkBackupFile(s.target, manifest, APP_VERSION), Error, name)
  }
})

test('a damaged ZIP that points outside the file is refused, and never ends the process', { timeout: 120_000 }, async (t) => {
  const s = scratch(t)
  fs.rmSync(path.join(s.pgdata, 'base'), { recursive: true })
  forceZip64(t)
  const { manifest } = await make(s)
  t.mock.restoreAll()
  const good = fs.readFileSync(s.target)

  // Every damaged file stays in the folder, ahead of the two valid ones: one listing at the end
  // has to get past all of them.
  const safety = path.join(s.dir, 'restore-safety')
  fs.mkdirSync(safety)
  const valid = ['b.finora', 'c.finora'].map((name) => path.join(safety, name))
  for (const file of valid) fs.writeFileSync(file, good)
  const damaged = []
  const damage = (at, value) => {
    const copy = Buffer.from(good)
    copy[at] = value
    damaged.push(path.join(safety, `a-${damaged.length}.finora`))
    fs.writeFileSync(damaged.at(-1), copy)
    return damaged.at(-1)
  }
  const check = (file) => backup.checkBackupFile(file, manifest, APP_VERSION)

  // The high bytes of the offset in the ZIP64 locator: a position far outside the file.
  for (const fromEnd of [27, 28]) {
    await assert.rejects(check(damage(good.length - fromEnd, 0xff)), /outside the file/)
  }

  // The other place that holds a position: the offset of each entry, in the ZIP64 field of its
  // record in the central directory (id 1, 24 bytes: two sizes and then the offset).
  const zip64Field = Buffer.from([0x01, 0x00, 0x18, 0x00])
  const directory = good.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]))
  let records = 0
  for (let at = good.indexOf(zip64Field, directory); at !== -1; at = good.indexOf(zip64Field, at + 1)) {
    records += 1
    await assert.rejects(check(damage(at + zip64Field.length + 23, 0xff)), /outside the file/)
  }
  assert.equal(records, manifest.files.length) // the entries of the data; the manifest is not forced

  // Every byte of the three records that end the file.
  for (let at = good.length - 98; at < good.length; at += 1) {
    // Some bytes are not read, so the check may pass: what matters is that it ends.
    for (const value of new Set([0xff, good[at] ^ 0xff])) await check(damage(at, value)).catch(() => {})
  }

  const listed = (await backup.listSafetyCopies(safety, APP_VERSION)).map((copy) => copy.path)
  assert.deepEqual(listed.filter((file) => !damaged.includes(file)), valid)
})

// Entry streams that are still open when the ZIP is closed

/** A ZIP with one entry stored and one deflated, each read from the file in many pieces. */
async function twoPackings(t) {
  const { out } = scratch(t)
  const file = path.join(out, 'two.zip')
  const zip = new yazl.ZipFile()
  zip.addBuffer(crypto.randomBytes(MB), 'stored', { compress: false })
  zip.addBuffer(crypto.randomBytes(MB), 'deflated')
  zip.end()
  await pipeline(zip.outputStream, fs.createWriteStream(file))
  return file
}

async function entryOf(zip, name) {
  for await (const entry of zip.eachEntry()) if (entry.fileName === name) return entry
}

/** Long enough for an error that comes late: one that nothing catches fails the test. */
const late = () => new Promise((resolve) => setTimeout(resolve, 200))

test('a stream that is opened and not read ends quietly, whether the reader returns or throws', async (t) => {
  const file = await twoPackings(t)
  for (const name of ['stored', 'deflated']) {
    for (const thrown of [undefined, new Error('the reader gave up')]) {
      let stream
      const result = backup.withZip(file, async (zip) => {
        stream = await zip.openReadStreamPromise(await entryOf(zip, name))
        if (thrown) throw thrown
        return 'done'
      })
      if (thrown) await assert.rejects(result, thrown)
      else assert.equal(await result, 'done')
      await late()
      assert.equal(stream.destroyed, true, name)
    }
  }
})

test('a stream that is still being opened when the ZIP is closed ends quietly', async (t) => {
  const file = await twoPackings(t)
  for (const name of ['stored', 'deflated']) {
    for (const thrown of [undefined, new Error('the reader gave up')]) {
      let opening
      const result = backup.withZip(file, async (zip) => {
        const entry = await entryOf(zip, name)
        opening = zip.openReadStreamPromise(entry)
        if (thrown) throw thrown
        return 'done'
      })
      if (thrown) await assert.rejects(result, thrown)
      else assert.equal(await result, 'done')
      const stream = await opening
      await late()
      assert.equal(stream.destroyed, true, name)
    }
  }
})

test('a stream that is still being read when the ZIP is closed fails its read', { timeout: 30_000 }, async (t) => {
  const file = await twoPackings(t)
  for (const name of ['stored', 'deflated']) {
    let reading
    await backup.withZip(file, async (zip) => {
      const stream = await zip.openReadStreamPromise(await entryOf(zip, name))
      reading = assert.rejects(stream.toArray(), Error, name)
    })
    await reading
    await late()
  }
})

test('damaged data in a stream that nobody reads yet fails the read that comes later', { timeout: 30_000 }, async (t) => {
  const file = await twoPackings(t)
  const bytes = fs.readFileSync(file)
  // The first byte of the deflated data (after its name in the local header): no such block type.
  bytes[bytes.indexOf('deflated') + 'deflated'.length] = 0xff
  fs.writeFileSync(file, bytes)
  await backup.withZip(file, async (zip) => {
    const stream = await zip.openReadStreamPromise(await entryOf(zip, 'deflated'))
    await late()
    await assert.rejects(stream.toArray(), Error)
  })
})

// Space

const freeBytes = (free, asked = []) => async (folder) => {
  asked.push(folder)
  return { bsize: 1, bavail: free }
}

function sizeOf(folder) {
  return Object.values(snapshot(folder)).reduce((sum, content) => sum + (content?.length ?? 0), 0)
}

async function assertSpaceLimit(ask, needed) {
  assert.deepEqual(await ask(freeBytes(needed)), { needed, free: needed })
  await assert.rejects(ask(freeBytes(needed - 1)), { code: 'NO_SPACE', needed, free: needed - 1 })
}

test('a copy needs the size of the data folder and 50 MB on the drive of the chosen file', async (t) => {
  const s = scratch(t)
  const needed = sizeOf(s.pgdata) + 50 * MB
  await assertSpaceLimit((statfs) => backup.requireSpaceForCopy({ pgdata: s.pgdata, target: s.target, statfs }), needed)
  const asked = []
  await backup.requireSpaceForCopy({ pgdata: s.pgdata, target: s.target, statfs: freeBytes(needed, asked) })
  assert.deepEqual(asked, [s.out], 'measured once')
})

test('free space is counted in blocks of the drive', async (t) => {
  const s = scratch(t)
  const statfs = async () => ({ bsize: 4096, bavail: 1_000_000 })
  const { free } = await backup.requireSpaceForCopy({ pgdata: s.pgdata, target: s.target, statfs })
  assert.equal(free, 4_096_000_000)
})

test('a restore needs the data folder, twice the files of the manifest and 50 MB', async (t) => {
  const s = scratch(t)
  const manifest = { files: [{ bytes: 5 * GB }, { bytes: 7 }] }
  const ask = (pgdata) => (statfs) => backup.requireSpaceForRestore({ pgdata, finoraDir: s.dir, manifest, statfs })
  await assertSpaceLimit(ask(s.pgdata), sizeOf(s.pgdata) + 2 * (5 * GB + 7) + 50 * MB)
  await assertSpaceLimit(ask(path.join(s.dir, 'no data yet')), 2 * (5 * GB + 7) + 50 * MB)
})

test('the size of a data folder in use is read although files come and go', async (t) => {
  const s = scratch(t)
  const lstat = fsp.lstat
  t.mock.method(fsp, 'lstat', (file, ...rest) =>
    String(file).endsWith('1234') ? failWith('ENOENT')() : lstat(file, ...rest),
  )
  const statfs = freeBytes(GB)
  const { needed } = await backup.requireSpaceForCopy({ pgdata: s.pgdata, target: s.target, statfs })
  assert.equal(needed, sizeOf(s.pgdata) - 300 * 1024 + 50 * MB)
})

/** The needed space when each `lstat` of one file fails with the next code given; null succeeds. */
async function neededWithLstat(t, codes) {
  const s = scratch(t)
  const lstat = fsp.lstat
  let calls = 0
  t.mock.method(fsp, 'lstat', (file, ...rest) => {
    if (!String(file).endsWith('1234')) return lstat(file, ...rest)
    const code = codes[Math.min(calls, codes.length - 1)]
    calls += 1
    return code ? failWith(code)() : lstat(file, ...rest)
  })
  const request = backup.requireSpaceForCopy({ pgdata: s.pgdata, target: s.target, statfs: freeBytes(GB) })
  const needed = await request.then((space) => space.needed)
  t.mock.restoreAll()
  return { missing: sizeOf(s.pgdata) + 50 * MB - needed, calls }
}

test('a size that cannot be read for a moment is read again, and counted', async (t) => {
  assert.deepEqual(await neededWithLstat(t, ['EPERM', null]), { missing: 0, calls: 2 })
})

test('a file is left out of the size only after a second try', async (t) => {
  const size = 300 * 1024
  assert.deepEqual(await neededWithLstat(t, ['EPERM', 'EPERM']), { missing: size, calls: 2 })
  assert.deepEqual(await neededWithLstat(t, ['EPERM', 'ENOENT']), { missing: size, calls: 2 })
})

test('any other error on a size is OTHER, also on the second try', async (t) => {
  for (const codes of [['EACCES'], ['EPERM', 'EIO']]) {
    await assert.rejects(neededWithLstat(t, codes), { code: 'OTHER' })
    t.mock.restoreAll()
  }
})

test('measuring the space of a destination that is gone is TARGET_GONE', async (t) => {
  const s = scratch(t)
  const target = path.join(s.dir, 'removed', 'copia.finora')
  await assert.rejects(backup.requireSpaceForCopy({ pgdata: s.pgdata, target }), { code: 'TARGET_GONE' })
})

test('needed and file sizes are rounded up, free space down', () => {
  const texts = (bytes) => [backup.sizeTextUp(bytes), backup.sizeTextDown(bytes)]
  assert.deepEqual(texts(Math.round(0.4 * MB)), ['1 MB', '0 MB'])
  assert.deepEqual(texts(512 * MB), ['512 MB', '512 MB'])
  assert.deepEqual(texts(Math.round(1023.2 * MB)), ['1,0 GB', '1023 MB'])
  assert.deepEqual(texts(1024 * MB), ['1,0 GB', '1,0 GB'])
  assert.deepEqual(texts(1536 * MB), ['1,5 GB', '1,5 GB'])
  assert.deepEqual(texts(Math.round(1.55 * GB)), ['1,6 GB', '1,5 GB'])
})

// Safety copies

const NOW = new Date('2026-12-27T12:00:00Z')

const ago = (days) => new Date(NOW.getTime() - days * DAY)

/** Safety copies as real files: where a file is, and not how its path is written, tells it apart. */
function safetyFolder(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'finora-copy-test-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const folder = path.join(dir, 'restore-safety')
  fs.mkdirSync(folder)
  const copyOf = (name, days) => {
    const file = path.join(folder, `${name}.finora`)
    fs.writeFileSync(file, name)
    return { path: file, createdAt: format.createdAtText(ago(days)) }
  }
  return { dir, folder, copyOf }
}

const namesToDelete = (copies, keep = []) =>
  backup
    .safetyCopiesToDelete(copies, { now: NOW, keep })
    .map((file) => path.basename(file, '.finora'))
    .sort()

test('the three newest safety copies and those of the last 30 days stay', (t) => {
  const { copyOf } = safetyFolder(t)
  const old = [copyOf('a', 40), copyOf('b', 50), copyOf('c', 60), copyOf('d', 70), copyOf('e', 80)]
  assert.deepEqual(namesToDelete(old), ['d', 'e'])
  const recent = [copyOf('a', 0), copyOf('b', 1), copyOf('c', 2), copyOf('d', 29), copyOf('e', 31)]
  assert.deepEqual(namesToDelete(recent), ['e'])
  assert.deepEqual(namesToDelete([1, 2, 3, 4, 5].map((day) => copyOf(`day ${day}`, day))), [])
})

test('of equal dates the greater name is the newer, so -2 and -10 are newer', (t) => {
  const { copyOf } = safetyFolder(t)
  const base = 'Finora-antes-de-restaurar-2026-11-01-120000'
  const copies = [copyOf('new', 40), copyOf('newer', 39), copyOf(base, 41), copyOf(`${base}-2`, 41)]
  assert.deepEqual(namesToDelete(copies), [base])
  assert.deepEqual(namesToDelete([...copies, copyOf(`${base}-10`, 41)]), [base, `${base}-2`])
})

test('the safety copy just made and the one just restored stay, however old', (t) => {
  const { copyOf } = safetyFolder(t)
  const made = copyOf('made', 90)
  const restored = copyOf('restored', 100)
  const copies = [copyOf('a', 40), copyOf('b', 50), copyOf('c', 60), copyOf('d', 70), made, restored]
  assert.deepEqual(namesToDelete(copies, [made.path, restored.path]), ['d'])
})

/** Four old copies and, older than all of them, the one just restored. */
function withRestored(t) {
  const safety = safetyFolder(t)
  const { copyOf } = safety
  const restored = copyOf('restored', 100)
  const copies = [copyOf('a', 40), copyOf('b', 50), copyOf('c', 60), copyOf('d', 70), restored]
  return { ...safety, copies, restored: restored.path }
}

test('the restored copy stays when it is named by another path of the same file', (t) => {
  const { dir, folder, copies, restored } = withRestored(t)
  const junction = path.join(dir, 'junction')
  fs.symlinkSync(folder, junction, 'junction')
  const throughJunction = path.join(junction, 'restored.finora')
  const others = [throughJunction, `\\\\?\\${restored}`, `\\\\?\\${throughJunction}`, restored.toUpperCase()]
  // The long form, where the temporary folder is given by its 8.3 short name (and the same otherwise).
  others.push(fs.realpathSync.native(restored))
  for (const other of others) assert.deepEqual(namesToDelete(copies, [other]), ['d'], other)
  // The same when the copies were listed through the other path.
  const listed = copies.map((copy) => ({ ...copy, path: path.join(junction, path.basename(copy.path)) }))
  assert.deepEqual(namesToDelete(listed, [restored]), ['d'])
})

test('an empty value in keep stands for a copy that was not made', (t) => {
  const { copies, restored } = withRestored(t)
  for (const none of [undefined, null, '']) assert.deepEqual(namesToDelete(copies, [none, restored]), ['d'])
  assert.deepEqual(namesToDelete(copies, [undefined]), ['d', 'restored'])
})

test('nothing is deleted when a copy that must stay cannot be found', (t) => {
  const { dir, folder, copies, restored } = withRestored(t)
  const gone = path.join(folder, 'gone.finora')
  for (const keep of [[gone], [path.join(dir, 'no folder', 'restored.finora')], [restored, gone], [42]]) {
    assert.deepEqual(namesToDelete(copies, keep), [], String(keep))
  }
})

test('a listed copy that cannot be found is neither counted nor deleted', (t) => {
  const { copyOf } = safetyFolder(t)
  const copies = [copyOf('a', 40), copyOf('b', 50), copyOf('c', 60), copyOf('d', 70), copyOf('e', 80)]
  fs.rmSync(copies[0].path)
  fs.rmSync(copies[4].path)
  assert.deepEqual(namesToDelete(copies), [])
})

test('only copies whose manifest can be read are listed; the rest is neither counted nor deleted', async (t) => {
  const s = scratch(t)
  const safety = path.join(s.dir, 'restore-safety')
  fs.mkdirSync(path.join(safety, 'pgdata-2026-01-01-000000'), { recursive: true })
  fs.mkdirSync(path.join(safety, 'folder.finora'))
  write(safety, 'broken.finora', 'not a ZIP')
  write(safety, 'unfinished.finora.partial', 'half')
  write(safety, 'notes.txt', 'text')
  await zipOf(path.join(safety, 'other.finora'), [['readme', 'another ZIP']])
  await zipOf(path.join(safety, 'bad manifest.finora'), [['manifest.json', '{"format":"other"}']])

  const made = {}
  for (const [name, days] of [['just', 0], ['d29', 29], ['tie', 31], ['tie-2', 31], ['old', 60], ['restored', 100]]) {
    made[name] = path.join(safety, `${name}.finora`)
    await make(s, { target: made[name], clock: () => ago(days) })
  }

  const listed = await backup.listSafetyCopies(safety, APP_VERSION)
  assert.deepEqual(
    Object.fromEntries(listed.map((copy) => [path.basename(copy.path, '.finora'), copy.createdAt])),
    Object.fromEntries(
      [['just', 0], ['d29', 29], ['tie', 31], ['tie-2', 31], ['old', 60], ['restored', 100]].map(([name, days]) => [
        name,
        format.createdAtText(ago(days)),
      ]),
    ),
  )
  const deleted = backup.safetyCopiesToDelete(listed, { now: NOW, keep: [made.just, made.restored] })
  assert.deepEqual(deleted.sort(), [made.old, made.tie].sort())
})

test('a safety folder that does not exist has no copies', async (t) => {
  const s = scratch(t)
  assert.deepEqual(await backup.listSafetyCopies(path.join(s.dir, 'restore-safety'), APP_VERSION), [])
})
