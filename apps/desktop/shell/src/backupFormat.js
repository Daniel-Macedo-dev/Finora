'use strict'

// The format of a backup file (.finora), shared by what makes one and what opens one: a ZIP whose
// first entry is manifest.json and whose other entries are the files of the data folder, under
// pgdata/. No file system here: paths and versions are given to it.

const { compareSemver } = require('./guard')

const EXTENSION = '.finora'
const PARTIAL_SUFFIX = '.partial'
const MANIFEST_NAME = 'manifest.json'
const DATA_PREFIX = 'pgdata/'
const FORMAT = 'finora-backup'
const FORMAT_VERSION = 1
const POSTGRES_MAJOR = 16
// At the root of the data folder. They belong to the running processes, not to the data.
const EXCLUDED_FILES = ['epg-lock', 'postmaster.pid', 'postmaster.opts']
const REQUIRED_FILES = ['PG_VERSION', 'global/pg_control']

const APP_VERSION = /^\d+\.\d+\.\d+$/
const SHA256 = /^[0-9a-f]{64}$/
const FORBIDDEN_CHARS = /[\\:\u0000-\u001f\u007f-\u009f]/
const DEVICE_NAME = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(\..*)?$/i

const pad = (value) => String(value).padStart(2, '0')

/** AAAA-MM-DD-HHmm in local time. */
function localStamp(when) {
  const day = `${when.getFullYear()}-${pad(when.getMonth() + 1)}-${pad(when.getDate())}`
  return `${day}-${pad(when.getHours())}${pad(when.getMinutes())}`
}

/** The name offered to the person for a copy. */
function copyFileName(now) {
  return `Finora-copia-${localStamp(now)}${EXTENSION}`
}

/** The name of a safety copy; `attempt` 2, 3... when the name is taken. */
function safetyCopyName(now, attempt = 1) {
  const suffix = attempt > 1 ? `-${attempt}` : ''
  return `Finora-antes-de-restaurar-${localStamp(now)}${pad(now.getSeconds())}${suffix}${EXTENSION}`
}

/** UTC without milliseconds, as in 2026-12-27T19:46:26Z. */
function createdAtText(when) {
  return when.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

function isCreatedAt(value) {
  if (typeof value !== 'string') return false
  const when = new Date(value)
  return !Number.isNaN(when.getTime()) && createdAtText(when) === value
}

/** `directories` are paths; `files` are { path, bytes, sha256 }. */
function buildManifest({ appVersion, createdAt, directories, files }) {
  return {
    format: FORMAT,
    formatVersion: FORMAT_VERSION,
    appVersion,
    postgresMajor: POSTGRES_MAJOR,
    createdAt,
    directories,
    files,
  }
}

/** Whether a path, relative to the data folder and with "/", can be written inside it on Windows. */
function isSafePath(path) {
  return (
    typeof path === 'string' &&
    !FORBIDDEN_CHARS.test(path) &&
    // An empty part also covers an absolute path; a final dot also covers "." and "..".
    path.split('/').every((part) => part !== '' && !/[. ]$/.test(part) && !DEVICE_NAME.test(part))
  )
}

/**
 * True when every path is safe, none is listed twice or is both a file and a folder (capital
 * letters ignored, as Windows does), no file is one that a copy leaves out, and the files that no
 * data folder lacks are listed.
 */
function arePathsValid(directories, filePaths) {
  const all = [...directories, ...filePaths]
  if (!all.every(isSafePath)) return false
  const key = (path) => path.toLowerCase()
  const folders = new Set(directories.map(key))
  const files = new Set(filePaths.map(key))
  if (folders.size !== directories.length || files.size !== filePaths.length) return false
  if (EXCLUDED_FILES.some((name) => files.has(name))) return false // a path at the root is its name
  for (const path of all) {
    const parts = key(path).split('/')
    for (let end = 1; end < parts.length; end += 1) folders.add(parts.slice(0, end).join('/'))
  }
  return ![...files].some((path) => folders.has(path)) && REQUIRED_FILES.every((path) => filePaths.includes(path))
}

function areListsValid({ directories, files }) {
  if (!Array.isArray(directories) || !Array.isArray(files)) return false
  const sized = files.every(
    (file) =>
      Number.isSafeInteger(file?.bytes) &&
      file.bytes >= 0 &&
      typeof file.sha256 === 'string' &&
      SHA256.test(file.sha256),
  )
  return sized && arePathsValid(directories, files.map((file) => file.path))
}

/**
 * Reads the text of a manifest for the app of `appVersion`. Returns { manifest }, or { problem }
 * with the first that applies: 'NOT_A_COPY', 'NEWER' (made by a newer Finora), 'OTHER_POSTGRES'
 * or 'DAMAGED'. Fields that this version does not know are ignored.
 */
function checkManifest(text, appVersion) {
  let manifest
  try {
    manifest = JSON.parse(text)
  } catch {
    return { problem: 'NOT_A_COPY' }
  }
  if (manifest?.format !== FORMAT) return { problem: 'NOT_A_COPY' }

  const { formatVersion, postgresMajor } = manifest
  const hasVersion = typeof manifest.appVersion === 'string' && APP_VERSION.test(manifest.appVersion)
  if (
    (Number.isInteger(formatVersion) && formatVersion > FORMAT_VERSION) ||
    (hasVersion && compareSemver(manifest.appVersion, appVersion) > 0)
  ) {
    return { problem: 'NEWER' }
  }
  if (Number.isInteger(postgresMajor) && postgresMajor !== POSTGRES_MAJOR) return { problem: 'OTHER_POSTGRES' }
  if (
    formatVersion !== FORMAT_VERSION ||
    !hasVersion ||
    postgresMajor !== POSTGRES_MAJOR ||
    !isCreatedAt(manifest.createdAt) ||
    !areListsValid(manifest)
  ) {
    return { problem: 'DAMAGED' }
  }
  return { manifest }
}

module.exports = {
  EXTENSION,
  PARTIAL_SUFFIX,
  MANIFEST_NAME,
  DATA_PREFIX,
  FORMAT,
  FORMAT_VERSION,
  POSTGRES_MAJOR,
  EXCLUDED_FILES,
  copyFileName,
  safetyCopyName,
  createdAtText,
  buildManifest,
  isSafePath,
  checkManifest,
}
