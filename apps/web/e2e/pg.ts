import { execSync } from 'node:child_process'

let pgContainer: string | null = null

/**
 * Resolves the PostgreSQL container that e2e specs use to forge legacy rows.
 *
 * - `FINORA_PG_CONTAINER` set (non-blank): that container, always.
 * - Unset or blank with `CI` exactly `true` or `1`: the service container,
 *   found by image ancestry (CI runs a single, generated container, so the
 *   lookup is unambiguous).
 * - Anything else (including `CI=false` or `CI=0`): an error. Never guess locally: the docker-compose
 *   container is the maintainer's development database, and an ancestry lookup
 *   could match it or pick an arbitrary isolated run, so a forged UPDATE could
 *   hit the wrong database.
 */
export function resolvePgContainer(): string {
  if (pgContainer) {
    return pgContainer
  }
  const explicit = process.env.FINORA_PG_CONTAINER?.trim()
  if (explicit) {
    return (pgContainer = explicit)
  }
  if (process.env.CI !== 'true' && process.env.CI !== '1') {
    throw new Error('set FINORA_PG_CONTAINER to the isolated e2e container')
  }
  const id = execSync('docker ps -q --filter "ancestor=postgres:16.6-alpine"')
    .toString()
    .trim()
    .split('\n')[0]
  if (!id) {
    throw new Error('Contêiner PostgreSQL não encontrado para forjar crédito legado')
  }
  return (pgContainer = id)
}
