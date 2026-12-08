/**
 * Where the e2e suite finds the API and the web preview.
 *
 * - `FINORA_API_URL`: origin of the API under test (default `http://localhost:8080`;
 *   blank means default, trailing slashes are dropped).
 * - `FINORA_WEB_PORT`: port of the production preview (default `4173`; blank means
 *   default, anything that is not an integer from 1 to 65535 is an error).
 *
 * The defaults match CI, so nothing needs to be set there. Set both to run
 * several isolated e2e runs on the same machine; `isIsolatedRun` tells the
 * Playwright config that such a run must never reuse a server it did not start.
 */
export function parseApiOrigin(value: string | undefined): string {
  return (value?.trim() ?? '').replace(/\/+$/, '') || 'http://localhost:8080'
}

export function parseWebPort(value: string | undefined): number {
  const text = value?.trim()
  if (!text) {
    return 4173
  }
  const port = Number(text)
  if (!/^\d+$/.test(text) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`FINORA_WEB_PORT must be an integer from 1 to 65535, got "${text}"`)
  }
  return port
}

export function isIsolatedRun(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.FINORA_API_URL?.trim()) || Boolean(env.FINORA_WEB_PORT?.trim())
}

export const API_ORIGIN = parseApiOrigin(process.env.FINORA_API_URL)
export const API = `${API_ORIGIN}/api`
export const WEB_PORT = parseWebPort(process.env.FINORA_WEB_PORT)
export const WEB_ORIGIN = `http://localhost:${WEB_PORT}`
