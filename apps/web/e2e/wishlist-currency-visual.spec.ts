import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Locator,
  type Page,
} from '@playwright/test'
import { API } from './env.ts'
import { pagePost, registerViaUi, uniqueIdentity } from './helpers.ts'

/**
 * Visual QA for the wishlist now that it speaks the item's currency.
 *
 * <p>Capture only — not a regression test. Run explicitly with:
 *   $env:VISUAL_QA = "1"; npx playwright test e2e/wishlist-currency-visual.spec.ts
 *
 * <p>3 screens (the list with a dollar and a yen item, the dollar item page and
 * the yen item page, each also with its purchase dialog open) × 4 viewports × 2
 * themes = 40 frames. What each frame is supposed to show is asserted before the
 * shutter rather than judged from the thumbnail afterwards: a dollar amount
 * wearing a reais symbol, an invented centavo on a yen value, a card pushing the
 * page sideways or a figure clipped out of its box are all invisible at
 * contact-sheet size and all fail here instead.
 */
test.skip(!process.env.VISUAL_QA, 'Somente com VISUAL_QA=1')

const OUT = '../../qa-screenshots/wishlist-currency'

const VIEWPORTS = [
  { name: '390x844', width: 390, height: 844 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '1280x800', width: 1280, height: 800 },
  { name: '1440x900', width: 1440, height: 900 },
]

const THEMES = ['light', 'dark'] as const
type Theme = (typeof THEMES)[number]

const REAIS = /R\$/
const YEN_WITH_CENTAVOS = /JP¥\s[\d.]+,\d/

function money(symbol: 'US$' | 'JP¥', amount: string): RegExp {
  const prefix = symbol.replace('$', '\\$')
  return new RegExp(`${prefix}\\s${amount.replace(/\./g, '\\.')}(?!\\d|,\\d)`)
}

const iso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

const daysAgo = (days: number) => {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return iso(date)
}

async function themedContext(browser: Browser, theme: Theme): Promise<BrowserContext> {
  const context = await browser.newContext({
    locale: 'pt-BR',
    colorScheme: theme,
    reducedMotion: 'reduce',
    viewport: { width: VIEWPORTS[3].width, height: VIEWPORTS[3].height },
  })
  await context.addInitScript((value) => {
    localStorage.setItem('finora.theme', value as string)
  }, theme)
  return context
}

async function created(response: { ok(): boolean; text(): Promise<string>; json(): Promise<unknown> }) {
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()) as { id: number }
}

interface Seeded {
  username: string
  usd: number
  jpy: number
}

/**
 * A dollar item and a yen item, each with a cash and an installment option on a
 * card in its own currency and a price history, plus an account in each
 * currency so the purchase dialog has its select populated. No account in
 * reais: a `R$` anywhere on these screens is then a defect, not a listed account.
 */
async function seed(page: Page, prefix: string): Promise<Seeded> {
  const identity = await registerViaUi(page, uniqueIdentity(prefix))
  for (const [name, currency, balance] of [
    ['Conta em dólares', 'USD', 5000],
    ['Conta em ienes', 'JPY', 900000],
  ] as const) {
    await created(
      await pagePost(page, '/accounts', {
        name,
        type: 'CHECKING',
        openingBalance: balance,
        currency,
      }),
    )
  }
  const card = async (name: string, currency: string, creditLimit: number) =>
    (
      await created(
        await pagePost(page, '/credit-cards', {
          name,
          brand: 'VISA',
          creditLimit,
          closingDay: 10,
          dueDay: 17,
          currency,
        }),
      )
    ).id

  async function item(spec: {
    name: string
    currency: 'USD' | 'JPY'
    reference: number
    target: number
    cash: { merchant: string; base: number; shipping: number; fees: number }
    installment: { merchant: string; base: number; count: number; amount: number }
    cardId: number
    cashPrices: Array<[number, number]>
  }) {
    const { id } = await created(
      await pagePost(page, '/wishlist', {
        name: spec.name,
        priority: 'HIGH',
        status: 'MONITORING',
        referencePrice: spec.reference,
        targetPrice: spec.target,
        currency: spec.currency,
      }),
    )
    await created(
      await pagePost(page, `/wishlist/${id}/options`, {
        merchant: spec.cash.merchant,
        kind: 'CASH',
        basePrice: spec.cash.base,
        shipping: spec.cash.shipping,
        fees: spec.cash.fees,
      }),
    )
    await created(
      await pagePost(page, `/wishlist/${id}/options`, {
        merchant: spec.installment.merchant,
        kind: 'INSTALLMENT',
        basePrice: spec.installment.base,
        shipping: 0,
        fees: 0,
        installmentCount: spec.installment.count,
        installmentAmount: spec.installment.amount,
        creditCardId: spec.cardId,
      }),
    )
    const snapshots: Array<Record<string, unknown>> = spec.cashPrices.map(([ago, price]) => ({
      merchant: spec.cash.merchant,
      paymentKind: 'CASH',
      basePrice: price,
      observedOn: daysAgo(ago),
    }))
    snapshots.push({
      merchant: spec.installment.merchant,
      paymentKind: 'INSTALLMENT',
      basePrice: spec.installment.base,
      installmentCount: spec.installment.count,
      installmentAmount: spec.installment.amount,
      observedOn: daysAgo(30),
    })
    for (const body of snapshots) {
      await created(
        await pagePost(page, `/wishlist/${id}/price-snapshots`, {
          clientRequestId: crypto.randomUUID(),
          shipping: 0,
          fees: 0,
          updateLinkedOption: false,
          ...body,
        }),
      )
    }
    return id
  }

  const usd = await item({
    name: 'Notebook importado',
    currency: 'USD',
    reference: 1300,
    target: 900,
    cash: { merchant: 'Loja Cash US', base: 1200, shipping: 30, fees: 20 },
    installment: { merchant: 'Loja Parcelada US', base: 1200, count: 12, amount: 100 },
    cardId: await card('Cartão em dólares', 'USD', 8000),
    cashPrices: [[20, 1100], [10, 1000], [2, 1150]],
  })
  const jpy = await item({
    name: 'Câmera importada',
    currency: 'JPY',
    reference: 150000,
    target: 100000,
    cash: { merchant: 'Loja Cash JP', base: 128000, shipping: 800, fees: 200 },
    installment: { merchant: 'Loja Parcelada JP', base: 135000, count: 10, amount: 13500 },
    cardId: await card('Cartão em ienes', 'JPY', 2000000),
    cashPrices: [[20, 130000], [10, 125000], [2, 128000]],
  })
  return { username: identity.username, usd, jpy }
}

/** Waits for fonts and animations, and parks the pointer so no hover is photographed. */
async function settle(page: Page) {
  await page.mouse.move(0, 0)
  await page.evaluate(async () => {
    await document.fonts.ready
    await Promise.race([
      Promise.all(
        document.getAnimations().map((animation) => animation.finished.catch(() => undefined)),
      ),
      new Promise((resolve) => setTimeout(resolve, 1_500)),
    ])
  })
}

/** No horizontal scroll on the page, and none inside the boxes that hold money. */
async function expectNoOverflow(page: Page, selectors: string, where: string) {
  const layout = await page.evaluate((boxes) => {
    const root = document.documentElement
    return {
      page: root.scrollWidth - root.clientWidth,
      boxes: Array.from(document.querySelectorAll(boxes)).filter(
        (node) => node.scrollWidth - node.clientWidth > 1,
      ).length,
    }
  }, selectors)
  expect(layout.page, `rolagem horizontal da página em ${where}`).toBeLessThanOrEqual(1)
  expect(layout.boxes, `caixa com rolagem lateral em ${where}`).toBe(0)
}

async function expectTheme(page: Page, theme: Theme, viewportWidth: number, where: string) {
  await expect(page.locator('html'), where).toHaveAttribute('data-theme', theme)
  expect(await page.evaluate(() => window.innerWidth), where).toBe(viewportWidth)
}

async function expectCurrency(
  area: Locator,
  amounts: RegExp[],
  foreign: 'US$' | 'JP¥',
  where: string,
) {
  for (const amount of amounts) {
    await expect(area.getByText(amount).first(), `${amount} em ${where}`).toBeVisible()
  }
  // Foreign money must never wear a reais symbol.
  await expect(area.getByText(REAIS), `símbolo de real em ${where}`).toHaveCount(0)
  if (foreign === 'JP¥') {
    // Yen has no centavos, so a decimal on a yen figure is money that does not exist.
    await expect(area.getByText(YEN_WITH_CENTAVOS), `centavo de iene em ${where}`).toHaveCount(0)
  }
}

async function shoot(page: Page, name: string, viewport: string, theme: Theme, fullPage: boolean) {
  await page.screenshot({ path: `${OUT}/${name}-${viewport}-${theme}.png`, fullPage })
}

async function authenticatedAs(page: Page, username: string) {
  const me = await (await page.request.get(`${API}/auth/me`)).json()
  expect(me.username, 'usuário autenticado do cenário').toBe(username)
}

async function visit(page: Page, path: string, viewport: (typeof VIEWPORTS)[number]) {
  await page.setViewportSize({ width: viewport.width, height: viewport.height })
  await page.goto(path)
  // At mobile widths the shell's nav lives in a drawer whose overlay can cover the
  // page. Escape closes it, and is a no-op when already shut.
  await page.keyboard.press('Escape')
  await page.waitForLoadState('networkidle')
}

const BOXES = '.wishlist-card, .option-row, .wishlist-detail-facts, .price-kpis .card'

async function captureList(page: Page, seeded: Seeded, theme: Theme) {
  await authenticatedAs(page, seeded.username)
  for (const viewport of VIEWPORTS) {
    const where = `lista @ ${viewport.name} / ${theme}`
    await visit(page, '/wishlist', viewport)
    await expect(page, where).toHaveURL(/\/wishlist$/)
    await expectTheme(page, theme, viewport.width, where)

    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { name: 'Lista de desejos' }), where).toBeVisible()
    const usd = main.getByRole('listitem').filter({ hasText: 'Notebook importado' })
    const jpy = main.getByRole('listitem').filter({ hasText: 'Câmera importada' })
    await expect(usd, where).toBeVisible()
    await expect(jpy, where).toBeVisible()

    // The row shows one price: the last observed one (the seeded items have
    // observations: 1.150,00 and 128.000), plus the target price (900,00 and
    // 100.000). The best option is not shown while there is an observation.
    await expectCurrency(
      usd,
      [money('US$', '1.150,00'), money('US$', '900,00')],
      'US$',
      `item em dólares, ${where}`,
    )
    await expectCurrency(
      jpy,
      [money('JP¥', '128.000'), money('JP¥', '100.000')],
      'JP¥',
      `item em ienes, ${where}`,
    )
    await expect(main.getByText(REAIS), `símbolo de real em ${where}`).toHaveCount(0)
    await expect(page.locator('.skeleton'), where).toHaveCount(0, { timeout: 15_000 })
    await expectNoOverflow(page, BOXES, where)

    await settle(page)
    await shoot(page, 'lista', viewport.name, theme, true)
  }
}

interface ItemScenario {
  state: 'item-dolares' | 'item-ienes'
  symbol: 'US$' | 'JP¥'
  name: string
  /** Figures on the page itself: facts, options and the price summary. */
  amounts: RegExp[]
  cashMerchant: string
  /** What the purchase dialog's summary must say for the cash option. */
  summary: RegExp
  accountOption: RegExp
}

const USD_SCENARIO: ItemScenario = {
  state: 'item-dolares',
  symbol: 'US$',
  name: 'Notebook importado',
  amounts: [
    money('US$', '1.300,00'),
    money('US$', '900,00'),
    money('US$', '1.250,00'),
    money('US$', '1.150,00'),
    money('US$', '1.000,00'),
  ],
  cashMerchant: 'Loja Cash US',
  summary: /Compra à vista em Loja Cash US por US\$\s1\.250,00\./,
  accountOption: /^Conta em dólares/,
}

const JPY_SCENARIO: ItemScenario = {
  state: 'item-ienes',
  symbol: 'JP¥',
  name: 'Câmera importada',
  amounts: [
    money('JP¥', '150.000'),
    money('JP¥', '100.000'),
    money('JP¥', '129.000'),
    money('JP¥', '128.000'),
    money('JP¥', '125.000'),
  ],
  cashMerchant: 'Loja Cash JP',
  summary: /Compra à vista em Loja Cash JP por JP¥\s129\.000\./,
  accountOption: /^Conta em ienes/,
}

async function captureItem(
  page: Page,
  seeded: Seeded,
  itemId: number,
  scenario: ItemScenario,
  theme: Theme,
) {
  await authenticatedAs(page, seeded.username)
  for (const viewport of VIEWPORTS) {
    const where = `${scenario.state} @ ${viewport.name} / ${theme}`
    await visit(page, `/wishlist/${itemId}`, viewport)
    await expect(page, where).toHaveURL(new RegExp(`/wishlist/${itemId}$`))
    await expectTheme(page, theme, viewport.width, where)

    const main = page.getByRole('main')
    await expect(main.getByRole('heading', { name: scenario.name, exact: true }), where).toBeVisible()

    // The semantic state: the price history is there (summary, table, chart) and
    // every figure is legible in the item's own currency.
    const history = main.getByRole('region', { name: 'Histórico de preços' })
    await expect(history.getByRole('table'), `tabela em ${where}`).toBeVisible()
    const chart = history.getByRole('img', { name: /evolução/ })
    await expect(chart, `gráfico em ${where}`).toBeVisible()
    await expect(chart, `moeda no gráfico em ${where}`).toContainText(scenario.symbol)
    await expectCurrency(main, scenario.amounts, scenario.symbol, where)

    await expect(page.locator('.skeleton'), where).toHaveCount(0, { timeout: 15_000 })
    await expectNoOverflow(page, BOXES, where)
    await settle(page)
    await shoot(page, scenario.state, viewport.name, theme, true)

    // The purchase dialog, over the same page.
    const dialogWhere = `compra em ${where}`
    await main
      .getByRole('region', { name: 'Opções de compra' })
      .getByRole('listitem')
      .filter({ hasText: scenario.cashMerchant })
      .getByRole('button', { name: 'Comprar', exact: true })
      .click()
    const dialog = page.getByRole('dialog', { name: `Comprar — ${scenario.cashMerchant}` })
    await expect(dialog, dialogWhere).toBeVisible()
    await expect(dialog.locator('.option-execute-summary'), `resumo em ${dialogWhere}`).toContainText(
      scenario.summary,
    )
    await expect(
      dialog.getByLabel('Conta que paga (opcional)').getByRole('option', { name: scenario.accountOption }),
      `conta na moeda do item em ${dialogWhere}`,
    ).toBeEnabled()
    await expect(dialog.getByText(REAIS), `símbolo de real em ${dialogWhere}`).toHaveCount(0)
    if (scenario.symbol === 'JP¥') {
      await expect(
        dialog.getByText(YEN_WITH_CENTAVOS),
        `centavo de iene em ${dialogWhere}`,
      ).toHaveCount(0)
    }
    await expectNoOverflow(page, 'dialog, dialog .option-execute-summary', dialogWhere)
    await settle(page)
    await shoot(page, `${scenario.state}-compra`, viewport.name, theme, false)

    await page.keyboard.press('Escape')
    await expect(dialog, dialogWhere).toBeHidden()
  }
}

for (const theme of THEMES) {
  test(`lista de desejos: dólar e iene (${theme})`, async ({ browser }) => {
    test.setTimeout(300_000)
    const context = await themedContext(browser, theme)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await captureList(page, await seed(page, 'qa-wish-lista'), theme)
    await context.close()
  })

  test(`item da lista de desejos em dólares (${theme})`, async ({ browser }) => {
    test.setTimeout(300_000)
    const context = await themedContext(browser, theme)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    const seeded = await seed(page, 'qa-wish-usd')
    await captureItem(page, seeded, seeded.usd, USD_SCENARIO, theme)
    await context.close()
  })

  test(`item da lista de desejos em ienes (${theme})`, async ({ browser }) => {
    test.setTimeout(300_000)
    const context = await themedContext(browser, theme)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    const seeded = await seed(page, 'qa-wish-jpy')
    await captureItem(page, seeded, seeded.jpy, JPY_SCENARIO, theme)
    await context.close()
  })
}
