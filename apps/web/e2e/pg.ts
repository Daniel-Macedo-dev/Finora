import { execSync } from 'node:child_process'

let pgContainer: string | null = null

/**
 * Resolves the PostgreSQL container that e2e specs use to forge legacy rows.
 *
 * - `FINORA_PG_CONTAINER` set: that container, always.
 * - Unset on CI: the service container, found by image ancestry (CI runs a
 *   single, generated container, so the lookup is unambiguous).
 * - Unset anywhere else: an error. Never guess locally: the docker-compose
 *   container is the maintainer's development database, and an ancestry lookup
 *   could match it or pick an arbitrary isolated run, so a forged UPDATE could
 *   hit the wrong database.
 */
export function resolvePgContainer(): string {
  if (pgContainer) {
    return pgContainer
  }
  if (process.env.FINORA_PG_CONTAINER) {
    return (pgContainer = process.env.FINORA_PG_CONTAINER)
  }
  if (!process.env.CI) {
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
