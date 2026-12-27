import { defineConfig } from '@playwright/test'
import { beforeBuild, BUILD, requireBuild } from './e2e/screens.ts'

/**
 * The screen captures (npm run shots; see docs/testing.md). No server and no
 * build: the browser is answered from the files already in dist.
 */
process.env.VISUAL_QA ??= '1'
requireBuild(BUILD, 'Run "npm run build" first.')
beforeBuild()

export default defineConfig({
  testDir: './e2e',
  testMatch: 'screens.spec.ts',
  outputDir: 'test-results/screens',
  fullyParallel: true,
  workers: 1,
  timeout: 60_000,
  reporter: [['list'], ['./e2e/screens.ts']],
  use: { actionTimeout: 5_000 },
})
