/**
 * Where the e2e suite finds the API and the web preview.
 *
 * - `FINORA_API_URL`: origin of the API under test (default `http://localhost:8080`).
 * - `FINORA_WEB_PORT`: port of the production preview (default `4173`).
 *
 * The defaults match CI, so nothing needs to be set there. Set both to run
 * several isolated e2e runs on the same machine.
 */
export const API_ORIGIN = process.env.FINORA_API_URL ?? 'http://localhost:8080'
export const API = `${API_ORIGIN}/api`
export const WEB_PORT = Number(process.env.FINORA_WEB_PORT ?? 4173)
export const WEB_ORIGIN = `http://localhost:${WEB_PORT}`
