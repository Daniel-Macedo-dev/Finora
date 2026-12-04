import { defineConfig } from '@playwright/test'
import { isIsolatedRun, WEB_ORIGIN, WEB_PORT } from './e2e/env.ts'

/**
 * E2E suite. Expects the API (FINORA_API_URL, default localhost:8080, with PostgreSQL) to be running;
 * the production preview is built and started automatically so manifest and
 * Service Worker behavior are exercised exactly as shipped.
 */
export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  timeout: 30_000,
  reporter: [['list']],
  use: {
    baseURL: WEB_ORIGIN,
    locale: 'pt-BR',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `npm run build && npm run preview -- --host 127.0.0.1 --port ${WEB_PORT} --strictPort`,
    url: WEB_ORIGIN,
    // An isolated run must start its own preview: a reused server could proxy to another API.
    reuseExistingServer: !isIsolatedRun(),
    timeout: 60_000,
  },
})
