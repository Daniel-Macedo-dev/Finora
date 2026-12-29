'use strict'

// Checks a backup file (.finora) and unpacks it. The file is not trusted.
//
// Failures carry `code`, the text shown for it: T7a the file cannot be read, T7b it is not a copy,
// T7c it is damaged, T7d made by a newer Finora, T7e of another PostgreSQL, T7f it cannot be
// unpacked, T13 there is no space. The original error is the `cause`.

const { createHash } = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')

const { MANIFEST_NAME, DATA_PREFIX, checkManifest } = require('./backupFormat')
const { withZip, requireSpaceForRestore } = require('./backupMake')

const MAX_IN_MEMORY = 64 * 1024 * 1024
const LOCAL_HEADER = 0x04034b50
const HEADER_BYTES = 30
const CODES = ['T7a', 'T7b', 'T7c', 'T7d', 'T7e', 'T7f', 'T13']
const PROBLEMS = { NOT_A_COPY: 'T7b', NEWER: 'T7d', OTHER_POSTGRES: 'T7e', DAMAGED: 'T7c' }

function refusal(code, cause, details) {
  const message = cause ? `${code}: ${cause.message}` : code
  return Object.assign(new Error(message, { cause }), { code, ...details })
}

const damaged = (what) => refusal('T7c', new Error(what))

/** What an error met while reading the file means: the system's own, or a damaged file. */
function readingFailure(error) {
  if (CODES.includes(error.code)) return error
  return refusal(error.syscall ? 'T7a' : 'T7c', error)
}

/** Throws T7b unless the file starts as a ZIP whose first entry is the manifest. */
async function requireStart(file) {
  const handle = await fsp.open(file, 'r')
  try {
    const head = Buffer.alloc(HEADER_BYTES + MANIFEST_NAME.length)
    const { bytesRead } = await handle.read(head, 0, head.length, 0)
    const starts =
      bytesRead === head.length &&
      head.readUInt32LE(0) === LOCAL_HEADER &&
      head.readUInt16LE(26) === MANIFEST_NAME.length &&
      head.toString('latin1', HEADER_BYTES) === MANIFEST_NAME
    if (!starts) throw refusal('T7b')
  } finally {
    await handle.close()
  }
}

/** The manifest in `entry`, the first one of the central directory. */
async function readManifest(zip, entry, appVersion) {
  if (entry.fileName !== MANIFEST_NAME) throw refusal('T7b')
  if (entry.uncompressedSize > MAX_IN_MEMORY) throw damaged('the manifest is too large')
  const stream = await zip.openReadStreamPromise(entry)
  const { manifest, problem } = checkManifest(Buffer.concat(await stream.toArray()), appVersion)
  if (problem) throw refusal(PROBLEMS[problem])
  return manifest
}

/** The manifest of the copy in `file`; its createdAt and appVersion are also given apart. */
async function openBackup({ file, appVersion }) {
  try {
    await requireStart(file)
    const manifest = await withZip(file, async (zip) => {
      for await (const first of zip.eachEntry()) return await readManifest(zip, first, appVersion)
      throw refusal('T7b')
    })
    return { manifest, createdAt: manifest.createdAt, appVersion: manifest.appVersion }
  } catch (error) {
    throw readingFailure(error)
  }
}

/**
 * Reads the central directory and returns [entry, listed] for each file of `manifest`. Throws
 * unless the ZIP holds the manifest first and then exactly the files listed, each once, with the
 * size listed and in a form that can be read.
 */
async function listedEntries(zip, manifest, appVersion, signal) {
  const wanted = new Map(manifest.files.map((listed) => [DATA_PREFIX + listed.path, listed]))
  const entries = []
  let first = true
  for await (const entry of zip.eachEntry()) {
    signal?.throwIfAborted()
    if (first) {
      first = false
      const found = await readManifest(zip, entry, appVersion)
      if (!isDeepStrictEqual(found, manifest)) throw damaged('not the manifest of the copy that was opened')
      continue
    }
    const listed = wanted.get(entry.fileName)
    // Not decodable: encrypted, or packed in another way than stored or deflate.
    if (!listed || entry.uncompressedSize !== listed.bytes || !entry.canDecodeFileData()) {
      throw damaged(`not as listed: ${entry.fileName}`)
    }
    wanted.delete(entry.fileName)
    entries.push([entry, listed])
  }
  if (first) throw refusal('T7b')
  if (wanted.size > 0) throw damaged('entries are missing')
  return entries
}

/**
 * The folders that hold the copy, listed or implied by a path, each one once as Windows tells
 * names apart, and every one after the folder that holds it.
 */
function foldersOf({ directories, files }) {
  const folders = new Map(directories.map((folder) => [folder.toLowerCase(), folder]))
  for (const each of [...directories, ...files.map((file) => file.path)]) {
    const parts = each.split('/')
    for (let end = 1; end < parts.length; end += 1) {
      const parent = parts.slice(0, end).join('/')
      if (!folders.has(parent.toLowerCase())) folders.set(parent.toLowerCase(), parent)
    }
  }
  return [...folders.keys()].sort().map((key) => folders.get(key))
}

/**
 * What an action that writes in `into` is run through, so that its errors are never taken for
 * those of reading the file: ENOSPC is T13, with `needed` and the space left, any other is T7f.
 */
function writer(into, needed) {
  return (action) =>
    action().catch(async (cause) => {
      if (CODES.includes(cause.code)) throw cause
      if (cause.code !== 'ENOSPC') throw refusal('T7f', cause)
      throw refusal('T13', cause, { needed, free: await freeSpace(into) })
    })
}

/** The bytes left for `into`, asked of the first folder that is there; 0 when not measured. */
async function freeSpace(into) {
  const there = (await isMissing(into)) ? (await foldersAbove(into)).at(-1) : into
  return fsp.statfs(there).then(
    (disk) => disk.bavail * disk.bsize,
    () => 0,
  )
}

/** A creation that finds the name taken means two names of the copy that are one on this disk. */
const clash = (cause) => {
  throw ['EEXIST', 'EISDIR', 'ENOTDIR'].includes(cause.code) ? refusal('T7c', cause) : cause
}

/** Writes one entry to a new file, never more than the bytes listed, and flushes it. */
async function unpackEntry(zip, entry, listed, { into, postgresMajor, writing, signal }) {
  const isVersion = listed.path === 'PG_VERSION'
  if (isVersion && listed.bytes > MAX_IN_MEMORY) throw damaged('PG_VERSION is too large')
  const handle = await writing(() => fsp.open(path.join(into, listed.path), 'wx').catch(clash))
  try {
    const hash = createHash('sha256')
    const version = []
    let bytes = 0
    for await (const chunk of await zip.openReadStreamPromise(entry)) {
      signal?.throwIfAborted()
      bytes += chunk.length
      if (bytes > listed.bytes) throw damaged(`larger than listed: ${entry.fileName}`)
      hash.update(chunk)
      if (isVersion) version.push(chunk)
      await writing(() => handle.writeFile(chunk))
    }
    if (bytes !== listed.bytes || hash.digest('hex') !== listed.sha256) {
      throw damaged(`other content: ${entry.fileName}`)
    }
    if (isVersion && Buffer.concat(version).toString().trim() !== String(postgresMajor)) {
      throw damaged('PG_VERSION is not the version of the manifest')
    }
    await writing(() => handle.sync())
  } finally {
    await handle.close().catch(() => {})
  }
}

/** Flushes the list of names of a folder. Windows refuses it on a handle that cannot write. */
async function syncFolder(folder) {
  const handle = await fsp.open(folder, process.platform === 'win32' ? 'r+' : 'r')
  try {
    await handle.sync()
  } finally {
    await handle.close().catch(() => {})
  }
}

const isMissing = (folder) =>
  fsp.stat(folder).then(
    () => false,
    (cause) => cause.code === 'ENOENT',
  )

/** The folders above `into` up to the first that is there: those still missing, and that one. */
async function foldersAbove(into) {
  const above = [path.dirname(into)]
  // The root of a drive that is not there is its own parent.
  while (path.dirname(above.at(-1)) !== above.at(-1) && (await isMissing(above.at(-1)))) {
    above.push(path.dirname(above.at(-1)))
  }
  return above
}

/**
 * Creates `into` and what is missing above it, or takes it as it is when it is an empty folder.
 * Returns the folders above it to flush, so that the name of each one created, and of `into`, is
 * on disk.
 */
async function takeEmptyFolder(into, writing) {
  const above = await foldersAbove(into)
  await writing(() => fsp.mkdir(into, { recursive: true }))
  const names = await writing(() => fsp.readdir(into))
  if (names.length > 0) throw refusal('T7f', new Error(`the folder is not empty: ${into}`))
  return above
}

/** Removes what was written. What stays is logged: the first error is the one to tell. */
async function removeContent(into, log) {
  const left = (cause) => log(`UNPACK LEFT ${into}: ${cause.message}`)
  const names = await fsp.readdir(into).catch((cause) => {
    left(cause)
    return []
  })
  for (const name of names) {
    const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }
    await fsp.rm(path.join(into, name), options).catch(left)
  }
}

/**
 * Unpacks the copy in `file`, whose `manifest` openBackup gave, into the folder `into`, which must
 * be absent or empty: the files of the data folder and its empty folders. A failure or an abort of
 * `signal`, which rejects with its reason, leaves nothing in it.
 */
async function unpackBackup({ file, manifest, appVersion, into, signal, log }) {
  let taken = false
  try {
    signal?.throwIfAborted()
    await requireStart(file)
    await withZip(file, async (zip) => {
      const entries = await listedEntries(zip, manifest, appVersion, signal)
      const writing = writer(into, manifest.files.reduce((sum, listed) => sum + listed.bytes, 0))
      const above = await takeEmptyFolder(into, writing)
      taken = true
      const folders = foldersOf(manifest)
      for (const folder of folders) {
        signal?.throwIfAborted()
        await writing(() => fsp.mkdir(path.join(into, folder)).catch(clash))
      }
      const options = { into, postgresMajor: manifest.postgresMajor, writing, signal }
      for (const [entry, listed] of entries) {
        signal?.throwIfAborted()
        await unpackEntry(zip, entry, listed, options)
      }
      const inside = [...folders.reverse(), ''].map((folder) => path.join(into, folder))
      for (const folder of [...inside, ...above]) {
        signal?.throwIfAborted()
        await writing(() => syncFolder(folder))
      }
    })
    signal?.throwIfAborted()
  } catch (error) {
    // Here every handle and stream is closed.
    if (taken) await removeContent(into, log)
    signal?.throwIfAborted()
    throw readingFailure(error)
  }
}

/** Throws T13, with `needed` and `free` bytes, when the drive cannot take the restore. */
async function requireUnpackSpace({ pgdata, finoraDir, manifest, statfs }) {
  try {
    return await requireSpaceForRestore({ pgdata, finoraDir, manifest, statfs })
  } catch (cause) {
    if (cause.code !== 'NO_SPACE') throw refusal('T7f', cause)
    throw refusal('T13', cause, { needed: cause.needed, free: cause.free })
  }
}

module.exports = { openBackup, requireUnpackSpace, unpackBackup }
