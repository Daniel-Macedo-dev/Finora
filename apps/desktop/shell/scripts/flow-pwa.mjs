// First run of the installed app: register, create data, check the PWA pieces, close gracefully.
// Usage: node scripts/flow-pwa.mjs <path to Finora.exe>
import {
  ORIGIN, VAULT_DB, closeApp, connectCdp, homeHeading, launchApp, log, pwaFacts, registerViaUi, requireExe,
  runMain, shot, startsWith, uniqueIdentity, waitForMain, waitUntil, writeState,
} from './lib.mjs'
import { UI } from './ui-texts.mjs'

await runMain('flow-pwa', async () => {
  const exe = requireExe(process.argv[2])
  const app = launchApp(exe)
  const browser = await connectCdp(app.port)
  const page = await waitForMain(browser, { shotName: 'pwa-loading' })
  log(`MAIN WINDOW after ${Date.now() - app.t0} ms at ${page.url()}`)
  const origin = new URL(page.url()).origin
  if (origin !== ORIGIN) throw new Error(`origin is ${origin}, expected ${ORIGIN}`)
  log(`PWA OK origin ${origin}`)

  // The frontend tells the app from a browser by this, and turns offline writing off.
  const userAgent = await page.evaluate(() => navigator.userAgent)
  if (!/\bElectron\//.test(userAgent)) throw new Error(`user agent has no Electron/: ${userAgent}`)
  log('PWA OK user agent names Electron')

  // register through the UI
  const identity = uniqueIdentity()
  await registerViaUi(page, identity)
  const stamp = Date.now()
  const accountName = `Conta Desktop ${stamp}`
  const description = `Compra Desktop ${stamp}`
  writeState({ identity, accountName, description })

  // one account
  await page.getByRole('link', { name: UI.accountsLink.text, exact: true }).click()
  await page.getByRole('heading', { name: UI.accountsTitle.text, level: 1 }).waitFor()
  await page.getByRole('button', { name: UI.accountNew.text }).first().click()
  const accountDialog = page.getByRole('dialog', { name: UI.accountDialog.text })
  await accountDialog.getByLabel(UI.accountName.text).fill(accountName)
  await accountDialog.getByLabel(UI.accountBalance.text).fill('1.000,00')
  await accountDialog.getByRole('button', { name: UI.accountSubmit.text }).click()
  await accountDialog.waitFor({ state: 'hidden' })
  await page.getByRole('heading', { name: accountName }).waitFor()
  log(`DATA account "${accountName}" created`)

  // one transaction on that account
  await page.goto(`${ORIGIN}/transactions`)
  // The user is new, so the list is empty: wait for its own button (see ui-texts.mjs).
  await page.getByRole('button', { name: startsWith(UI.transactionStart.text) }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel(startsWith(UI.transactionAmount.text)).fill('123,45')
  await dialog.getByLabel(UI.transactionDescription.text).fill(description)
  const category = dialog.getByLabel(UI.transactionCategory.text)
  const firstCategory = category.locator('option').nth(1)
  await firstCategory.waitFor({ state: 'attached' })
  await category.selectOption(await firstCategory.getAttribute('value'))
  await dialog.getByLabel(UI.transactionAccount.text).selectOption({ label: accountName })
  await dialog.getByRole('button', { name: UI.transactionSubmit.text }).click()
  await dialog.waitFor({ state: 'hidden' })
  await page.getByText(description).first().waitFor()
  log(`DATA transaction "${description}" created`)

  // PWA pieces (the vault DB appears once the signed-in app opens it)
  const facts = await waitUntil('service worker + vault IndexedDB', async () => {
    const found = await pwaFacts(page)
    return found.state === 'activated' && found.dbs.includes(VAULT_DB) ? found : null
  }, { timeout: 60000, interval: 1000 })
  log(`PWA OK service worker active, scope ${facts.scope}`)
  log(`PWA OK indexedDB ${JSON.stringify(facts.dbs)}`)
  if (facts.apiEntries.length > 0) throw new Error(`Cache Storage holds /api entries: ${facts.apiEntries.join(', ')}`)
  log(`PWA OK cache storage ${facts.cacheEntries} entries, none under /api`)

  await page.goto(`${ORIGIN}/dashboard`)
  // The heading is there while it still loads: the picture waits for the figure in it.
  await homeHeading(page).filter({ hasText: /Você tem\s+R\$/ }).waitFor()
  await shot(page, 'pwa-dashboard')

  await closeApp(app, browser)
  log('FLOW-PWA OK')
})
