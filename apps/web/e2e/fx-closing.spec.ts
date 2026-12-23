import { expect, test, type Page } from '@playwright/test'
import { categoryId, pageGet, pagePost, pagePut, registerViaUi, uniqueIdentity } from './helpers.ts'

/**
 * Closing journey of the exchange-rate stage (FX-S13), against the real stack.
 *
 * <p>One fresh user holds reais, dollars and a euro expense. Without a
 * quotation every consumer keeps the native amounts, names the missing pair and
 * links to "Câmbio". After the quotations are registered through the public API
 * (never the database), each consumer shows ONE converted figure and the
 * quotation behind it: accounts, dashboard, budgets, purchase analysis,
 * insights and the annual report, and the "Câmbio" screen lists the same
 * quotations. A second user then sees none of them.
 *
 * <p>Everything is created through the public API with synthetic data. The
 * current-month quotation is dated two days before "today" (UTC), so it is never
 * a future date and never stale, whatever day the suite runs. The report lives in
 * the year before the current one, so every date is in the past.
 *
 * <p>The characters Intl puts between a symbol and its digits are NBSPs, so the
 * amounts are matched with `\s` and never typed with a literal space.
 */

const RATE = '5.20'
const RATE_ON_SCREEN = '5,20'
const YEAR = new Date().getFullYear() - 1
const REPORT_RATE_DAY = `${YEAR}-03-01`
const REPORT_RATE_ON_SCREEN = '5,00'

/** An ISO day and its dd/mm/yyyy form, `days` before today in UTC. */
function daysAgo(days: number): { iso: string; display: string } {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() - days)
  const iso = date.toISOString().slice(0, 10)
  const [year, month, day] = iso.split('-')
  return { iso, display: `${day}/${month}/${year}` }
}

/** Today in the browser's own calendar, as the other converted specs use it. */
function localToday(): string {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return `${now.getFullYear()}-${month}-${day}`
}

async function createAccount(page: Page, name: string, currency: string, openingBalance: number) {
  const response = await pagePost(page, '/accounts', {
    name,
    type: 'CHECKING',
    openingBalance,
    currency,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function createTransaction(
  page: Page,
  type: 'INCOME' | 'EXPENSE',
  category: string,
  amount: number,
  currency: string,
  date: string,
) {
  const response = await pagePost(page, '/transactions', {
    type,
    amount,
    description: 'Lançamento sintético',
    date,
    categoryId: await categoryId(page.request, category, type),
    currency,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function createRate(page: Page, rateDate: string, rate: string): Promise<number> {
  const response = await pagePost(page, '/exchange-rates', {
    from: 'USD',
    to: 'BRL',
    rateDate,
    rate,
  })
  expect(response.status(), await response.text()).toBe(201)
  return ((await response.json()) as { id: number }).id
}

test('o fechamento do câmbio: sem cotação cada tela diz o que falta; com ela, mostra o convertido e a taxa; outro usuário não vê nada', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000)
  const rateDay = daysAgo(2)
  const quotedOn = `convertido à taxa ${RATE_ON_SCREEN} de ${rateDay.display}`
  const today = localToday()

  await registerViaUi(page, uniqueIdentity('fx-closing'))
  await createAccount(page, 'Conta em reais', 'BRL', 8000)
  await createAccount(page, 'Conta em dólares', 'USD', 1200)

  await test.step('sem cotação: os valores ficam em cada moeda, o par que falta é nomeado e o link leva a Câmbio', async () => {
    await page.goto('/accounts')
    const panel = page.getByRole('region', { name: 'Saldo das contas ativas' })
    await expect(panel).toContainText(/R\$\s8\.000,00/)
    await expect(panel).toContainText(/US\$\s1\.200,00/)
    await expect(panel).toContainText('falta cotação de USD para BRL')
    // No invented sum and no converted figure.
    await expect(panel).not.toContainText(/14\.240/)
    await expect(panel).not.toContainText('convertido à taxa')

    await panel.getByRole('link', { name: /Cadastrar cotações/ }).click()
    await expect(page).toHaveURL(/\/exchange-rates$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Câmbio' })).toBeVisible()
  })

  // Data for the consumers, all through the public API.
  const food = await categoryId(page.request, 'Alimentação', 'EXPENSE')
  const budget = await pagePost(page, '/budgets', {
    month: today.slice(0, 7),
    categoryId: food,
    limitAmount: 1000,
  })
  expect(budget.ok(), await budget.text()).toBeTruthy()
  await createTransaction(page, 'EXPENSE', 'Alimentação', 400, 'BRL', today)
  await createTransaction(page, 'EXPENSE', 'Alimentação', 20, 'USD', today)

  const created = await pagePost(page, '/wishlist', {
    name: 'Câmera importada',
    priority: 'MEDIUM',
    status: 'MONITORING',
    currency: 'USD',
  })
  expect(created.ok(), await created.text()).toBeTruthy()
  const item = (await created.json()) as { id: number }
  const option = await pagePost(page, `/wishlist/${item.id}/options`, {
    merchant: 'Loja Miami',
    kind: 'CASH',
    basePrice: 100,
    shipping: 0,
    fees: 0,
  })
  expect(option.ok(), await option.text()).toBeTruthy()

  // The report year: a dollar expense that will have a rate and a euro one that never does.
  await createTransaction(page, 'EXPENSE', 'Alimentação', 120, 'USD', `${YEAR}-03-04`)
  await createTransaction(page, 'EXPENSE', 'Lazer', 40, 'EUR', `${YEAR}-03-05`)

  // The quotations, through the public API: the current one and the report's.
  const usdRateId = await createRate(page, rateDay.iso, RATE)
  await createRate(page, REPORT_RATE_DAY, '5.00')

  await test.step('contas: o saldo convertido com a taxa usada', async () => {
    await page.goto('/accounts')
    // 8.000 + 1.200 USD x 5,20 = 14.240.
    const panel = page.getByRole('region', { name: 'Saldo das contas ativas' })
    await expect(panel).toContainText(/R\$\s14\.240,00/)
    await expect(panel).toContainText(quotedOn)
    await expect(panel.getByRole('link', { name: /Cadastrar cotações/ })).toHaveCount(0)
  })

  await test.step('painel: o saldo convertido e as observações citam a mesma taxa', async () => {
    await page.goto('/accounts')
    const balances = page.getByRole('region', { name: 'Saldo das contas ativas' })
    await expect(balances).toContainText(/R\$\s14\.240,00/)
    // Each currency keeps its own row beside the converted figure.
    await expect(balances).toContainText(/US\$\s1\.200,00/)
    // The quotation is cited beside the converted figure.
    await expect(balances).toContainText(quotedOn)

    await page.goto('/month-summary')
    await page.getByRole('button', { name: /^Observações/ }).click()

    // Insights (RF-12): US$ 100 at 5,20 is a viable purchase in reais, with the rate cited.
    const insights = page.getByRole('region', { name: 'Observações' })
    await expect(insights.getByText('Analisando dados…')).toHaveCount(0)
    const viable = insights.getByRole('listitem').filter({ hasText: 'Compra viável: Câmera importada' })
    await expect(viable).toBeVisible()
    await expect(viable.getByText(/R\$\s520,00/).first()).toBeVisible()
    await expect(viable.getByText(new RegExp(`taxa ${RATE_ON_SCREEN} de ${rateDay.display}`))).toBeVisible()
  })

  await test.step('orçamentos: o consumo convertido, o restante e a taxa usada', async () => {
    await page.goto('/budgets')
    // 400 + 20 USD x 5,20 = R$ 504,00 of R$ 1.000,00: a verdict, not "incompleto".
    const row = page.getByRole('listitem').filter({ hasText: 'Alimentação' })
    await expect(row.getByText(/R\$\s504,00 de R\$\s1\.000,00/)).toBeVisible()
    await expect(row.getByText(/Restam R\$\s496,00/)).toBeVisible()
    await expect(
      row.getByText(`Convertido a ${RATE_ON_SCREEN} de ${rateDay.display} (USD para BRL)`),
    ).toBeVisible()
    await expect(row.getByText('Consumo incompleto')).toHaveCount(0)
    await expect(row.getByText('Cotação antiga')).toHaveCount(0)
  })

  await test.step('análise de compra: o item em dólar na moeda base, com a cotação citada', async () => {
    await page.goto(`/wishlist/${item.id}`)
    await expect(page.getByRole('heading', { name: 'Análise de compra' })).toBeVisible()
    const section = page.getByRole('region', { name: 'Análise de compra' })
    await expect(section.locator('.skeleton')).toHaveCount(0)
    // US$ 100 x 5,20 = R$ 520,00, beside the amount in the item's own currency.
    await expect(section.getByText(/US\$\s100,00/).first()).toBeVisible()
    await expect(section.getByText(/R\$\s520,00 na moeda base/)).toBeVisible()
    const rates = page.getByRole('region', { name: 'Cotações aplicadas' })
    await expect(rates).toContainText('USD → BRL')
    await expect(rates).toContainText(RATE_ON_SCREEN)
    await expect(rates).toContainText(rateDay.display)
  })

  await test.step('relatório anual: o convertido com a taxa e, sem cotação, o par que falta com o caminho para Câmbio', async () => {
    await page.goto(`/reports?year=${YEAR}`)
    await expect(page.getByRole('heading', { level: 1, name: 'Relatório anual' })).toBeVisible()
    const march = page.getByRole('region', { name: new RegExp(`março de ${YEAR}`, 'i') })

    // 120 USD x 5,00 = R$ 600,00, the original beside it.
    const converted = march.getByRole('row', { name: /Alimentação/ })
    await expect(converted).toContainText(/US\$\s120,00/)
    await expect(converted).toContainText(/R\$\s600,00/)
    // The quotation is listed once for the month, under "Taxas usadas", not on the row.
    await expect(march).toContainText(`convertido à taxa ${REPORT_RATE_ON_SCREEN} de 01/03/${YEAR}`)

    // The euro expense has no quotation: the native amount, the missing pair, no converted value.
    const missing = march.getByRole('row', { name: /Lazer/ })
    await expect(missing).toContainText(/40,00/)
    await expect(missing).toContainText('falta cotação de EUR para BRL')
    await expect(missing).not.toContainText('convertido à taxa')
    await expect(missing).not.toContainText(/R\$\s40,00/)

    await missing.getByRole('link', { name: /Cadastrar cotações/ }).click()
    await expect(page).toHaveURL(/\/exchange-rates$/)
    await expect(page.getByRole('heading', { level: 1, name: 'Câmbio' })).toBeVisible()
  })

  await test.step('câmbio: a tela lista as cotações registradas pela API', async () => {
    await page.goto('/exchange-rates')
    await expect(page.getByRole('heading', { level: 1, name: 'Câmbio' })).toBeVisible()
    const current = page.getByRole('row', { name: /USD → BRL/ }).filter({ hasText: rateDay.display })
    await expect(current).toContainText(`${RATE_ON_SCREEN}00`)
    const reported = page.getByRole('row', { name: /USD → BRL/ }).filter({ hasText: `01/03/${YEAR}` })
    await expect(reported).toContainText(`${REPORT_RATE_ON_SCREEN}00`)
  })

  await test.step('outro usuário: não vê as cotações, recebe 404 no id delas e continua sem cotação', async () => {
    const context = await browser.newContext({ locale: 'pt-BR' })
    const other = await context.newPage()
    try {
      await registerViaUi(other, uniqueIdentity('fx-other'))

      const list = await pageGet(other, '/exchange-rates')
      expect(list.status()).toBe(200)
      const listed = (await list.json()) as { totalElements: number; content: unknown[] }
      expect(listed.totalElements).toBe(0)
      expect(listed.content).toHaveLength(0)

      expect((await pageGet(other, `/exchange-rates/${usdRateId}`)).status()).toBe(404)
      expect((await pagePut(other, `/exchange-rates/${usdRateId}`, { rate: 99, version: 0 })).status()).toBe(404)

      // The same pair without a quotation of their own: nothing is converted.
      await createAccount(other, 'Conta em dólares', 'USD', 100)
      await other.goto('/accounts')
      const panel = other.getByRole('region', { name: 'Saldo das contas ativas' })
      await expect(panel).toContainText(/US\$\s100,00/)
      await expect(panel).toContainText('falta cotação de USD para BRL')
      await expect(panel).not.toContainText('convertido à taxa')
    } finally {
      await context.close()
    }

    // The owner's quotation is untouched by the attempts.
    const stored = await pageGet(page, `/exchange-rates/${usdRateId}`)
    expect(stored.status()).toBe(200)
    expect(((await stored.json()) as { rate: string }).rate).toBe('5.2000000000')
  })
})
