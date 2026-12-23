// Second run: data, vault and service worker survived the restart.
// Usage: node scripts/flow-relaunch.mjs <path to Finora.exe> [--fresh-page]
//        --fresh-page: fail if the first page is the copy marked before an update (see update-test.mjs).
import {
  ORIGIN, VAULT_DB, closeApp, connectCdp, hasStaleMark, launchApp, log, loginOnPage, pwaFacts, readState,
  requireExe, runMain, shot, waitForFirstHeading, waitForMain, waitUntil,
} from './lib.mjs'

await runMain('flow-relaunch', async () => {
  const exe = requireExe(process.argv[2])
  const { identity, accountName, description } = readState()
  const app = launchApp(exe)
  const browser = await connectCdp(app.port)
  const page = await waitForMain(browser, { shotName: 'relaunch-loading' })
  const first = await waitForFirstHeading(page)
  const usableMs = Date.now() - app.t0
  log(`first heading is the ${first} page after ${usableMs} ms`)
  if (process.argv.includes('--fresh-page')) {
    if (await hasStaleMark(page)) throw new Error('the first page is still the one cached before the update')
    log('FRESH PAGE OK the page cached before the update is gone')
  }

  // Session cookies do not survive a restart: signing in again is expected.
  if (first === 'login') {
    await loginOnPage(page, identity)
    log(`DASHBOARD after login ${Date.now() - app.t0} ms (from spawn)`)
  }

  await page.goto(`${ORIGIN}/accounts`)
  await page.getByRole('heading', { name: accountName }).waitFor({ timeout: 30000 })
  await page.goto(`${ORIGIN}/transactions`)
  await page.getByText(description).first().waitFor({ timeout: 30000 })
  log(`DATA still there: "${accountName}" and "${description}"`)

  const facts = await waitUntil('vault IndexedDB and service worker', async () => {
    const found = await pwaFacts(page)
    return found.scope && found.dbs.includes(VAULT_DB) ? found : null
  }, { timeout: 60000, interval: 1000 })
  log(`PWA OK vault ${VAULT_DB} present, service worker ${facts.state}`)
  await shot(page, 'relaunch-transactions')

  await closeApp(app, browser)
  log(`RELAUNCH OK ${usableMs}`)
})
