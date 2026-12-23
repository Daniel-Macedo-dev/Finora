'use strict'

const fs = require('node:fs/promises')
const path = require('node:path')

const { backupDirName, hasBackupFor, selectBackupsToPrune } = require('./guard')
const { requirePostgresStopped } = require('./processes')

// Strict on purpose: a live postgres that cannot be stopped aborts the backup (no hot copy).
const defaultKillPostgres = requirePostgresStopped

const PARTIAL_SUFFIX = '.partial'

async function listNames(dir) {
  try {
    return await fs.readdir(dir)
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

/**
 * Cold copy of the PostgreSQL data directory (the API is not running) to
 * <backupsDir>/pgdata-<oldVersion>-<stamp>/, keeping the newest `keep`.
 *
 * - The copy lands in a ".partial" folder and is renamed when complete, so a
 *   crash never leaves something that looks like a good backup.
 * - A finished backup of the same old version is kept as is and no new copy is
 *   made: if the new version failed to start, a second attempt must not push
 *   the pre-update copy out of the rotation.
 *
 * - "Cold" is enforced here, not assumed: a postgres.exe orphaned by a hard
 *   kill of an old version (its postmaster.pid still names a live postgres)
 *   is stopped first, so the copy is never taken from a running database.
 *   If that postgres cannot be stopped, or a live Finora holds the data lock,
 *   the stop throws and nothing is copied, pruned or deleted.
 *   `killPostgres(pgdata, log)` is injectable for tests.
 *
 * Returns the backup path, or null when skipped. Throws when the copy fails.
 */
async function coldBackup({
  pgdata,
  backupsDir,
  oldVersion,
  now = new Date(),
  keep = 3,
  log,
  killPostgres = defaultKillPostgres,
}) {
  await fs.access(pgdata)
  killPostgres(pgdata, log)
  await fs.mkdir(backupsDir, { recursive: true })

  let names = await listNames(backupsDir)
  for (const name of names.filter((entry) => entry.endsWith(PARTIAL_SUFFIX))) {
    await fs.rm(path.join(backupsDir, name), { recursive: true, force: true })
  }
  names = names.filter((entry) => !entry.endsWith(PARTIAL_SUFFIX))

  if (hasBackupFor(names, oldVersion)) {
    log(`BACKUP SKIPPED a backup of ${oldVersion} already exists in ${backupsDir}`)
    return null
  }

  const target = path.join(backupsDir, backupDirName(oldVersion, now))
  const partial = target + PARTIAL_SUFFIX
  try {
    await fs.cp(pgdata, partial, { recursive: true, errorOnExist: true, force: false })
    await fs.rename(partial, target)
  } catch (error) {
    await fs.rm(partial, { recursive: true, force: true })
    throw error
  }
  log(`BACKUP OK ${target}`)

  for (const name of selectBackupsToPrune(await listNames(backupsDir), keep)) {
    await fs.rm(path.join(backupsDir, name), { recursive: true, force: true })
    log(`BACKUP PRUNED ${name}`)
  }
  return target
}

module.exports = { coldBackup, defaultKillPostgres }
