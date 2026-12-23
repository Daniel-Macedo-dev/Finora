import { expect, test, type Page } from '@playwright/test'
import { pageGet, pagePost, registerViaUi } from './helpers.ts'

/**
 * Credit cards in a foreign currency, against the real stack.
 *
 * <p>The card, its invoices, purchases and payments are all created through the
 * public API, because the defect being closed was a currency lost somewhere
 * between the API response and the screen: a stubbed response cannot lose it.
 * Purchases use fixed 2031 dates so derived invoice months never depend on the
 * real calendar. The accounts hold dollars, reais or yen on purpose: the
 * payment form must show each balance in its own currency and refuse, visibly,
 * the accounts the server would refuse.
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
  return (await response.json()).id as number
}

async function createCard(page: Page, name: string, currency: string, creditLimit: number) {
  const response = await pagePost(page, '/credit-cards', {
    name,
    brand: 'VISA',
    creditLimit,
    closingDay: 10,
    dueDay: 17,
    currency,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
  const card = await response.json()
  expect(card.currency).toBe(currency)
  return card.id as number
}

async function createPurchase(
  page: Page,
  cardId: number,
  description: string,
  totalAmount: number,
  installmentCount: number,
) {
  const categories = await (await pageGet(page, '/categories?type=EXPENSE')).json()
  const category = categories.find((entry: { name: string }) => entry.name === 'Compras')
  const response = await pagePost(page, `/credit-cards/${cardId}/purchases`, {
    description,
    categoryId: category.id,
    purchaseDate: '2031-03-05',
    totalAmount,
    installmentCount,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

test.describe('Cenário — Cartão em moeda estrangeira', () => {
  test('cartão em dólar: lista, detalhe, fatura e pagamento ficam em US$', async ({ page }) => {
    await registerViaUi(page)
    const usdAccount = await createAccount(page, 'Conta Dólar', 'USD', 1000)
    await createAccount(page, 'Conta Real', 'BRL', 500)
    const cardId = await createCard(page, 'Cartão Viagem', 'USD', 5000)
    await createPurchase(page, cardId, 'Hotel em Miami', 1000, 2)

    const main = page.getByRole('main')

    // List: free limit and next due amount in dollars.
    await page.goto('/credit-cards')
    const cardLink = page.getByRole('link', { name: /Cartão Viagem/ })
    const row = page.getByRole('listitem').filter({ has: cardLink })
    await expect(row).toBeVisible()
    await expect(row).toContainText(/US\$\s4\.000,00/)
    await expect(row).toContainText(/US\$\s500,00/)
    await expect(main).not.toContainText('R$')

    // Detail: limit meter, invoice months and purchases table.
    await cardLink.click()
    await expect(page.getByRole('heading', { name: 'Cartão Viagem' })).toBeVisible()
    await expect(page.getByText('Usado')).toContainText(/US\$\s1\.000,00/)
    await expect(page.getByText('Usado')).toContainText(/US\$\s5\.000,00/)
    await expect(page.getByText('Limite livre')).toContainText(/US\$\s4\.000,00/)
    const invoices = page.getByRole('region', { name: 'Faturas', exact: true })
    await expect(invoices.getByRole('listitem').filter({ hasText: 'março de 2031' })).toContainText(
      /US\$\s500,00/,
    )
    const purchases = page.getByRole('region', { name: 'Compras' })
    await expect(purchases.getByRole('row', { name: /Hotel em Miami/ })).toContainText(
      /US\$\s1\.000,00/,
    )
    await expect(main).not.toContainText('R$')

    // Invoice: summary, installment line.
    await page.getByRole('link', { name: 'março de 2031' }).click()
    await expect(page.getByRole('heading', { name: /Fatura de março de 2031/ })).toBeVisible()
    await expect(page.getByText('Total da fatura', { exact: true }).locator('..')).toContainText(
      /US\$\s500,00/,
    )
    await expect(page.getByText('Em aberto', { exact: true }).locator('..')).toContainText(
      /US\$\s500,00/,
    )
    const lines = page.getByRole('region', { name: 'Lançamentos' })
    await expect(lines.getByRole('row', { name: /Hotel em Miami/ })).toContainText(/US\$\s500,00/)
    await expect(main).not.toContainText('R$')

    // Payment: the reais account is listed, disabled, with the reason.
    await page.getByRole('button', { name: 'Pagar fatura' }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByRole('button', { name: /Total em aberto/ })).toContainText(
      /US\$\s500,00/,
    )
    await expect(dialog.getByRole('button', { name: /Total em aberto/ })).not.toContainText('R$')

    const accountSelect = dialog.getByLabel('Conta', { exact: true })
    await expect(accountSelect).toHaveValue('')
    const refused = accountSelect.locator('option', { hasText: 'Conta Real' })
    await expect(refused).toBeDisabled()
    await expect(refused).toContainText('conta em BRL; a fatura é em USD')
    await expect(refused).toContainText(/saldo R\$\s500,00/)
    const allowed = accountSelect.locator('option', { hasText: 'Conta Dólar' })
    await expect(allowed).toBeEnabled()
    await expect(allowed).toContainText(/saldo US\$\s1\.000,00/)

    await accountSelect.selectOption(String(usdAccount))
    await dialog.getByRole('button', { name: 'Confirmar pagamento' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByText('Paga', { exact: true })).toBeVisible()

    // Paid: payment line and summary stay in dollars; the dollar account paid.
    const payments = page.getByRole('region', { name: 'Pagamentos' })
    await expect(payments.getByRole('row', { name: /Conta Dólar/ })).toContainText(/US\$\s500,00/)
    await expect(page.getByText('Pago', { exact: true }).locator('..')).toContainText(
      /US\$\s500,00/,
    )
    await expect(main).not.toContainText('R$')

    const accounts = await (await pageGet(page, '/accounts')).json()
    expect(accounts.find((account: { id: number }) => account.id === usdAccount).currentBalance).toBe(
      500,
    )
  })

  test('a conta padrão do cartão, na mesma moeda, vem pré-selecionada no pagamento', async ({
    page,
  }) => {
    await registerViaUi(page)
    await createAccount(page, 'Conta Real', 'BRL', 500)
    const usdAccount = await createAccount(page, 'Conta Dólar', 'USD', 1000)
    // The API refuses a default payer in another currency (CARD_CURRENCY_MISMATCH),
    // so the only default a card can have is one the form may preselect. The
    // disabled-and-not-preselected path for a foreign default is covered by the
    // component test, which can hand the form that state directly.
    const response = await pagePost(page, '/credit-cards', {
      name: 'Cartão Viagem',
      brand: 'VISA',
      creditLimit: 5000,
      closingDay: 10,
      dueDay: 17,
      currency: 'USD',
      defaultPaymentAccountId: usdAccount,
    })
    expect(response.ok(), await response.text()).toBeTruthy()
    const cardId = (await response.json()).id as number
    await createPurchase(page, cardId, 'Hotel em Miami', 600, 1)

    await page.goto(`/credit-cards/${cardId}`)
    await page.getByRole('link', { name: 'março de 2031' }).click()
    await page.getByRole('button', { name: 'Pagar fatura' }).click()
    const accountSelect = page.getByRole('dialog').getByLabel('Conta', { exact: true })
    await expect(accountSelect).toHaveValue(String(usdAccount))
    await expect(accountSelect.locator('option', { hasText: 'Conta Real' })).toBeDisabled()
  })

  test('cartão em iene não ganha centavos que não existem', async ({ page }) => {
    await registerViaUi(page)
    const cardId = await createCard(page, 'Cartão Tóquio', 'JPY', 500000)
    await createPurchase(page, cardId, 'Hotel em Tóquio', 30000, 3)

    const main = page.getByRole('main')
    await page.goto('/credit-cards')
    const cardLink = page.getByRole('link', { name: /Cartão Tóquio/ })
    const row = page.getByRole('listitem').filter({ has: cardLink })
    await expect(row).toContainText(/JP¥\s470\.000/)
    await expect(row).toContainText(/JP¥\s10\.000/)
    await expect(main).not.toContainText('R$')
    await expect(main).not.toContainText(',00')

    await cardLink.click()
    await expect(page.getByText('Usado')).toContainText(/JP¥\s500\.000/)
    await expect(page.getByText('Limite livre')).toContainText(/JP¥\s470\.000/)
    const purchases = page.getByRole('region', { name: 'Compras' })
    await expect(purchases.getByRole('row', { name: /Hotel em Tóquio/ })).toContainText(
      /JP¥\s30\.000/,
    )
    await expect(main).not.toContainText('R$')
    await expect(main).not.toContainText(',00')

    await page.getByRole('link', { name: 'março de 2031' }).click()
    const lines = page.getByRole('region', { name: 'Lançamentos' })
    await expect(lines.getByRole('row', { name: /Hotel em Tóquio/ })).toContainText(
      /JP¥\s10\.000/,
    )
    await expect(main).not.toContainText('R$')
    await expect(main).not.toContainText(',00')
  })
})
