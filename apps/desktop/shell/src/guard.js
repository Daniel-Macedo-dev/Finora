'use strict'

// Pure functions for the downgrade guard and the backup folder rules.
// No Electron and no file system here, so node:test can cover them.

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/
const BACKUP_NAME = /^pgdata-(.+)-(\d{8}T\d{6})$/
const SAFE_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]*$/

function parseSemver(text) {
  const match = SEMVER.exec(String(text).trim())
  if (!match) return null
  return {
    numbers: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split('.') : [],
  }
}

function comparePre(a, b) {
  // A release (no identifiers) is above any of its pre-releases.
  if (a.length === 0 && b.length === 0) return 0
  if (a.length === 0) return 1
  if (b.length === 0) return -1
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    if (a[i] === undefined) return -1
    if (b[i] === undefined) return 1
    const aNumeric = /^\d+$/.test(a[i])
    const bNumeric = /^\d+$/.test(b[i])
    if (aNumeric && bNumeric) {
      const diff = Number(a[i]) - Number(b[i])
      if (diff !== 0) return Math.sign(diff)
    } else if (aNumeric) {
      return -1
    } else if (bNumeric) {
      return 1
    } else if (a[i] !== b[i]) {
      return a[i] < b[i] ? -1 : 1
    }
  }
  return 0
}

/** -1, 0 or 1. Throws TypeError when either side is not a semantic version. */
function compareSemver(a, b) {
  const left = parseSemver(a)
  const right = parseSemver(b)
  if (!left) throw new TypeError(`not a semantic version: ${a}`)
  if (!right) throw new TypeError(`not a semantic version: ${b}`)
  for (let i = 0; i < 3; i += 1) {
    if (left.numbers[i] !== right.numbers[i]) return left.numbers[i] < right.numbers[i] ? -1 : 1
  }
  return comparePre(left.pre, right.pre)
}

/**
 * What the saved lastRunVersion says about this start:
 * 'first-run' (nothing usable saved), 'same', 'upgrade' or 'downgrade'.
 * An unreadable saved value counts as no record: refusing to start forever
 * because of a damaged state file would be worse than skipping the guard once.
 */
function decideStartup(lastRunVersion, currentVersion) {
  if (typeof lastRunVersion !== 'string' || parseSemver(lastRunVersion) === null) return 'first-run'
  const order = compareSemver(lastRunVersion, currentVersion)
  if (order === 0) return 'same'
  return order < 0 ? 'upgrade' : 'downgrade'
}

function pad(value) {
  return String(value).padStart(2, '0')
}

/** pgdata-<oldVersion>-<yyyymmddThhmmss>, the stamp in UTC. */
function backupDirName(oldVersion, when) {
  if (typeof oldVersion !== 'string' || !SAFE_VERSION.test(oldVersion)) {
    throw new TypeError(`unusable version for a backup name: ${oldVersion}`)
  }
  const stamp =
    `${when.getUTCFullYear()}${pad(when.getUTCMonth() + 1)}${pad(when.getUTCDate())}` +
    `T${pad(when.getUTCHours())}${pad(when.getUTCMinutes())}${pad(when.getUTCSeconds())}`
  return `pgdata-${oldVersion}-${stamp}`
}

/** The names to delete so that only the newest `keep` backups stay. */
function selectBackupsToPrune(names, keep) {
  const backups = names
    .map((name) => ({ name, match: BACKUP_NAME.exec(name) }))
    .filter((entry) => entry.match)
    .map((entry) => ({ name: entry.name, stamp: entry.match[2] }))
    .sort((a, b) => (a.stamp === b.stamp ? a.name.localeCompare(b.name) : a.stamp.localeCompare(b.stamp)))
  return backups.slice(0, Math.max(0, backups.length - keep)).map((entry) => entry.name)
}

/** True when a finished backup of exactly this old version is already there. */
function hasBackupFor(names, oldVersion) {
  return names.some((name) => {
    const match = BACKUP_NAME.exec(name)
    return match !== null && match[1] === oldVersion
  })
}

module.exports = {
  parseSemver,
  compareSemver,
  decideStartup,
  backupDirName,
  selectBackupsToPrune,
  hasBackupFor,
  BACKUP_NAME,
}
