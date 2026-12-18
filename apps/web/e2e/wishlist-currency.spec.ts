import { expect, test, type Locator, type Page } from '@playwright/test'
import { pagePost, registerViaUi } from './helpers.ts'

/**
 * The wishlist in a browser, in the currency each item is priced in.
 *
 * <p>The list, the item page, the price history, the capture/snapshot dialogs and
 * the purchase dialog used to print every amount as reais. These journeys seed a
 * dollar item, a yen item and a reais item through the public API, then read what
 * the real screens show: a dollar wearing `R$`, or a yen figure with an invented
 * `,00`, fails here.
 *
 * <p>Every `R$` check is scoped to the region or dialog under test, never to the
 * whole page, so unrelated chrome cannot make it flaky. The purchase dialog is the
 * one place a reais figure is legitimate on a foreign item: an account in another
 * currency is listed (disabled) with its own balance, in its own currency.
 *
 * <p>Money is matched with `\s` between symbol and number: pt-BR separates them
 * with a no-break space, and the regex must not depend on which space it is.
 * `(?!\d|,\d)` after the number keeps "JP¥ 129.000" from matching "JP¥ 129.000,00".
 */

test.describe.configure({ timeout: 90_000 })

const REAIS = /R\$/
/** A yen figure that carries centavos: money that does not exist. */
const YEN_WITH_CENTAVOS = /JP¥\s[\d.]+,\d/

function money(symbol: 'US$' | 'JP¥' | 'R$', amount: string): RegExp {
  const prefix = symbol.replace('$', '\\$')
  return new RegExp(`${prefix}\\s${amount.replace(/\./g, '\\.')}(?!\\d|,\\d)`)
}

const iso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

/** A date `days` in the past: two days back at the least, clear of any timezone edge. */
const daysAgo = (days: number) => {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return iso(date)
}

async function ok(response: { ok(): boolean; text(): Promise<string> }) {
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function createAccount(page: Page, name: string, currency: string, balance: number) {
  const response = await pagePost(page, '/accounts', {
    name,
    type: 'CHECKING',
    openingBalance: balance,
    currency,
  })
  await ok(response)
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
  await ok(response)
  return (await response.json()).id as number
}

async function createItem(
  page: Page,
  name: string,
  currency: string | undefined,
  referencePrice: number,
  targetPrice: number,
) {
  const response = await pagePost(page, '/wishlist', {
    name,
    priority: 'HIGH',
    status: 'MONITORING',
    referencePrice,
    targetPrice,
    ...(currency ? { currency } : {}),
  })
  await ok(response)
  return (await response.json()).id as number
}

async function createCashOption(
  page: Page,
  itemId: number,
  merchant: string,
  basePrice: number,
  shipping: number,
  fees: number,
) {
  await ok(
    await pagePost(page, `/wishlist/${itemId}/options`, {
      merchant,
      kind: 'CASH',
      basePrice,
      shipping,
      fees,
    }),
  )
}

async function createInstallmentOption(
  page: Page,
  itemId: number,
  merchant: string,
  basePrice: number,
  installmentCount: number,
  installmentAmount: number,
  creditCardId: number,
) {
  await ok(
    await pagePost(page, `/wishlist/${itemId}/options`, {
      merchant,
      kind: 'INSTALLMENT',
      basePrice,
      shipping: 0,
      fees: 0,
      installmentCount,
      installmentAmount,
      creditCardId,
    }),
  )
}

async function snapshot(page: Page, itemId: number, body: Record<string, unknown>) {
  await ok(
    await pagePost(page, `/wishlist/${itemId}/price-snapshots`, {
      clientRequestId: crypto.randomUUID(),
      shipping: 0,
      fees: 0,
      updateLinkedOption: false,
      ...body,
    }),
  )
}

interface Seeded {
  usd: number
  jpy: number
  brl: number
  usdCard: number
  jpyCard: number
}

/**
 * One user with a dollar item, a yen item and a reais item, each with a cash and
 * an installment option and a price history, plus an account in each currency and
 * a dollar and a yen card so the purchase dialog has something to refuse.
 *
 * <p>Numbers are chosen so that every figure on screen is distinguishable:
 * USD cash 1.200 + frete 30 + taxas 20 = 1.250; JPY cash 128.000 + 800 + 200 =
 * 129.000.
 */
async function seed(page: Page): Promise<Seeded> {
  await registerViaUi(page)
  await createAccount(page, 'Conta em reais', 'BRL', 3000)
  await createAccount(page, 'Conta em dólares', 'USD', 5000)
  await createAccount(page, 'Conta em ienes', 'JPY', 900000)
  const usdCard = await createCard(page, 'Cartão em dólares', 'USD', 8000)
  const jpyCard = await createCard(page, 'Cartão em ienes', 'JPY', 2000000)

  const usd = await createItem(page, 'Notebook importado', 'USD', 1300, 900)
  await createCashOption(page, usd, 'Loja Cash US', 1200, 30, 20)
  await createInstallmentOption(page, usd, 'Loja Parcelada US', 1200, 12, 100, usdCard)
  for (const [ago, price] of [[20, 1100], [10, 1000], [2, 1150]] as const) {
    await snapshot(page, usd, {
      merchant: 'Loja Cash US',
      paymentKind: 'CASH',
      basePrice: price,
      observedOn: daysAgo(ago),
    })
  }
  await snapshot(page, usd, {
    merchant: 'Loja Parcelada US',
    paymentKind: 'INSTALLMENT',
    basePrice: 1200,
    installmentCount: 12,
    installmentAmount: 100,
    observedOn: daysAgo(30),
  })

  const jpy = await createItem(page, 'Câmera importada', 'JPY', 150000, 100000)
  await createCashOption(page, jpy, 'Loja Cash JP', 128000, 800, 200)
  await createInstallmentOption(page, jpy, 'Loja Parcelada JP', 135000, 10, 13500, jpyCard)
  for (const [ago, price] of [[20, 130000], [10, 125000], [2, 128000]] as const) {
    await snapshot(page, jpy, {
      merchant: 'Loja Cash JP',
      paymentKind: 'CASH',
      basePrice: price,
      observedOn: daysAgo(ago),
    })
  }
  await snapshot(page, jpy, {
    merchant: 'Loja Parcelada JP',
    paymentKind: 'INSTALLMENT',
    basePrice: 135000,
    installmentCount: 10,
    installmentAmount: 13500,
    observedOn: daysAgo(30),
  })

  // No currency sent: the item takes the user's base currency, reais.
  const brl = await createItem(page, 'Fone de ouvido', undefined, 600, 450)
  await createCashOption(page, brl, 'Loja BR', 500, 20, 0)
  const brlCard = await createCard(page, 'Cartão em reais', 'BRL', 4000)
  await createInstallmentOption(page, brl, 'Loja Parcelada BR', 600, 6, 100, brlCard)
  await snapshot(page, brl, {
    merchant: 'Loja BR',
    paymentKind: 'CASH',
    basePrice: 480,
    observedOn: daysAgo(3),
  })

  return { usd, jpy, brl, usdCard, jpyCard }
}

function optionRow(page: Page, merchant: string): Locator {
  return page
    .getByRole('region', { name: 'Opções de compra' })
    .getByRole('listitem')
    .filter({ hasText: merchant })
}

function historyRegion(page: Page): Locator {
  return page.getByRole('region', { name: 'Histórico de preços' })
}

/** A KPI card of the price summary, found by its label. */
function kpi(page: Page, label: string): Locator {
  return historyRegion(page).getByText(label, { exact: true }).locator('..')
}

async function openItem(page: Page, itemId: number, name: string) {
  await page.goto(`/wishlist/${itemId}`)
  await expect(page.getByRole('heading', { name, exact: true })).toBeVisible()
  await expect(historyRegion(page).getByRole('table')).toBeVisible()
}

test.describe('Cenário — Lista de desejos e moedas', () => {
  test('a lista mostra cada item na sua moeda, sem reais nem centavos de iene', async ({ page }) => {
    await seed(page)
    await page.goto('/wishlist')
    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { name: 'Lista de desejos' })).toBeVisible()

    const usdCard = main.getByRole('listitem').filter({ hasText: 'Notebook importado' })
    // Per element: the card's text nodes are glued ("US$ 900,004 observações"), so
    // the lookahead in money() would reject a valid amount on the whole card text.
    await expect(usdCard.getByText(money('US$', '900,00')).first()).toBeVisible()
    await expect(usdCard.getByText(money('US$', '1.150,00')).first()).toBeVisible()
    await expect(usdCard).toContainText(/Observado em \d{2}\/\d{2}\/\d{4}/)
    // The row leads with the observed price; the best option is not shown.
    await expect(usdCard.getByText(money('US$', '1.000,00'))).toHaveCount(0)
    await expect(usdCard).not.toContainText('Melhor opção atual')
    await expect(usdCard).not.toContainText(REAIS)

    const jpyCard = main.getByRole('listitem').filter({ hasText: 'Câmera importada' })
    await expect(jpyCard.getByText(money('JP¥', '100.000')).first()).toBeVisible()
    await expect(jpyCard.getByText(money('JP¥', '128.000')).first()).toBeVisible()
    await expect(jpyCard.getByText(money('JP¥', '125.000'))).toHaveCount(0)
    await expect(jpyCard).not.toContainText(REAIS)
    await expect(jpyCard).not.toContainText(YEN_WITH_CENTAVOS)
    await expect(jpyCard).not.toContainText(/,00/)
  })

  test('o item em reais continua em reais', async ({ page }) => {
    await seed(page)
    await page.goto('/wishlist')
    const card = page.getByRole('main').getByRole('listitem').filter({ hasText: 'Fone de ouvido' })
    await expect(card.getByText(money('R$', '450,00')).first()).toBeVisible()
    await expect(card.getByText(money('R$', '480,00')).first()).toBeVisible()
    await expect(card).not.toContainText(/US\$|JP¥/)
  })

  test('o item em dólares mostra referência, alvo e opções em US$', async ({ page }) => {
    const { usd } = await seed(page)
    await openItem(page, usd, 'Notebook importado')

    const facts = page.locator('.wishlist-detail-facts')
    await expect(facts).toContainText(money('US$', '1.300,00'))
    await expect(facts).toContainText(money('US$', '900,00'))
    await expect(facts).not.toContainText(REAIS)

    const cash = optionRow(page, 'Loja Cash US')
    await expect(cash).toContainText(money('US$', '1.200,00'))
    await expect(cash).toContainText(money('US$', '30,00'))
    await expect(cash).toContainText(money('US$', '20,00'))
    await expect(cash).toContainText(money('US$', '1.250,00'))
    await expect(cash).not.toContainText(REAIS)

    const installment = optionRow(page, 'Loja Parcelada US')
    await expect(installment).toContainText(money('US$', '100,00'))
    await expect(installment).toContainText(money('US$', '1.200,00'))
    await expect(installment).toContainText('cartão Cartão em dólares')
    await expect(installment).not.toContainText(REAIS)
  })

  test('o item em ienes mostra referência, alvo e opções em JP¥ sem centavos', async ({ page }) => {
    const { jpy } = await seed(page)
    await openItem(page, jpy, 'Câmera importada')

    const facts = page.locator('.wishlist-detail-facts')
    await expect(facts).toContainText(money('JP¥', '150.000'))
    await expect(facts).toContainText(money('JP¥', '100.000'))
    await expect(facts).not.toContainText(REAIS)
    await expect(facts).not.toContainText(YEN_WITH_CENTAVOS)

    const cash = optionRow(page, 'Loja Cash JP')
    await expect(cash).toContainText(money('JP¥', '128.000'))
    await expect(cash).toContainText(money('JP¥', '800'))
    await expect(cash).toContainText(money('JP¥', '200'))
    await expect(cash).toContainText(money('JP¥', '129.000'))
    await expect(cash).not.toContainText(REAIS)
    await expect(cash).not.toContainText(YEN_WITH_CENTAVOS)

    const installment = optionRow(page, 'Loja Parcelada JP')
    await expect(installment).toContainText(money('JP¥', '13.500'))
    await expect(installment).toContainText(money('JP¥', '135.000'))
    await expect(installment).not.toContainText(REAIS)
    await expect(installment).not.toContainText(YEN_WITH_CENTAVOS)
  })
})

test.describe('Cenário — Histórico de preços e moedas', () => {
  test('o histórico em dólares tem indicadores, tabela e gráfico em US$', async ({ page }) => {
    const { usd } = await seed(page)
    await openItem(page, usd, 'Notebook importado')
    const history = historyRegion(page)

    await expect(kpi(page, 'Último preço observado')).toContainText(money('US$', '1.150,00'))
    await expect(kpi(page, 'Menor preço registrado')).toContainText(money('US$', '1.000,00'))
    await expect(kpi(page, 'Média histórica')).toContainText(/US\$\s[\d.]+,\d\d/)
    await expect(kpi(page, 'Observações')).toContainText('4')
    await expect(history.getByText(/Preço alvo ainda não atingido/)).toContainText(/faltam US\$\s/)

    // Header plus the four observations seeded.
    const table = history.getByRole('table')
    await expect(table.getByRole('row')).toHaveCount(5)
    const newest = table.getByRole('row').nth(1)
    await expect(newest).toContainText('Loja Cash US')
    await expect(newest).toContainText(money('US$', '1.150,00'))
    const installment = table.getByRole('row', { name: /Loja Parcelada US/ })
    await expect(installment).toContainText(/12×\sUS\$\s100,00/)
    await expect(installment).toContainText(money('US$', '1.200,00'))

    const chart = history.getByRole('img', { name: /evolução/ })
    await expect(chart).toBeVisible()
    await expect(chart).toContainText(/US\$/)

    await expect(history.getByText(REAIS)).toHaveCount(0)
  })

  test('o histórico em ienes não inventa centavos', async ({ page }) => {
    const { jpy } = await seed(page)
    await openItem(page, jpy, 'Câmera importada')
    const history = historyRegion(page)

    await expect(kpi(page, 'Último preço observado')).toContainText(money('JP¥', '128.000'))
    await expect(kpi(page, 'Menor preço registrado')).toContainText(money('JP¥', '125.000'))
    await expect(kpi(page, 'Média histórica')).toContainText(/JP¥\s[\d.]+/)
    await expect(history.getByText(/Preço alvo ainda não atingido/)).toContainText(/faltam JP¥\s/)

    const table = history.getByRole('table')
    await expect(table.getByRole('row')).toHaveCount(5)
    await expect(table.getByRole('row').nth(1)).toContainText(money('JP¥', '128.000'))
    const installment = table.getByRole('row', { name: /Loja Parcelada JP/ })
    await expect(installment).toContainText(money('JP¥', '13.500'))
    await expect(installment).toContainText(money('JP¥', '135.000'))

    const chart = history.getByRole('img', { name: /evolução/ })
    await expect(chart).toBeVisible()
    await expect(chart).toContainText(/JP¥/)
    await expect(chart).not.toContainText(YEN_WITH_CENTAVOS)

    await expect(history.getByText(REAIS)).toHaveCount(0)
    await expect(history.getByText(YEN_WITH_CENTAVOS)).toHaveCount(0)
  })

  test('registrar o preço atual de uma opção em dólares mostra o total em US$', async ({ page }) => {
    const { usd } = await seed(page)
    await openItem(page, usd, 'Notebook importado')

    await optionRow(page, 'Loja Cash US').getByRole('button', { name: 'Registrar preço atual' }).click()
    const dialog = page.getByRole('dialog', { name: 'Registrar preço atual' })
    await expect(dialog).toContainText(money('US$', '1.250,00'))
    await expect(dialog).toContainText(/Total US\$\s1\.250,00/)
    await expect(dialog).toContainText(/Preço US\$\s1\.200,00 · frete US\$\s30,00 · taxas US\$\s20,00/)
    await expect(dialog).not.toContainText(REAIS)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  })

  test('registrar o preço atual de uma opção em ienes mostra o total em JP¥ sem centavos', async ({ page }) => {
    const { jpy } = await seed(page)
    await openItem(page, jpy, 'Câmera importada')

    await optionRow(page, 'Loja Cash JP').getByRole('button', { name: 'Registrar preço atual' }).click()
    const dialog = page.getByRole('dialog', { name: 'Registrar preço atual' })
    await expect(dialog).toContainText(/Total JP¥\s129\.000(?!\d|,\d)/)
    await expect(dialog).toContainText(/Preço JP¥\s128\.000 · frete JP¥\s800 · taxas JP¥\s200/)
    await expect(dialog).not.toContainText(REAIS)
    await expect(dialog).not.toContainText(YEN_WITH_CENTAVOS)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  })

  test('o diálogo de nova observação lista as opções com o valor na moeda do item', async ({ page }) => {
    const { usd, jpy } = await seed(page)

    await openItem(page, usd, 'Notebook importado')
    await page.getByRole('button', { name: 'Registrar preço', exact: true }).click()
    const usdDialog = page.getByRole('dialog', { name: 'Registrar preço', exact: true })
    const usdOptions = usdDialog.getByLabel('Associar a uma opção atual')
    await expect(usdOptions.getByRole('option', { name: /Loja Cash US · US\$\s1\.250,00/ })).toHaveCount(1)
    await expect(usdOptions).not.toContainText(REAIS)
    await page.keyboard.press('Escape')
    await expect(usdDialog).toBeHidden()

    await openItem(page, jpy, 'Câmera importada')
    await page.getByRole('button', { name: 'Registrar preço', exact: true }).click()
    const jpyDialog = page.getByRole('dialog', { name: 'Registrar preço', exact: true })
    const jpyOptions = jpyDialog.getByLabel('Associar a uma opção atual')
    await expect(jpyOptions.getByRole('option', { name: /Loja Cash JP · JP¥\s129\.000(?!\d|,\d)/ })).toHaveCount(1)
    await expect(jpyOptions).not.toContainText(REAIS)
    await expect(jpyOptions).not.toContainText(YEN_WITH_CENTAVOS)
  })

  test('o histórico do item em reais continua em reais', async ({ page }) => {
    const { brl } = await seed(page)
    await openItem(page, brl, 'Fone de ouvido')
    const history = historyRegion(page)

    await expect(kpi(page, 'Último preço observado')).toContainText(money('R$', '480,00'))
    await expect(history.getByRole('table')).toContainText(money('R$', '480,00'))
    await expect(history.getByRole('img', { name: /evolução/ })).toBeVisible()
    await expect(history.getByText(/US\$|JP¥/)).toHaveCount(0)

    await optionRow(page, 'Loja BR').getByRole('button', { name: 'Registrar preço atual' }).click()
    const dialog = page.getByRole('dialog', { name: 'Registrar preço atual' })
    await expect(dialog).toContainText(money('R$', '520,00'))
    await expect(dialog).not.toContainText(/US\$|JP¥/)
  })
})

test.describe('Cenário — Compra pela lista de desejos e moedas', () => {
  test('a compra à vista em dólares só aceita conta em dólares', async ({ page }) => {
    const { usd } = await seed(page)
    await openItem(page, usd, 'Notebook importado')

    await optionRow(page, 'Loja Cash US').getByRole('button', { name: 'Comprar', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Comprar — Loja Cash US' })
    await expect(dialog.locator('.option-execute-summary')).toContainText(
      /Compra à vista em Loja Cash US por US\$\s1\.250,00\./,
    )
    await expect(dialog.locator('.option-execute-summary')).not.toContainText(REAIS)

    const accounts = dialog.getByLabel('Conta que paga (opcional)')
    const own = accounts.getByRole('option', { name: /^Conta em dólares/ })
    await expect(own).toHaveText(/saldo US\$\s5\.000,00/)
    await expect(own).toBeEnabled()
    // The other currencies are listed, in their own money, and refused with the reason.
    const reais = accounts.getByRole('option', { name: /^Conta em reais/ })
    await expect(reais).toHaveText(/saldo R\$\s3\.000,00.*conta em BRL; a compra é em USD/)
    await expect(reais).toBeDisabled()
    const yen = accounts.getByRole('option', { name: /^Conta em ienes/ })
    await expect(yen).toHaveText(/saldo JP¥\s900\.000.*conta em JPY; a compra é em USD/)
    await expect(yen).toBeDisabled()
  })

  test('a compra parcelada em dólares usa o cartão em dólares e recusa o de ienes', async ({ page }) => {
    const { usd, usdCard } = await seed(page)
    await openItem(page, usd, 'Notebook importado')

    await optionRow(page, 'Loja Parcelada US').getByRole('button', { name: 'Comprar', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Comprar — Loja Parcelada US' })
    await expect(dialog.locator('.option-execute-summary')).toContainText(
      /Compra parcelada em Loja Parcelada US: 12× · total US\$\s1\.200,00/,
    )
    await expect(dialog.locator('.option-execute-summary')).not.toContainText(REAIS)

    const cards = dialog.getByLabel('Cartão de crédito')
    await expect(cards).toHaveValue(String(usdCard))
    const own = cards.getByRole('option', { name: /^Cartão em dólares/ })
    await expect(own).toHaveText(/limite disponível US\$\s8\.000,00/)
    await expect(own).toBeEnabled()
    const yen = cards.getByRole('option', { name: /^Cartão em ienes/ })
    await expect(yen).toHaveText(/limite disponível JP¥\s2\.000\.000.*cartão em JPY; a compra é em USD/)
    await expect(yen).toBeDisabled()
  })

  test('a compra em ienes mostra conta, cartão e resumo em JP¥ sem centavos', async ({ page }) => {
    const { jpy, jpyCard } = await seed(page)
    await openItem(page, jpy, 'Câmera importada')

    await optionRow(page, 'Loja Cash JP').getByRole('button', { name: 'Comprar', exact: true }).click()
    const cash = page.getByRole('dialog', { name: 'Comprar — Loja Cash JP' })
    await expect(cash.locator('.option-execute-summary')).toContainText(
      /Compra à vista em Loja Cash JP por JP¥\s129\.000\./,
    )
    await expect(cash.locator('.option-execute-summary')).not.toContainText(REAIS)
    await expect(cash.locator('.option-execute-summary')).not.toContainText(YEN_WITH_CENTAVOS)
    const accounts = cash.getByLabel('Conta que paga (opcional)')
    const own = accounts.getByRole('option', { name: /^Conta em ienes/ })
    await expect(own).toHaveText(/saldo JP¥\s900\.000(?!\d|,\d)/)
    await expect(own).toBeEnabled()
    await expect(accounts.getByRole('option', { name: /^Conta em dólares/ })).toBeDisabled()
    await page.keyboard.press('Escape')
    await expect(cash).toBeHidden()

    await optionRow(page, 'Loja Parcelada JP').getByRole('button', { name: 'Comprar', exact: true }).click()
    const installment = page.getByRole('dialog', { name: 'Comprar — Loja Parcelada JP' })
    await expect(installment.locator('.option-execute-summary')).toContainText(
      /Compra parcelada em Loja Parcelada JP: 10× · total JP¥\s135\.000(?!\d|,\d)/,
    )
    const cards = installment.getByLabel('Cartão de crédito')
    await expect(cards).toHaveValue(String(jpyCard))
    await expect(cards.getByRole('option', { name: /^Cartão em ienes/ })).toHaveText(
      /limite disponível JP¥\s2\.000\.000(?!\d|,\d)/,
    )
    await expect(cards.getByRole('option', { name: /^Cartão em dólares/ })).toBeDisabled()
    await expect(installment).not.toContainText(YEN_WITH_CENTAVOS)
  })

  test('a compra do item em reais continua em reais', async ({ page }) => {
    const { brl } = await seed(page)
    await openItem(page, brl, 'Fone de ouvido')

    await optionRow(page, 'Loja BR').getByRole('button', { name: 'Comprar', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Comprar — Loja BR' })
    await expect(dialog.locator('.option-execute-summary')).toContainText(
      /Compra à vista em Loja BR por R\$\s520,00\./,
    )
    const accounts = dialog.getByLabel('Conta que paga (opcional)')
    await expect(accounts.getByRole('option', { name: /^Conta em reais/ })).toBeEnabled()
    await expect(accounts.getByRole('option', { name: /^Conta em dólares/ })).toBeDisabled()
  })
})
