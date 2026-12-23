import { expect, test, type Page } from '@playwright/test'
import { pageGet, pagePost, registerViaUi } from './helpers.ts'

/**
 * Insights computed on converted operands (RF-12), and withheld when the rate
 * behind them is older than 30 days (RF-18), in a browser.
 *
 * <p>Everything is created through the public API; the dashboard only presents
 * what the server returned. The two ways a rule can be held back are checked
 * apart, because they ask the person for different things: a rate that is
 * missing (name the currency, register one) and a rate that exists but is too
 * old (no currency to blame, update the one that is there).
 */

const NOW = new Date()

function isoDay(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** dd/mm/yyyy, as the messages write a date. */
function shortDate(date: Date) {
  const day = String(date.getDate()).padStart(2, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${day}/${month}/${date.getFullYear()}`
}

function daysAgo(days: number) {
  return new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - days)
}

/** The insights panel, whichever state it is in. */
function panel(page: Page) {
  return page.getByRole('region', { name: 'Observações' })
}

function coverageNotice(page: Page) {
  return panel(page).getByRole('group', { name: /análises consolidadas/ })
}

async function incomeCategory(page: Page) {
  const categories = await (await pageGet(page, '/categories?type=INCOME')).json()
  const category = (categories as Array<{ id: number; name: string }>).find(
    (c) => c.name === 'Salário',
  )
  if (!category) {
    throw new Error('Categoria padrão não encontrada: Salário')
  }
  return category.id
}

/** Income across the whole context window, so the averages have history. */
async function incomeHistory(page: Page, amount: number) {
  const categoryId = await incomeCategory(page)
  for (let back = 1; back <= 3; back += 1) {
    const month = new Date(NOW.getFullYear(), NOW.getMonth() - back, 5)
    const response = await pagePost(page, '/transactions', {
      type: 'INCOME',
      amount,
      description: 'Receita',
      date: isoDay(month),
      categoryId,
    })
    expect(response.ok(), await response.text()).toBeTruthy()
  }
}

async function account(page: Page, name: string, balance: number) {
  const response = await pagePost(page, '/accounts', {
    name,
    type: 'CHECKING',
    openingBalance: balance,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function wishlistItemInDollars(page: Page, name: string, price: number) {
  const item = await (
    await pagePost(page, '/wishlist', {
      name,
      priority: 'MEDIUM',
      status: 'MONITORING',
      currency: 'USD',
    })
  ).json()
  const response = await pagePost(page, `/wishlist/${item.id}/options`, {
    merchant: 'Loja',
    kind: 'CASH',
    basePrice: price,
    shipping: 0,
    fees: 0,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function goalInDollars(page: Page, name: string, target: number) {
  const next = new Date(NOW.getFullYear(), NOW.getMonth() + 1, 28)
  const response = await pagePost(page, '/goals', {
    name,
    targetAmount: target,
    currentAmount: 0,
    targetDate: isoDay(next),
    currency: 'USD',
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function usdRate(page: Page, rateDate: Date, rate: number) {
  const response = await pagePost(page, '/exchange-rates', {
    from: 'USD',
    to: 'BRL',
    rateDate: isoDay(rateDate),
    rate,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

/** Opens the dashboard and waits for the insights panel to have resolved. */
async function openDashboard(page: Page) {
  await page.goto('/month-summary')
  await page.getByRole('button', { name: /^Observações/ }).click()
  await expect(page.getByRole('heading', { name: 'Observações' })).toBeVisible()
  await expect(panel(page).getByText('Analisando dados…')).toHaveCount(0)
  await expect(panel(page).locator('.skeleton')).toHaveCount(0)
}

test.describe('Cenário — Insights convertidos', () => {
  test('uma meta e um item em dólar passam a valer depois que a cotação é registrada', async ({
    page,
  }) => {
    await registerViaUi(page)
    await account(page, 'Conta', 10000)
    await incomeHistory(page, 1000)
    await goalInDollars(page, 'Viagem', 90000)
    await wishlistItemInDollars(page, 'Câmera importada', 100)

    // Without a quotation nothing is guessed: the notice names the currency.
    await openDashboard(page)
    await expect(panel(page).getByText(/Compra viável/)).toHaveCount(0)
    await expect(panel(page).getByText(/Meta fora do ritmo/)).toHaveCount(0)
    await expect(coverageNotice(page)).toBeVisible()
    await expect(coverageNotice(page).getByText(/Precisaria converter: Dólar americano/)).toBeVisible()
    await expect(coverageNotice(page).getByText(/Cotação com mais de 30 dias/)).toHaveCount(0)

    // Registered through the public API, the same two rules now have a verdict.
    await usdRate(page, NOW, 5)
    await openDashboard(page)

    const viable = panel(page).getByRole('listitem').filter({ hasText: 'Compra viável: Câmera importada' })
    await expect(viable).toBeVisible()
    // US$ 100 at 5,00 is R$ 500,00, stated in the base currency, with its rate.
    await expect(viable.getByText('R$ 500,00', { exact: true })).toBeVisible()
    await expect(viable.getByText(/US\$\s100,00/)).toBeVisible()
    await expect(viable.getByText(new RegExp(`taxa 5,00 de ${shortDate(NOW)}`))).toBeVisible()

    const offPace = panel(page).getByRole('listitem').filter({ hasText: 'Meta fora do ritmo: Viagem' })
    await expect(offPace).toBeVisible()
    await expect(offPace.getByText('R$ 450.000,00', { exact: true })).toBeVisible()

    await expect(coverageNotice(page)).toHaveCount(0)
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('uma cotação de 8 a 30 dias ainda gera o insight e o texto cita a taxa e a data', async ({
    page,
  }) => {
    await registerViaUi(page)
    await account(page, 'Conta', 10000)
    await wishlistItemInDollars(page, 'Câmera importada', 100)
    const rateDate = daysAgo(20)
    await usdRate(page, rateDate, 5)

    await openDashboard(page)

    const viable = panel(page).getByRole('listitem').filter({ hasText: 'Compra viável: Câmera importada' })
    await expect(viable).toBeVisible()
    await expect(viable.getByText(new RegExp(`taxa 5,00 de ${shortDate(rateDate)}`))).toBeVisible()
    await expect(coverageNotice(page)).toHaveCount(0)
  })

  test('uma cotação de 31 dias retém o veredito, avisa e leva ao Câmbio', async ({ page }) => {
    await registerViaUi(page)
    await account(page, 'Conta', 10000)
    await wishlistItemInDollars(page, 'Câmera importada', 100)
    await usdRate(page, daysAgo(31), 5)

    // The contract first: the rate exists, so no currency is missing.
    const body = await (await pageGet(page, '/insights')).json()
    expect(body.aggregateCoverage.complete).toBe(false)
    expect(body.aggregateCoverage.unavailableRules).toContain('WISHLIST_AFFORDABLE')
    expect(body.aggregateCoverage.staleRules).toEqual(['WISHLIST_AFFORDABLE'])
    expect(body.aggregateCoverage.missingCurrencies).toEqual([])

    await openDashboard(page)

    await expect(panel(page).getByText(/Compra viável/)).toHaveCount(0)
    const notice = coverageNotice(page)
    await expect(notice).toBeVisible()
    await expect(
      notice.getByText(
        /Cotação com mais de 30 dias: a viabilidade das compras planejadas\. Atualize o câmbio para ver essas análises\./,
      ),
    ).toBeVisible()
    // Nothing is missing, so nothing is asked to be registered.
    await expect(notice.getByText(/Precisaria converter/)).toHaveCount(0)
    // The rule codes are a machine contract and never reach the screen.
    await expect(notice.getByText(/WISHLIST_AFFORDABLE/)).toHaveCount(0)
    // Nothing failed, so nothing is announced as a failure.
    await expect(page.getByRole('alert')).toHaveCount(0)

    await notice.getByRole('link', { name: /Câmbio/ }).click()
    await expect(page).toHaveURL(/\/exchange-rates$/)
  })
})
