import { expect, test, type Page } from '@playwright/test'
import { pageGet, pagePost, registerViaUi, uniqueIdentity } from './helpers.ts'

/**
 * Budgets with foreign spending converted into the base currency (RF-10) and
 * the verdict withheld when the rate is older than 30 days (RF-18), in a browser.
 *
 * <p>Everything is created through the public API; the screens only present what
 * the server returned. The two outcomes that must never be confused are checked
 * side by side: a missing rate (INCOMPLETE: nothing can be said) and an old rate
 * (RATE_STALE: every value is shown, only the verdict is held back) — and in
 * both the dashboard must not claim "Tudo sob controle".
 */

const NOW = new Date()

function isoDay(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** dd/mm/yyyy, as the screens write a date. */
function shortDate(date: Date) {
  const day = String(date.getDate()).padStart(2, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${day}/${month}/${date.getFullYear()}`
}

function daysAgo(days: number) {
  return new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() - days)
}

const THIS_MONTH = isoDay(NOW).slice(0, 7)

async function expenseCategory(page: Page, name: string) {
  const categories = await (await pageGet(page, '/categories?type=EXPENSE')).json()
  const category = (categories as Array<{ id: number; name: string }>).find((c) => c.name === name)
  if (!category) {
    throw new Error(`Categoria padrão não encontrada: ${name}`)
  }
  return category.id
}

async function budget(page: Page, category: string, limitAmount: number) {
  const response = await pagePost(page, '/budgets', {
    month: THIS_MONTH,
    categoryId: await expenseCategory(page, category),
    limitAmount,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function expense(page: Page, category: string, amount: number, currency: string) {
  const response = await pagePost(page, '/transactions', {
    type: 'EXPENSE',
    amount,
    description: 'Compra',
    date: isoDay(NOW),
    categoryId: await expenseCategory(page, category),
    currency,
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

function budgetRow(page: Page, category: string) {
  return page.getByRole('listitem').filter({ hasText: category })
}

function dashboardBudgets(page: Page) {
  return page.getByRole('region', { name: 'Orçamentos' })
}

test.describe('Cenário — Orçamentos convertidos', () => {
  test('gasto em dólar com cotação do dia: consumo convertido, restante e a taxa usada', async ({
    page,
  }) => {
    await registerViaUi(page)
    await budget(page, 'Alimentação', 1000)
    await expense(page, 'Alimentação', 400, 'BRL')
    await expense(page, 'Alimentação', 20, 'USD')
    await usdRate(page, NOW, 5)

    await page.goto('/budgets')

    // 400 + 20 USD x 5,00 = R$ 500,00 of R$ 1.000,00: a verdict, not "incompleto".
    const row = budgetRow(page, 'Alimentação')
    await expect(row.getByText('Saudável')).toBeVisible()
    await expect(row.getByText('R$ 500,00 de R$ 1.000,00')).toBeVisible()
    await expect(row.getByText('Restam R$ 500,00')).toBeVisible()
    await expect(row.getByText(`Convertido a 5,00 de ${shortDate(NOW)} (USD para BRL)`)).toBeVisible()
    await expect(row.getByText('Consumo incompleto')).toHaveCount(0)
    await expect(row.getByText('Cotação antiga')).toHaveCount(0)
  })

  test('cotação com mais de 30 dias: valores visíveis, sem veredito, e o painel sem selo verde', async ({
    page,
  }) => {
    await registerViaUi(page)
    await budget(page, 'Alimentação', 1000)
    await expense(page, 'Alimentação', 400, 'BRL')
    await expense(page, 'Alimentação', 20, 'USD')
    const old = daysAgo(40)
    await usdRate(page, old, 5)

    await page.goto('/budgets')

    const row = budgetRow(page, 'Alimentação')
    await expect(row.getByText('Cotação antiga')).toBeVisible()
    await expect(
      row.getByText(`Cotação de ${shortDate(old)}, 40 dias: atualize o câmbio para ver o status do orçamento.`),
    ).toBeVisible()
    // The values stay on screen; only the verdict is withheld.
    await expect(row.getByText('R$ 500,00 de R$ 1.000,00')).toBeVisible()
    await expect(row.getByText('Restam R$ 500,00')).toBeVisible()
    for (const verdict of ['Saudável', 'Perto do limite', 'Estourado']) {
      await expect(row.getByText(verdict)).toHaveCount(0)
    }

    // One RATE_STALE budget is neither healthy nor complete on the dashboard.
    await page.goto('/month-summary')
    const budgets = dashboardBudgets(page)
    await expect(budgets.getByText('Cotação antiga')).toBeVisible()
    await expect(budgets.getByText('Tudo sob controle')).toHaveCount(0)
  })

  test('um dia sem cotação volta a "Consumo incompleto", e o painel também não declara controle', async ({
    page,
  }) => {
    await registerViaUi(page)
    await budget(page, 'Alimentação', 1000)
    await expense(page, 'Alimentação', 400, 'BRL')
    await expense(page, 'Alimentação', 20, 'USD')
    // No USD→BRL quotation exists on or before the spend day, so nothing converts.

    await page.goto('/budgets')

    const row = budgetRow(page, 'Alimentação')
    await expect(row.getByText('Consumo incompleto')).toBeVisible()
    await expect(row.getByText('Restante indisponível')).toBeVisible()
    await expect(row.getByText(/Convertido a/)).toHaveCount(0)

    await page.goto('/month-summary')
    await expect(dashboardBudgets(page).getByText('Tudo sob controle')).toHaveCount(0)
  })

  test('a cotação de outra pessoa não converte o meu gasto', async ({ page, browser }) => {
    const theirs = await browser.newContext()
    const theirPage = await theirs.newPage()
    await registerViaUi(theirPage, uniqueIdentity('outra'))
    await usdRate(theirPage, NOW, 5)
    await theirs.close()

    await registerViaUi(page)
    await budget(page, 'Alimentação', 1000)
    await expense(page, 'Alimentação', 20, 'USD')

    await page.goto('/budgets')

    await expect(budgetRow(page, 'Alimentação').getByText('Consumo incompleto')).toBeVisible()
  })

  test('todos os orçamentos saudáveis, em reais: o painel mantém o selo "Tudo sob controle"', async ({
    page,
  }) => {
    await registerViaUi(page)
    await budget(page, 'Alimentação', 1000)
    await expense(page, 'Alimentação', 100, 'BRL')

    await page.goto('/month-summary')

    const budgets = dashboardBudgets(page)
    await expect(budgets.getByText('Tudo sob controle')).toBeVisible()
    await expect(budgets.getByText('Cotação antiga')).toHaveCount(0)
  })
})
