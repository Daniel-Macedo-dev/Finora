import { expect, test, type Page } from '@playwright/test'
import { pageGet, pagePost, registerViaUi, uniqueIdentity } from './helpers.ts'

/**
 * The purchase analysis of a foreign-currency item, converted into the base
 * currency through the owner's own quotations.
 *
 * <p>Three outcomes, read from the real `/analysis` response rendered by the
 * real panel: a fresh quotation gives a verdict with the item-currency and the
 * base-currency amounts apart and the quotation cited; a quotation older than
 * the withhold threshold keeps the figures but takes the verdict away; no
 * quotation (or somebody else's) keeps the analysis unavailable, as before.
 *
 * <p>Everything is prepared through the ordinary authenticated API with
 * synthetic data. Dates are relative to "today" in the browser's calendar, never
 * fixed days, so the run does not depend on when it happens.
 */

/** yyyy-MM-dd, `daysAgo` days before today, in the local calendar. */
function isoDaysAgo(daysAgo: number): string {
  const date = new Date()
  date.setDate(date.getDate() - daysAgo)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

/** dd/MM/yyyy, the way the panel prints a quotation date. */
function brDate(iso: string): string {
  const [year, month, day] = iso.split('-')
  return `${day}/${month}/${year}`
}

function analysisSection(page: Page) {
  return page.getByRole('region', { name: 'Análise de compra' })
}

async function account(page: Page, name: string, balance: number) {
  const response = await pagePost(page, '/accounts', {
    name,
    type: 'CHECKING',
    openingBalance: balance,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function rate(page: Page, from: string, to: string, rateDate: string, value: number) {
  const response = await pagePost(page, '/exchange-rates', {
    from,
    to,
    rateDate,
    rate: value,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function usdItemWithCashOption(page: Page, name: string, price: number) {
  const created = await pagePost(page, '/wishlist', {
    name,
    priority: 'MEDIUM',
    status: 'MONITORING',
    currency: 'USD',
  })
  expect(created.ok(), await created.text()).toBeTruthy()
  const item = (await created.json()) as { id: number }
  const option = await pagePost(page, `/wishlist/${item.id}/options`, {
    merchant: 'Store Miami',
    kind: 'CASH',
    basePrice: price,
    shipping: 0,
    fees: 0,
  })
  expect(option.ok(), await option.text()).toBeTruthy()
  return item
}

/** Opens the item and waits for the analysis to have resolved either way. */
async function openAnalysis(page: Page, itemId: number) {
  await page.goto(`/wishlist/${itemId}`)
  await expect(page.getByRole('heading', { name: 'Análise de compra' })).toBeVisible()
  await expect(analysisSection(page).locator('.skeleton')).toHaveCount(0)
}

async function expectNoVerdict(page: Page) {
  for (const verdict of ['Comprar à vista', 'Comprar parcelado', 'Aguardar', 'Sem opções']) {
    await expect(page.getByText(verdict, { exact: true })).toHaveCount(0)
  }
  await expect(page.getByRole('region', { name: 'Recomendação', exact: true })).toHaveCount(0)
  await expect(page.getByText('Recomendada', { exact: true })).toHaveCount(0)
}

test.describe('Cenário — Análise de compra convertida', () => {
  test('cotação de hoje converte o item e cita a taxa e a data', async ({ page }) => {
    await registerViaUi(page)
    await account(page, 'Conta', 20000)
    const today = isoDaysAgo(0)
    await rate(page, 'USD', 'BRL', today, 5.4321)
    const item = await usdItemWithCashOption(page, 'Câmera importada', 1000)

    await openAnalysis(page, item.id)

    const section = analysisSection(page)
    await expect(page.getByText('Comprar à vista', { exact: true })).toBeVisible()
    // The two currencies side by side, each labelled as what it is.
    await expect(section.getByText('US$ 1.000,00').first()).toBeVisible()
    await expect(section.getByText('R$ 5.432,10 na moeda base')).toBeVisible()
    await expect(section.getByText('R$ 14.567,90', { exact: true })).toBeVisible()
    await expect(section.getByText(/Valores das opções em/)).toContainText('USD — Dólar americano')
    await expect(section.getByText(/Valores das opções em/)).toContainText('BRL — Real brasileiro')
    // The explanation and the applied rates both name the quotation.
    const rates = page.getByRole('region', { name: 'Cotações aplicadas' })
    await expect(rates).toContainText('USD → BRL')
    await expect(rates).toContainText('5,4321')
    await expect(rates).toContainText(brDate(today))
    await expect(section.getByText(/Conversão feita com a cotação USD→BRL/)).toContainText(
      brDate(today),
    )
    await expect(page.getByRole('alert')).toHaveCount(0)
  })

  test('a análise retorna a mesma resposta para a API e para a tela', async ({ page }) => {
    await registerViaUi(page)
    await account(page, 'Conta', 20000)
    await rate(page, 'USD', 'BRL', isoDaysAgo(0), 5.4321)
    const item = await usdItemWithCashOption(page, 'Notebook importado', 1000)

    const response = await pageGet(page, `/wishlist/${item.id}/analysis`)
    expect(response.ok(), await response.text()).toBeTruthy()
    const body = (await response.json()) as {
      availability: string
      itemCurrency: string
      baseCurrency: string
      appliedRates: Array<{ from: string; to: string; rate: string }>
      options: Array<{ currency: string; nominalCostBase: number; cashAfterPurchase: number }>
    }
    expect(body.availability).toBe('AVAILABLE')
    expect(body.itemCurrency).toBe('USD')
    expect(body.baseCurrency).toBe('BRL')
    expect(body.appliedRates).toHaveLength(1)
    expect(body.options[0].currency).toBe('USD')
    expect(body.options[0].nominalCostBase).toBeCloseTo(5432.1, 2)
    expect(body.options[0].cashAfterPurchase).toBeCloseTo(14567.9, 2)
  })

  test('cotação de 12 dias ainda recomenda, mas pede para conferir', async ({ page }) => {
    await registerViaUi(page)
    await account(page, 'Conta', 20000)
    const rateDate = isoDaysAgo(12)
    await rate(page, 'USD', 'BRL', rateDate, 5.4321)
    const item = await usdItemWithCashOption(page, 'Tablet', 1000)

    await openAnalysis(page, item.id)

    await expect(page.getByText('Comprar à vista', { exact: true })).toBeVisible()
    const rates = page.getByRole('region', { name: 'Cotações aplicadas' })
    await expect(rates).toContainText(brDate(rateDate))
    await expect(rates).toContainText('12 dias')
    await expect(rates.getByText('Confira', { exact: true })).toBeVisible()
    await expect(page.getByText(/12 dias antes/)).toBeVisible()
  })

  test('cotação de 40 dias mantém os valores e retira a recomendação', async ({ page }) => {
    await registerViaUi(page)
    await account(page, 'Conta', 20000)
    const rateDate = isoDaysAgo(40)
    await rate(page, 'USD', 'BRL', rateDate, 5.4321)
    const item = await usdItemWithCashOption(page, 'Monitor importado', 1000)

    await openAnalysis(page, item.id)

    const section = analysisSection(page)
    await expect(
      page.getByRole('heading', { level: 3, name: /Recomendação indisponível: cotação desatualizada/ }),
    ).toBeVisible()
    const reason = analysisSection(page).getByRole('status').filter({ hasText: '40 dias' })
    await expect(reason).toContainText(brDate(rateDate))
    await expect(reason).toContainText('acima do limite de 30 dias')
    await expectNoVerdict(page)
    // The figures stay, in their own currencies.
    await expect(section.getByText('US$ 1.000,00').first()).toBeVisible()
    await expect(section.getByText('R$ 5.432,10 na moeda base')).toBeVisible()
    await expect(
      page.getByRole('region', { name: 'Cotações aplicadas' }).getByText('Desatualizada'),
    ).toBeVisible()
    // Nothing failed: a withheld verdict is an explanation, not an error.
    await expect(page.getByRole('alert')).toHaveCount(0)
    // The rest of the page is still there.
    await expect(page.getByRole('heading', { name: 'Opções de compra' })).toBeVisible()
  })

  test('sem cotação a análise continua indisponível', async ({ page }) => {
    await registerViaUi(page)
    await account(page, 'Conta', 20000)
    const item = await usdItemWithCashOption(page, 'Câmera sem cotação', 1000)

    await openAnalysis(page, item.id)

    await expect(page.getByRole('region', { name: 'Análise indisponível' })).toBeVisible()
    await expect(page.getByRole('region', { name: 'Cotações aplicadas' })).toHaveCount(0)
    await expectNoVerdict(page)
  })

  test('a cotação de outra pessoa não converte o meu item', async ({ page, browser }) => {
    const other = await browser.newContext()
    const otherPage = await other.newPage()
    await registerViaUi(otherPage, uniqueIdentity('dona'))
    await rate(otherPage, 'USD', 'BRL', isoDaysAgo(0), 5.4321)
    await other.close()

    await registerViaUi(page)
    await account(page, 'Conta', 20000)
    const item = await usdItemWithCashOption(page, 'Item sem cotação própria', 1000)

    await openAnalysis(page, item.id)

    await expect(page.getByRole('region', { name: 'Análise indisponível' })).toBeVisible()
    await expectNoVerdict(page)
  })
})

/**
 * Visual QA: capture only. Run explicitly with
 *   VISUAL_QA=1 npx playwright test e2e/purchase-analysis-converted.spec.ts -g "visual"
 *
 * 3 states (fresh, 12-day and 40-day quotation) x 2 viewports x 2 themes.
 * Horizontal overflow is asserted before every shutter.
 */
test.describe('visual', () => {
  test.skip(!process.env.VISUAL_QA, 'Somente com VISUAL_QA=1')

  const OUT = process.env.VISUAL_QA_OUT ?? '../../qa-screenshots/purchase-analysis-converted'
  const VIEWPORTS = [
    { name: '390x844', width: 390, height: 844 },
    { name: '1440x900', width: 1440, height: 900 },
  ]
  const STATES = [
    { name: 'fresh', daysAgo: 0 },
    { name: 'stale-12d', daysAgo: 12 },
    { name: 'withheld-40d', daysAgo: 40 },
  ]

  for (const theme of ['light', 'dark'] as const) {
    for (const state of STATES) {
      test(`captures ${state.name} ${theme}`, async ({ browser }) => {
        const context = await browser.newContext({
          locale: 'pt-BR',
          colorScheme: theme,
          reducedMotion: 'reduce',
          viewport: { width: 1440, height: 900 },
        })
        await context.addInitScript((value) => {
          localStorage.setItem('finora.theme', value as string)
        }, theme)
        const page = await context.newPage()
        await registerViaUi(page)
        await account(page, 'Conta', 20000)
        await rate(page, 'USD', 'BRL', isoDaysAgo(state.daysAgo), 5.4321)
        const item = await usdItemWithCashOption(page, 'Câmera importada', 1000)
        for (const viewport of VIEWPORTS) {
          await page.setViewportSize({ width: viewport.width, height: viewport.height })
          await openAnalysis(page, item.id)
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
          )
          expect(overflow, 'no horizontal scroll').toBeLessThanOrEqual(0)
          await page.screenshot({
            path: `${OUT}/${state.name}-${theme}-${viewport.name}.png`,
            fullPage: true,
          })
        }
        await context.close()
      })
    }
  }
})
