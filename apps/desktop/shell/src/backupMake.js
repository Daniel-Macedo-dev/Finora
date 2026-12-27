'use strict'

// Makes a backup file of the data folder and checks it, tells the space that a copy or a restore
// needs and which safety copies may go.
//
// Failures carry `code`. NO_SPACE, NO_PERMISSION and TARGET_GONE describe the destination only;
// DATA_IN_USE is a data folder that PostgreSQL may still be using; everything else is OTHER. The
// original error is the `cause`.

const { createHash } = require('node:crypto')
const fs = require('node:fs')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { pipeline, Transform } = require('node:stream')
const { finished } = require('node:stream/promises')
const { isDeepStrictEqual } = require('node:util')
const yauzl = require('yauzl')
const yazl = require('yazl')

const {
  EXTENSION,
  PARTIAL_SUFFIX,
  MANIFEST_NAME,
  DATA_PREFIX,
  EXCLUDED_FILES,
  createdAtText,
  buildManifest,
  checkManifest,
} = require('./backupFormat')
const { requirePostgresStopped } = require('./processes')

const MB = 1024 * 1024
const GB = 1024 * MB
const SPACE_MARGIN = 50 * MB
const NEWEST_KEPT = 3
const RECENT_MS = 30 * 24 * 60 * 60 * 1000
const CODES = ['NO_SPACE', 'NO_PERMISSION', 'TARGET_GONE', 'DATA_IN_USE', 'OTHER']

function failure(code, cause, details) {
  const message = cause ? `${code}: ${cause.message}` : code
  return Object.assign(new Error(message, { cause }), { code, ...details })
}

/** Whether the folder of the destination disappeared, as when its drive is removed. */
async function isGone(folder) {
  try {
    await fsp.stat(folder)
    return false
  } catch (error) {
    return error.code !== 'EACCES' && error.code !== 'EPERM'
  }
}

/** What an error in writing to, or measuring, the folder of the destination means. */
async function destinationFailure(folder, cause) {
  if (cause.code === 'ENOSPC') return failure('NO_SPACE', cause)
  if (await isGone(folder)) return failure('TARGET_GONE', cause)
  if (['EACCES', 'EPERM', 'EROFS'].includes(cause.code)) return failure('NO_PERMISSION', cause)
  return failure('OTHER', cause)
}

/** The folders and the files, with their sizes, that go into a copy. A link fails. */
async function listData(pgdata) {
  const directories = []
  const files = []
  async function walk(prefix) {
    for (const name of (await fsp.readdir(path.join(pgdata, prefix))).sort()) {
      const relative = prefix ? `${prefix}/${name}` : name
      if (EXCLUDED_FILES.includes(relative)) continue
      const stats = await fsp.lstat(path.join(pgdata, relative))
      if (stats.isDirectory()) {
        directories.push(relative)
        await walk(relative)
      } else if (stats.isFile()) {
        files.push({ path: relative, bytes: stats.size })
      } else {
        throw new Error(`a link or a special file in the data folder: ${relative}`)
      }
    }
  }
  await walk('')
  return { directories, files }
}

async function digest(chunks) {
  const hash = createHash('sha256')
  let bytes = 0
  for await (const chunk of chunks) {
    hash.update(chunk)
    bytes += chunk.length
  }
  return { bytes, sha256: hash.digest('hex') }
}

/** Passes a file on, and fails at its end unless it is still the one whose hash was taken. */
function unchanged(file) {
  const hash = createHash('sha256')
  return new Transform({
    transform(chunk, encoding, callback) {
      hash.update(chunk)
      callback(null, chunk)
    },
    flush(callback) {
      callback(hash.digest('hex') === file.sha256 ? null : new Error(`changed during the copy: ${file.path}`))
    },
  })
}

/** Writes the manifest and then the files to `partial`, and flushes it. Returns its size. */
async function writeZip(pgdata, manifest, partial, destination) {
  const handle = await destination(() => fsp.open(partial, 'w'))
  const zip = new yazl.ZipFile()
  // yazl does not pass on the errors of what it reads. They end the output, so that nothing waits.
  zip.on('error', (error) => zip.outputStream.destroy(error))
  let source
  let bytes = 0
  try {
    zip.addBuffer(Buffer.from(JSON.stringify(manifest)), MANIFEST_NAME)
    for (const file of manifest.files) {
      // The size makes yazl use ZIP64 for a file that needs it.
      zip.addReadStreamLazy(DATA_PREFIX + file.path, { size: file.bytes }, (done) => {
        if (zip.outputStream.destroyed) return
        source = fs.createReadStream(path.join(pgdata, file.path))
        const checked = pipeline(source, unchanged(file), (error) => {
          if (error) zip.emit('error', error)
        })
        done(null, checked)
      })
    }
    zip.end()
    for await (const chunk of zip.outputStream) {
      await destination(() => handle.writeFile(chunk))
      bytes += chunk.length
    }
    await destination(() => handle.sync())
    return bytes
  } finally {
    if (source) await finished(source.destroy()).catch(() => {})
    await handle.close().catch(() => {})
  }
}

/** Opens a ZIP and gives it to `read`. The file is closed when this returns. */
async function withZip(file, read) {
  const handle = await fsp.open(file, 'r')
  try {
    return await read(await yauzl.fromFdPromise(handle.fd, { strictFileNames: true }))
  } finally {
    await handle.close()
  }
}

/** The manifest in this entry, or undefined when it is not one that this app accepts. */
async function manifestIn(zip, entry, appVersion) {
  if (entry.fileName !== MANIFEST_NAME) return undefined
  const stream = await zip.openReadStreamPromise(entry)
  return checkManifest(Buffer.concat(await stream.toArray()), appVersion).manifest
}

/**
 * Throws unless `file` is whole, follows the rules of a copy and holds exactly what `manifest`
 * lists: the manifest first, then each file once, with its size and hash.
 */
async function checkBackupFile(file, manifest, appVersion) {
  await withZip(file, async (zip) => {
    const expected = new Map(manifest.files.map((listed) => [DATA_PREFIX + listed.path, listed]))
    let first = true
    // yauzl refuses to open an encrypted entry or one packed in another way than stored or deflate,
    // and fails a stream whose length is not the size that its entry declares.
    for await (const entry of zip.eachEntry()) {
      if (first) {
        first = false
        if (!isDeepStrictEqual(await manifestIn(zip, entry, appVersion), manifest)) {
          throw new Error('the first entry is not the manifest of this copy')
        }
        continue
      }
      const listed = expected.get(entry.fileName)
      if (!listed || entry.uncompressedSize !== listed.bytes) throw new Error(`not as listed: ${entry.fileName}`)
      expected.delete(entry.fileName)
      const stream = await zip.openReadStreamPromise(entry)
      const isVersion = listed.path === 'PG_VERSION'
      const content = isVersion ? await stream.toArray() : stream
      if ((await digest(content)).sha256 !== listed.sha256) throw new Error(`other content: ${entry.fileName}`)
      if (isVersion && Buffer.concat(content).toString().trim() !== String(manifest.postgresMajor)) {
        throw new Error('PG_VERSION is not the version of the manifest')
      }
    }
    if (first || expected.size > 0) throw new Error('entries are missing')
  })
}

/**
 * Makes a copy of the data folder in the file `target`, replacing one that is there. The folder of
 * `target` must exist. Nothing is read while PostgreSQL may be running. The copy is written to
 * `<target>.partial`, flushed and checked, and only then renamed; a failure removes it and leaves
 * `target` as it was. Returns { bytes, manifest }, `bytes` being the size of the file.
 */
async function makeBackup({
  pgdata,
  target,
  appVersion,
  log,
  clock = () => new Date(),
  requireStopped = requirePostgresStopped,
}) {
  try {
    requireStopped(pgdata, log)
  } catch (cause) {
    throw failure('DATA_IN_USE', cause)
  }
  const createdAt = createdAtText(clock())
  const partial = target + PARTIAL_SUFFIX
  const folder = path.dirname(target)
  const destination = (action) =>
    action().catch(async (cause) => {
      throw await destinationFailure(folder, cause)
    })
  try {
    // The manifest is the first entry, so every hash is taken before anything is written.
    const found = await listData(pgdata)
    const files = []
    for (const file of found.files) {
      files.push({ path: file.path, ...(await digest(fs.createReadStream(path.join(pgdata, file.path)))) })
    }
    const manifest = buildManifest({ appVersion, createdAt, directories: found.directories, files })
    const bytes = await writeZip(pgdata, manifest, partial, destination)
    if (!isDeepStrictEqual(await listData(pgdata), found)) throw new Error('the data folder changed during the copy')
    await checkBackupFile(partial, manifest, appVersion).catch(async (cause) => {
      throw failure((await isGone(folder)) ? 'TARGET_GONE' : 'OTHER', cause)
    })
    await destination(() => fsp.rename(partial, target))
    log(`COPY OK ${target}`)
    return { bytes, manifest }
  } catch (error) {
    await fsp.rm(partial, { force: true }).catch((cause) => log(`COPY PARTIAL LEFT ${partial}: ${cause.message}`))
    throw CODES.includes(error.code) ? error : failure('OTHER', error)
  }
}

/** The size of all files under a folder, 0 when there is none. PostgreSQL may be using it. */
async function folderSize(folder) {
  let entries
  try {
    entries = await fsp.readdir(folder, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return 0
    throw error
  }
  let total = 0
  for (const entry of entries) {
    const file = path.join(folder, entry.name)
    if (entry.isDirectory()) {
      total += await folderSize(file)
      continue
    }
    try {
      total += (await fsp.lstat(file)).size
    } catch (error) {
      // Removed since it was listed (Windows says EPERM while that is still going on).
      if (error.code !== 'ENOENT' && error.code !== 'EPERM') throw error
    }
  }
  return total
}

async function dataSize(pgdata) {
  try {
    return await folderSize(pgdata)
  } catch (cause) {
    throw failure('OTHER', cause)
  }
}

async function requireSpace(folder, needed, statfs) {
  let stats
  try {
    stats = await statfs(folder)
  } catch (cause) {
    throw await destinationFailure(folder, cause)
  }
  const free = stats.bavail * stats.bsize
  if (free < needed) throw failure('NO_SPACE', undefined, { needed, free })
  return { needed, free }
}

/** Throws NO_SPACE, with `needed` and `free` bytes, when the drive of `target` cannot take a copy. */
async function requireSpaceForCopy({ pgdata, target, statfs = fsp.statfs }) {
  return requireSpace(path.dirname(target), (await dataSize(pgdata)) + SPACE_MARGIN, statfs)
}

/**
 * The same for restoring the copy of `manifest` on the drive of the Finora directory: room for the
 * safety copy, the unpacked data, and migrations and new indexes.
 */
async function requireSpaceForRestore({ pgdata, finoraDir, manifest, statfs = fsp.statfs }) {
  const unpacked = manifest.files.reduce((sum, file) => sum + file.bytes, 0)
  return requireSpace(finoraDir, (await dataSize(pgdata)) + 2 * unpacked + SPACE_MARGIN, statfs)
}

function sizeText(bytes, round) {
  const megabytes = round(bytes / MB)
  if (megabytes < 1024) return `${megabytes} MB`
  return `${(round((bytes * 10) / GB) / 10).toFixed(1).replace('.', ',')} GB`
}

/** The text of a needed space or of the size of a file. */
const sizeTextUp = (bytes) => sizeText(bytes, Math.ceil)
/** The text of a free space. */
const sizeTextDown = (bytes) => sizeText(bytes, Math.floor)

/** { path, createdAt } of each backup file in `folder` whose manifest can be read. */
async function listSafetyCopies(folder, appVersion) {
  let entries
  try {
    entries = await fsp.readdir(folder, { withFileTypes: true })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw failure('OTHER', error)
  }
  const copies = []
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.toLowerCase().endsWith(EXTENSION)) continue
    const file = path.join(folder, entry.name)
    const manifest = await withZip(file, async (zip) => {
      for await (const first of zip.eachEntry()) return await manifestIn(zip, first, appVersion)
    }).catch(() => undefined)
    if (manifest) copies.push({ path: file, createdAt: manifest.createdAt })
  }
  return copies
}

/**
 * The paths of the safety copies to delete. The 3 newest stay (of equal dates, the greater name is
 * the newer), and those of the last 30 days, and those of `keep`: the one just made and the one
 * just restored.
 */
function safetyCopiesToDelete(copies, { now, keep }) {
  const samePlace = (file) => path.resolve(file).toLowerCase()
  const kept = new Set(keep.map(samePlace))
  const name = (copy) => path.parse(copy.path).name
  return [...copies]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || name(b).localeCompare(name(a), 'en', { numeric: true }))
    .slice(NEWEST_KEPT)
    .filter((copy) => Date.parse(copy.createdAt) < now.getTime() - RECENT_MS && !kept.has(samePlace(copy.path)))
    .map((copy) => copy.path)
}

module.exports = {
  makeBackup,
  checkBackupFile,
  requireSpaceForCopy,
  requireSpaceForRestore,
  sizeTextUp,
  sizeTextDown,
  listSafetyCopies,
  safetyCopiesToDelete,
}
