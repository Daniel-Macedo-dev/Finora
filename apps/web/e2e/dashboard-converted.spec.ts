import { expect, test, type Page } from '@playwright/test'
import { pagePost, registerViaUi } from './helpers.ts'

/**
 * Converted balances end to end (FX-S5), against the real stack.
 *
 * <p>A user holding reais and dollars first sees native amounts and a way to
 * register the missing quotation; after seeding a rate through the public API
 * the same screens show the converted figure and the quotation behind it. The
 * quotation date is two days before the API's own "today", so the run does not
 * depend on the calendar or on the machine's time zone.
 *
 * <p>The characters Intl puts between a symbol and its digits are NBSPs, so the
 * amounts are matched with `\s` and never typed with a literal space.
 */

async function createAccount(page: Page, name: string, currency: string, openingBalance: number) {
  const response = await pagePost(page, '/accounts', {
    name,
    type: 'CHECKING',
    openingBalance,
    currency,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

function daysAgo(days: number): { iso: string; display: string } {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() - days)
  const iso = date.toISOString().slice(0, 10)
  const [year, month, day] = iso.split('-')
  return { iso, display: `${day}/${month}/${year}` }
}

test('sem cotação o saldo fica em cada moeda, com o caminho para cadastrá-la; com ela, aparece convertido', async ({
  page,
}) => {
  await registerViaUi(page)
  await createAccount(page, 'Conta em reais', 'BRL', 8000)
  await createAccount(page, 'Conta em dólares', 'USD', 1200)

  // Without a quotation: native amounts, no invented sum, a link to fix it.
  await page.goto('/accounts')
  const panel = page.getByRole('region', { name: 'Saldo das contas ativas' })
  await expect(panel).toContainText(/R\$\s8\.000,00/)
  await expect(panel).toContainText(/US\$\s1\.200,00/)
  await expect(panel).toContainText('falta cotação de USD para BRL')
  await expect(panel).not.toContainText(/9\.200/)
  await expect(panel).not.toContainText(/convertido à taxa/)

  // The link leads to the quotations screen.
  await panel.getByRole('link', { name: /Cadastrar cotações/ }).click()
  await expect(page).toHaveURL(/\/exchange-rates$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Câmbio' })).toBeVisible()

  // Register the quotation through the public API, then look again.
  const rateDay = daysAgo(2)
  const seeded = await pagePost(page, '/exchange-rates', {
    from: 'USD',
    to: 'BRL',
    rateDate: rateDay.iso,
    rate: '5.20',
  })
  expect(seeded.status()).toBe(201)

  // 8.000 + 1.200 USD x 5,20 = 14.240.
  await page.goto('/accounts')
  const converted = page.getByRole('region', { name: 'Saldo das contas ativas' })
  await expect(converted).toContainText(/R\$\s14\.240,00/)
  await expect(converted).toContainText(`convertido à taxa 5,20 de ${rateDay.display}`)
  await expect(converted.getByRole('link', { name: /Cadastrar cotações/ })).toHaveCount(0)

  // The dashboard headline agrees with the accounts screen.
  await page.goto('/dashboard')
  const hero = page.getByRole('region', { name: 'Saldo em reais' })
  await expect(hero).toContainText(/R\$\s14\.240,00/)
  await expect(hero).toContainText(`convertido à taxa 5,20 de ${rateDay.display}`)
  // Each currency stays beside it, in its own value.
  await expect(hero).toContainText(/US\$\s1\.200,00/)
})

test('um usuário só com reais não vê nota de conversão', async ({ page }) => {
  await registerViaUi(page)
  await createAccount(page, 'Conta em reais', 'BRL', 2500)

  await page.goto('/accounts')
  const panel = page.getByRole('region', { name: 'Saldo das contas ativas' })
  await expect(panel).toContainText(/R\$\s2\.500,00/)
  await expect(panel).not.toContainText('convertido')
  await expect(panel.getByRole('link', { name: /Cadastrar cotações/ })).toHaveCount(0)
})
