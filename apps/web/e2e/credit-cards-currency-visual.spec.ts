import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test'
import { pageGet, pagePost, registerViaUi, uniqueIdentity } from './helpers.ts'

/**
 * Visual QA for the credit-card screens now that they speak the card's currency.
 *
 * <p>Capture only — not a regression test. Run explicitly with:
 *   $env:VISUAL_QA = "1"; npx playwright test e2e/credit-cards-currency-visual.spec.ts
 *
 * <p>5 screens (list, detail and invoice of a USD card and of a JPY card) × 4
 * viewports × 2 themes = 40 frames. What each frame is supposed to show is
 * asserted before the shutter rather than judged from the thumbnail afterwards:
 * a dollar amount wearing a reais symbol, an invented centavo on a yen value,
 * a table pushing the page sideways or a figure clipped out of its box are all
 * invisible at contact-sheet size and all fail here instead.
 */
test.skip(!process.env.VISUAL_QA, 'Somente com VISUAL_QA=1')

const OUT = '../../qa-screenshots/credit-cards-currency'

const VIEWPORTS = [
  { name: '390x844', width: 390, height: 844 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '1280x800', width: 1280, height: 800 },
  { name: '1440x900', width: 1440, height: 900 },
]

const THEMES = ['light', 'dark'] as const
type Theme = (typeof THEMES)[number]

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

interface Seeded {
  username: string
  usd: { cardId: number; invoiceId: number }
  jpy: { cardId: number; invoiceId: number }
}

/**
 * A dollar card and a yen card, each with an installment purchase and a partial
 * payment from an account in the same currency, so every table on the invoice
 * screen has a row.
 */
async function seed(page: Page, prefix: string): Promise<Seeded> {
  const identity = await registerViaUi(page, uniqueIdentity(prefix))
  const categories = await (await pageGet(page, '/categories?type=EXPENSE')).json()
  const category = categories.find((entry: { name: string }) => entry.name === 'Compras')

  async function cardWithPurchase(options: {
    name: string
    currency: 'USD' | 'JPY'
    limit: number
    description: string
    total: number
    installments: number
    account: number
    payment: number
  }) {
    const card = await pagePost(page, '/credit-cards', {
      name: options.name,
      brand: 'VISA',
      creditLimit: options.limit,
      closingDay: 10,
      dueDay: 17,
      currency: options.currency,
      defaultPaymentAccountId: options.account,
    })
    expect(card.ok(), await card.text()).toBeTruthy()
    const cardId = (await card.json()).id as number
    const purchase = await pagePost(page, `/credit-cards/${cardId}/purchases`, {
      description: options.description,
      categoryId: category.id,
      purchaseDate: '2031-03-05',
      totalAmount: options.total,
      installmentCount: options.installments,
    })
    expect(purchase.ok(), await purchase.text()).toBeTruthy()
    const invoices = await (await pageGet(page, `/credit-cards/${cardId}/invoices`)).json()
    const invoiceId = invoices[0].id as number
    const payment = await pagePost(page, `/credit-cards/${cardId}/invoices/${invoiceId}/payments`, {
      accountId: options.account,
      amount: options.payment,
      paidOn: '2031-03-12',
    })
    expect(payment.ok(), await payment.text()).toBeTruthy()
    return { cardId, invoiceId }
  }

  const usdAccount = await createAccount(page, 'Conta Dólar', 'USD', 5000)
  const jpyAccount = await createAccount(page, 'Conta Iene', 'JPY', 900000)
  const usd = await cardWithPurchase({
    name: 'Cartão Viagem',
    currency: 'USD',
    limit: 5000,
    description: 'Hotel em Miami',
    total: 1000,
    installments: 2,
    account: usdAccount,
    payment: 200,
  })
  const jpy = await cardWithPurchase({
    name: 'Cartão Tóquio',
    currency: 'JPY',
    limit: 500000,
    description: 'Hotel em Tóquio',
    total: 30000,
    installments: 3,
    account: jpyAccount,
    payment: 4000,
  })
  return { username: identity.username, usd, jpy }
}

interface Screen {
  name: string
  currency: 'USD' | 'JPY'
  path: (seeded: Seeded) => string
  /** Proves the screen actually rendered the state this frame claims. */
  ready: (page: Page) => Promise<void>
}

/** A card's row in the list: its link holds the name only. */
function cardRow(page: Page, name: RegExp) {
  return page.getByRole('listitem').filter({ has: page.getByRole('link', { name }) })
}

const SCREENS: Screen[] = [
  {
    name: 'lista',
    currency: 'USD',
    path: () => '/credit-cards',
    async ready(page) {
      await expect(page.getByRole('link', { name: /Cartão Viagem/ })).toBeVisible()
      await expect(page.getByRole('link', { name: /Cartão Tóquio/ })).toBeVisible()
      await expect(cardRow(page, /Cartão Viagem/)).toContainText('US$')
      await expect(cardRow(page, /Cartão Tóquio/)).toContainText('JP¥')
    },
  },
  ...(['usd', 'jpy'] as const).flatMap((kind): Screen[] => {
    const currency = kind === 'usd' ? 'USD' : 'JPY'
    const card = kind === 'usd' ? 'Cartão Viagem' : 'Cartão Tóquio'
    const description = kind === 'usd' ? 'Hotel em Miami' : 'Hotel em Tóquio'
    const symbol = kind === 'usd' ? 'US$' : 'JP¥'
    return [
      {
        name: `detalhe-${kind}`,
        currency,
        path: (seeded) => `/credit-cards/${seeded[kind].cardId}`,
        async ready(page) {
          const purchases = page.getByRole('region', { name: 'Compras' })
          await expect(page.getByRole('heading', { name: card })).toBeVisible()
          await expect(purchases.getByRole('row', { name: new RegExp(description) })).toContainText(
            symbol,
          )
          await expect(page.getByRole('region', { name: 'Faturas', exact: true })).toContainText(symbol)
          await expect(page.getByText('Limite livre')).toContainText(symbol)
        },
      },
      {
        name: `fatura-${kind}`,
        currency,
        path: (seeded) =>
          `/credit-cards/${seeded[kind].cardId}/invoices/${seeded[kind].invoiceId}`,
        async ready(page) {
          const lines = page.getByRole('region', { name: 'Lançamentos' })
          // The account column is hidden on phones, so the payment row is found
          // by its status badge, which is always visible.
          const payments = page.getByRole('region', { name: 'Pagamentos' })
          await expect(page.getByRole('heading', { name: /Fatura de março de 2031/ })).toBeVisible()
          await expect(page.getByRole('region', { name: 'Resumo da fatura' })).toContainText(symbol)
          await expect(lines.getByRole('row', { name: new RegExp(description) })).toContainText(
            symbol,
          )
          await expect(payments.getByRole('row', { name: /Efetuado/ })).toContainText(symbol)
        },
      },
    ]
  }),
]

async function captureScreens(page: Page, seeded: Seeded, theme: Theme): Promise<void> {
  const me = await (await pageGet(page, '/auth/me')).json()
  expect(me.username, 'usuário autenticado do cenário').toBe(seeded.username)

  for (const viewport of VIEWPORTS) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height })
    for (const screen of SCREENS) {
      const where = `${screen.name} @ ${viewport.name} / ${theme}`
      await page.goto(screen.path(seeded))
      // At mobile widths the shell's nav lives in a drawer whose overlay can
      // cover the content. Escape closes it, and is a no-op when it is shut.
      await page.keyboard.press('Escape')
      await screen.ready(page)
      await page.waitForLoadState('networkidle')

      await expect(page.locator('html'), where).toHaveAttribute('data-theme', theme)
      expect(await page.evaluate(() => window.innerWidth), where).toBe(viewport.width)
      await expect(page.locator('.skeleton'), where).toHaveCount(0, { timeout: 15_000 })

      // Park the pointer outside the content so no hover state is photographed
      // as if it were the page's resting state, and let fonts settle.
      await page.mouse.move(0, 0)
      await page.evaluate(async () => {
        await document.fonts.ready
      })

      // A foreign amount wearing a reais symbol is the defect a thumbnail hides.
      const main = page.getByRole('main')
      await expect(main.getByText(/R\$/), `símbolo de real em ${where}`).toHaveCount(0)
      if (screen.name === 'lista') {
        // Both currencies share this screen: each card keeps its own symbol.
        await expect(main.getByText(/US\$/).first(), where).toBeVisible()
        await expect(main.getByText(/JP¥/).first(), where).toBeVisible()
      }
      // Yen has no centavos: an invented ",00" would be money that is not real.
      // The list shows both cards, so the yen tile is checked on its own.
      if (screen.currency === 'JPY' || screen.name === 'lista') {
        const yen = screen.name === 'lista' ? cardRow(page, /Cartão Tóquio/) : main
        // One amount element at a time: joined text would read the percentage
        // beside an amount as its cents.
        const amounts = await yen.locator('.money').allTextContents()
        expect(amounts.filter((text) => /JP¥/.test(text)).length, `valores em iene em ${where}`).toBeGreaterThan(0)
        expect(amounts.filter((text) => /JP¥\s?[\d.]+,\d/.test(text)), `centavo de iene em ${where}`).toEqual([])
      }

      const layout = await page.evaluate(() => {
        const root = document.documentElement
        const overflowing = (selector: string) =>
          Array.from(document.querySelectorAll(selector)).filter(
            (node) => node.scrollWidth - node.clientWidth > 1,
          ).length
        return {
          page: root.scrollWidth - root.clientWidth,
          cards: overflowing('.cc-row, .cc-utilization, .cc-invoice-figures'),
        }
      })
      expect(layout.page, `rolagem horizontal da página em ${where}`).toBeLessThanOrEqual(1)
      expect(layout.cards, `card com rolagem lateral em ${where}`).toBe(0)

      await page.screenshot({
        path: `${OUT}/${screen.name}-${viewport.name}-${theme}.png`,
        fullPage: true,
      })
    }
  }
}

for (const theme of THEMES) {
  test(`cartões em dólar e iene (${theme})`, async ({ browser }) => {
    test.setTimeout(300_000)
    const context = await themedContext(browser, theme)
    const page = await context.newPage()
    page.setDefaultTimeout(20_000)
    await captureScreens(page, await seed(page, `qa-cartoes-${theme}`), theme)
    await context.close()
  })
}
