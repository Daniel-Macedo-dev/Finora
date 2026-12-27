import { writeFileSync } from 'node:fs'
import { expect, test, type Browser, type Page } from '@playwright/test'

/**
 * Pages move to the component kit one at a time, and so far the entries page is
 * the one on it. Every other loaded screen, and the app header above that page,
 * must be pixel for pixel what a frozen build of the previous tree draws.
 *
 * The shared empty, error and loading states are on the kit on every page, so
 * they are not held to the earlier build: each list a route here draws is given
 * something to show, which keeps the whole screen comparable. A screen that is
 * an empty state whatever the data is compared above the page only.
 *
 * Opt-in: VISUAL_QA=1, and for that comparison KIT_BASE_URL too (a server with
 * that earlier build). The API is answered here with made-up data, so no backend
 * is needed.
 */
const BASE = process.env.KIT_BASE_URL ?? ''

test.skip(!process.env.VISUAL_QA, 'só com VISUAL_QA=1')
test.setTimeout(420_000)
// The same page must paint the same bytes twice: without these, the edges of
// rounded corners move by one colour step from one load to the next.
test.use({
  launchOptions: {
    args: [
      '--disable-gpu',
      '--disable-gpu-rasterization',
      '--disable-partial-raster',
      '--disable-skia-runtime-opts',
      '--num-raster-threads=1',
      '--force-color-profile=srgb',
    ],
  },
})

const SIZES = [
  { width: 1000, height: 700 },
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
]

const TODAY = '2026-08-15'
const MONTH = '2026-08'
const STAMP = '2026-08-10T12:00:00Z'

const totals = (amount: number) => ({
  baseCurrency: 'BRL',
  byCurrency: [{ amount, currency: 'BRL' }],
  homogeneous: true,
  homogeneousCurrency: 'BRL',
  nativeTotal: amount,
  baseComplete: true,
  baseTotal: amount,
  unconvertedCurrencies: [],
})

const paged = (content: unknown[]) => ({
  content,
  page: 0,
  size: 20,
  totalElements: content.length,
  totalPages: content.length ? 1 : 0,
})

const category = { id: 1, name: 'Alimentação', type: 'EXPENSE' }
const account = {
  id: 1,
  name: 'Conta exemplo',
  type: 'CHECKING',
  openingBalance: 1000,
  currentBalance: 2450.5,
  currency: 'BRL',
  archived: false,
  displayOrder: 0,
}
const entry = {
  id: 1,
  type: 'EXPENSE',
  amount: 123.45,
  currency: 'BRL',
  description: 'Mercado exemplo',
  date: '2026-08-12',
  category,
  account: { id: 1, name: 'Conta exemplo', currency: 'BRL' },
  paymentMethod: 'PIX',
  legacyCredit: false,
  financiallyActive: true,
  legacyConversionStatus: null,
  generatedCardPurchaseId: null,
  wishlistItemId: null,
  notes: null,
  version: 1,
}
const invoice = {
  id: 1,
  cardId: 1,
  currency: 'BRL',
  referenceMonth: MONTH,
  closingDate: '2026-08-25',
  dueDate: '2026-09-05',
  status: 'PARTIALLY_PAID',
  purchaseTotal: 300,
  adjustmentsNet: 0,
  invoiceTotal: 300,
  amountPaid: 100,
  outstandingAmount: 200,
  installmentCount: 1,
}
const card = {
  id: 1,
  name: 'Cartão exemplo',
  issuer: 'Banco exemplo',
  brand: 'VISA',
  lastFourDigits: '0000',
  currency: 'BRL',
  closingDay: 25,
  dueDay: 5,
  defaultPaymentAccountId: 1,
  defaultPaymentAccountName: 'Conta exemplo',
  archived: false,
  limit: { currency: 'BRL', creditLimit: 3000, usedLimit: 200, availableLimit: 2800, utilizationPercent: 6.7 },
  currentCycle: { invoiceId: 1, referenceMonth: MONTH, closingDate: '2026-08-25', dueDate: '2026-09-05' },
  nextDueInvoice: invoice,
}
const settings = {
  baseCurrency: 'BRL',
  baseCurrencyChangeable: false,
  minimumCashBuffer: 500,
  maxInstallmentCommitmentRatio: 0.3,
  monthlyOpportunityRate: 0.008,
  budgetWarningThreshold: 0.8,
}
const commitment = {
  id: 1,
  description: 'Aluguel exemplo',
  amount: 900,
  currency: 'BRL',
  category,
  cadence: 'MONTHLY',
  dueDay: 20,
  startDate: '2026-01-20',
  endDate: null,
  active: true,
  paymentMethod: 'PIX',
  nextDueDate: '2026-08-20',
  executionMode: 'MANUAL',
  targetKind: 'PROJECTION_ONLY',
  accountId: null,
  accountName: null,
  creditCardId: null,
  creditCardName: null,
  installmentCount: 1,
  legacyProjectionOnly: false,
  failedOccurrences: 0,
}
const forecastMonth = { month: MONTH, inflows: 4000, outflows: 1100, net: 2900, endBalance: 5350.5 }
const forecast = {
  from: TODAY,
  to: '2026-09-14',
  accountId: null,
  baseCurrency: 'BRL',
  currency: 'BRL',
  openingBalance: 2450.5,
  projectedIncome: 4000,
  projectedAccountExpenses: 900,
  projectedInvoiceOutflows: 200,
  closingBalance: 5350.5,
  lowestBalance: 1550.5,
  lowestBalanceDate: '2026-08-20',
  firstNegativeDate: null,
  unassignedInflows: 0,
  unassignedOutflows: 0,
  byCurrency: [
    {
      currency: 'BRL',
      openingBalance: 2450.5,
      income: 4000,
      accountExpenses: 900,
      invoiceOutflows: 200,
      closingBalance: 5350.5,
      lowestBalance: 1550.5,
      lowestBalanceDate: '2026-08-20',
      firstNegativeDate: null,
      unassignedInflows: 0,
      unassignedOutflows: 0,
      assignedEventCount: 1,
      months: [forecastMonth],
    },
  ],
  events: [
    {
      date: '2026-08-20',
      description: 'Aluguel exemplo',
      amount: -900,
      currency: 'BRL',
      source: 'RECURRING_ACCOUNT_OCCURRENCE',
      accountId: 1,
      accountName: 'Conta exemplo',
      unassigned: false,
      commitmentId: 1,
      transactionId: null,
      invoiceId: null,
      creditCardId: null,
      balanceAfter: 1550.5,
      dueDate: '2026-08-20',
      dueStatus: 'AHEAD',
      scheduledDate: '2026-08-20',
    },
  ],
  months: [forecastMonth],
}
const dashboard = {
  month: MONTH,
  baseCurrency: 'BRL',
  accountBalances: totals(2450.5),
  income: totals(4000),
  expense: totals(1200),
  monthResult: totals(2800),
  savingsRate: 70,
  previousMonthExpense: totals(1100),
  expenseVariationPercent: 9.1,
  budgets: {
    totalLimit: 800,
    totalConsumed: 123.45,
    percentUsed: 15.4,
    budgetCount: 1,
    warningCount: 0,
    exceededCount: 0,
    incompleteCount: 0,
    staleCount: 0,
  },
  topCategories: [{ categoryId: 1, categoryName: 'Alimentação', amount: 123.45, currency: 'BRL', percentOfTotal: 100 }],
  trend: [{ currency: 'BRL', points: [{ month: '2026-07', income: 4000, expense: 1100 }, { month: MONTH, income: 4000, expense: 1200 }] }],
  upcomingCommitments: [],
  goals: [],
  recentTransactions: [entry],
  cards: null,
  futureCash: null,
}
const report = { income: totals(4000), expense: totals(1200), monthResult: totals(2800) }
const goal = {
  id: 1,
  name: 'Reserva exemplo',
  currency: 'BRL',
  targetAmount: 6000,
  currentAmount: 1500,
  remainingAmount: 4500,
  percentAchieved: 25,
  targetDate: '2027-06-30',
  status: 'IN_PROGRESS',
  suggestedMonthlyContribution: 450,
  version: 1,
}
const wish = {
  id: 1,
  name: 'Bicicleta exemplo',
  notes: null,
  category: null,
  currency: 'BRL',
  referencePrice: 2000,
  targetPrice: 1800,
  priority: 'MEDIUM',
  desiredDate: null,
  status: 'PLANNING',
  version: 1,
}

/** The answer to a read of the API, or undefined for one this file does not know. */
function answer(path: string): unknown {
  const answers: Array<[RegExp, unknown]> = [
    [/^\/auth\/me$/, { id: 1, displayName: 'Pessoa Exemplo', username: 'exemplo', hasRecoveryCode: true, createdAt: STAMP }],
    [/^\/settings$/, settings],
    [/^\/notifications\/unread-count$/, { count: 1 }],
    [
      /^\/notifications$/,
      paged([
        {
          id: 1,
          sourceKey: 'exemplo',
          type: 'RECURRING_DUE',
          severity: 'INFO',
          eventDate: '2026-08-20',
          title: 'Aluguel exemplo vence em breve',
          amount: 900,
          currency: 'BRL',
          resourceType: 'COMMITMENT',
          resourceId: 1,
          route: '/commitments',
          revision: 1,
          unread: true,
          dismissed: false,
          snoozed: false,
          snoozedUntil: null,
          firstSeenAt: STAMP,
          lastSeenAt: STAMP,
          resolvedAt: null,
        },
      ]),
    ],
    [
      /^\/notification-preferences$/,
      {
        enabled: true,
        upcomingLeadDays: 3,
        recurringDueEnabled: true,
        invoiceDueEnabled: true,
        executionFailureEnabled: true,
        cashRiskEnabled: true,
        browserEnabled: false,
        browserMinimumSeverity: 'WARNING',
        browserShowAmounts: false,
        browserEnabledAt: null,
      },
    ],
    [/^\/categories$/, [{ ...category, active: true, isDefault: true }]],
    [/^\/accounts$/, [account]],
    [/^\/accounts\/overview$/, { accounts: [account], totals: totals(2450.5), archivedTotals: totals(0) }],
    [/^\/transactions$/, paged([entry])],
    [/^\/dashboard$/, dashboard],
    [
      /^\/insights$/,
      {
        month: MONTH,
        baseCurrency: 'BRL',
        insights: [{ type: 'SAVINGS', severity: 'POSITIVE', title: 'Mês exemplo no azul', message: 'As entradas passaram as saídas.', amount: 2800, currency: 'BRL' }],
        aggregateCoverage: { complete: true, missingCurrencies: [], unavailableRules: [] },
      },
    ],
    [/^\/forecast$/, forecast],
    [/^\/commitments$/, [commitment]],
    [
      /^\/commitments\/upcoming$/,
      {
        from: TODAY,
        to: '2026-11-15',
        expenseTotals: totals(900),
        incomeTotals: totals(0),
        items: [{ commitmentId: 1, description: 'Aluguel exemplo', amount: 900, currency: 'BRL', category, dueDate: '2026-08-20', paymentMethod: 'PIX', scheduledDate: '2026-08-20' }],
      },
    ],
    [/^\/commitments\/1\/occurrences$/, { from: TODAY, to: '2026-11-15', occurrences: [] }],
    [/^\/credit-cards$/, [card]],
    [/^\/credit-cards\/1$/, card],
    [/^\/credit-cards\/1\/invoices$/, [invoice]],
    [
      /^\/credit-cards\/1\/invoices\/1$/,
      {
        invoice,
        installments: [{ id: 1, purchaseId: 1, description: 'Compra exemplo', merchant: null, categoryName: 'Alimentação', purchaseDate: '2026-08-02', sequenceNumber: 1, totalInstallments: 1, amount: 300, status: 'ACTIVE' }],
        adjustments: [],
        payments: [{ id: 1, accountId: 1, accountName: 'Conta exemplo', amount: 100, paidOn: '2026-08-05', status: 'COMPLETED', notes: null, reversedAt: null }],
      },
    ],
    [
      /^\/credit-cards\/1\/purchases$/,
      paged([{ id: 1, cardId: 1, description: 'Compra exemplo', merchant: null, category, purchaseDate: '2026-08-02', totalAmount: 300, installmentCount: 1, status: 'ACTIVE', wishlistItemId: null, notes: null, installments: [] }]),
    ],
    [
      /^\/legacy-conversions(\/inventory)?$/,
      {
        summary: { eligibleCount: 1, convertedCount: 0, reversedCount: 0, pendingAmount: 80, pendingTotals: totals(80) },
        page: paged([{ transactionId: 2, description: 'Crédito antigo exemplo', amount: 80, currency: 'BRL', date: '2026-03-10', category, accountName: null, state: 'ELIGIBLE', stateReasonCode: null, stateMessage: null, conversionId: null, generatedCardPurchaseId: null, cardId: null }]),
      },
    ],
    [
      /^\/exchange-rates(\/latest)?$/,
      paged([{ id: 1, from: 'USD', to: 'BRL', rateDate: '2026-08-14', rate: '5.4000000000', source: 'MANUAL', version: 1, ageDays: 1, freshness: 'FRESH', createdAt: STAMP, updatedAt: STAMP }]),
    ],
    [
      /^\/statement-imports$/,
      paged([{ id: 1, createdAt: STAMP, accountId: 1, accountName: 'Conta exemplo', accountCurrency: 'BRL', currencySource: 'ACCOUNT', declaredCurrency: null, originalFilename: 'extrato-exemplo.csv', format: 'CSV', status: 'COMPLETED', totalRows: 3, importedCount: 3, failedCount: 0, confirmedAt: STAMP, undoneAt: null }]),
    ],
    [/^\/category-mapping-rules$/, []],
    [
      /^\/reports\/annual$/,
      {
        year: 2026,
        baseCurrency: 'BRL',
        months: Array.from({ length: 12 }, (_, i) => ({
          month: i + 1,
          byCategory: [{ categoryId: 1, categoryName: 'Alimentação', type: 'EXPENSE', nativeByCurrency: [{ currency: 'BRL', amount: 1200 }] }],
          totals: report,
        })),
        yearTotals: report,
      },
    ],
    [
      /^\/budgets$/,
      {
        month: MONTH,
        baseCurrency: 'BRL',
        totalLimit: 800,
        totalConsumed: 123.45,
        consumedTotals: totals(123.45),
        totalRemaining: 676.55,
        percentUsed: 15.4,
        exceededCount: 0,
        warningCount: 0,
        incompleteCount: 0,
        staleCount: 0,
        budgets: [{ id: 1, month: MONTH, category, limitAmount: 800, currency: 'BRL', consumedAmount: 123.45, consumedTotals: totals(123.45), remainingAmount: 676.55, percentUsed: 15.4, status: 'HEALTHY', version: 1 }],
      },
    ],
    [/^\/goals$/, [goal]],
    [/^\/wishlist$/, [{ ...wish, optionCount: 1, bestNominalCost: 1900, priceObservationCount: 1, latestObservedPrice: 1900, latestObservedOn: '2026-08-10', historicalMinimum: 1900, targetReached: false }]],
    [
      /^\/wishlist\/1$/,
      { ...wish, options: [{ id: 1, merchant: 'Loja exemplo', kind: 'CASH', basePrice: 1900, shipping: 0, fees: 0, nominalCost: 1900, installmentCount: null, installmentAmount: null, creditCardId: null, creditCardName: null, notes: null, version: 1 }] },
    ],
    [
      /^\/wishlist\/1\/analysis$/,
      { availability: 'EXCHANGE_RATE_REQUIRED', itemId: 1, itemName: 'Bicicleta exemplo', baseCurrency: 'BRL', itemCurrency: 'BRL', missingCurrencies: ['USD'], unavailableReasons: [{ code: 'RATE_MISSING', message: 'Falta uma cotação para analisar.' }] },
    ],
    [
      /^\/wishlist\/1\/price-history-summary$/,
      { observationCount: 1, seriesCount: 1, firstObservedOn: '2026-08-10', lastObservedOn: '2026-08-10', bestCurrentOptionCost: 1900, latestObservedBestCost: 1900, previousComparableCost: null, absoluteChange: null, percentageChange: null, historicalMinimum: 1900, historicalMaximum: 1900, historicalAverage: 1900, targetPrice: 1800, distanceToTarget: 100, distanceToTargetPercentage: 5.56, targetReached: false, latestMerchant: 'Loja exemplo', latestPaymentKind: 'CASH', latestSeriesKey: 'OPTION:1', daysSinceLatestObservation: 5 },
    ],
    [
      /^\/wishlist\/1\/price-history-series$/,
      { from: '2026-02-15', to: TODAY, points: [{ observedOn: '2026-08-10', nominalCost: 1900, observationCount: 1, snapshotId: 1 }] },
    ],
    [
      /^\/wishlist\/1\/price-snapshots$/,
      paged([{ id: 1, purchaseOptionId: 1, linkedOptionAvailable: true, seriesKey: 'OPTION:1', merchant: 'Loja exemplo', paymentKind: 'CASH', basePrice: 1900, shipping: 0, fees: 0, nominalCost: 1900, installmentCount: null, installmentAmount: null, observedOn: '2026-08-10', offerUrl: null, notes: null, version: 1 }]),
    ],
  ]
  return answers.find(([pattern]) => pattern.test(path))?.[1]
}

/** Each route with a piece of made-up data (or fixed text) that proves it drew. */
const PUBLIC: Array<[string, string | RegExp]> = [
  ['/login', /Entrar/],
  ['/register', /Criar conta/],
  ['/forgot-password', /Código de recuperação/i],
]

const SIGNED_IN: Array<[string, string | RegExp]> = [
  ['/dashboard', 'Aluguel exemplo'],
  ['/month-summary', 'Maiores gastos de agosto'],
  ['/statement-imports', 'extrato-exemplo.csv'],
  ['/accounts', 'Conta exemplo'],
  ['/credit-cards', 'Cartão exemplo'],
  ['/credit-cards/1', 'Cartão exemplo'],
  ['/credit-cards/1/invoices/1', 'Compra exemplo'],
  ['/legacy-credit', 'Crédito antigo exemplo'],
  ['/exchange-rates', /USD/],
  ['/reports', 'Alimentação'],
  ['/budgets', 'Alimentação'],
  ['/commitments', 'Aluguel exemplo'],
  ['/forecast', 'Aluguel exemplo'],
  ['/goals', 'Reserva exemplo'],
  ['/wishlist', 'Bicicleta exemplo'],
  ['/wishlist/1', 'Loja exemplo'],
  ['/settings', /Moeda base/],
  ['/profile', 'Pessoa Exemplo'],
  ['/notifications', 'Aluguel exemplo vence em breve'],
]

async function openPage(
  browser: Browser,
  options: { size: (typeof SIZES)[number]; scheme: 'light' | 'dark'; signedIn: boolean },
  unknown: Set<string>,
) {
  const context = await browser.newContext({
    viewport: options.size,
    colorScheme: options.scheme,
    reducedMotion: 'reduce',
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    serviceWorkers: 'block',
  })
  await context.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const path = new URL(route.request().url()).pathname.slice('/api'.length)
      // The two calls the app makes on its own that carry no data.
      if (path === '/auth/csrf' || path === '/notifications/sync') return route.fulfill({ status: 204 })
      if (!options.signedIn) return route.fulfill({ status: 401, json: { status: 401 } })
      const body = route.request().method() === 'GET' ? answer(path) : undefined
      if (body === undefined) {
        unknown.add(`${route.request().method()} ${path}`)
        return route.fulfill({ status: 404, json: { status: 404 } })
      }
      return route.fulfill({ json: body })
    },
  )
  const page = await context.newPage()
  await page.clock.setFixedTime(new Date(`${TODAY}T12:00:00-03:00`))
  return page
}

/** The screen once it stopped changing: two shots in a row that are the same. */
async function settledShot(page: Page, url: string, proof: string | RegExp, header: boolean) {
  await page.goto(url)
  await expect(page.getByText(proof).filter({ visible: true }).first(), `${url} drew nothing`).toBeVisible()
  await page.waitForLoadState('networkidle')
  await page.evaluate(() => document.fonts.ready)
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Tentar novamente' })).toHaveCount(0)
  return still(page, url, () =>
    header
      ? page.locator('.shell-header').screenshot({ animations: 'disabled', caret: 'hide' })
      : page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' }),
  )
}

async function still(page: Page, what: string, shoot: () => Promise<Buffer>) {
  let last = await shoot()
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(150)
    const next = await shoot()
    if (next.equals(last)) return next
    last = next
  }
  throw new Error(`${what} never stopped changing`)
}

/** A form dialog of another page, and the question it asks before closing. */
async function otherDialog(page: Page, origin: string): Promise<Array<[string, Buffer]>> {
  await page.goto(`${origin}/accounts`)
  await page.getByRole('button', { name: 'Nova conta' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Nova conta' })
  await expect(dialog).toBeVisible()
  await page.waitForLoadState('networkidle')
  const shoot = () => page.screenshot({ animations: 'disabled', caret: 'hide' })
  const form = await still(page, 'the dialog', shoot)
  await dialog.getByRole('textbox').first().fill('Reserva exemplo')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('alertdialog')).toBeVisible()
  return [
    ['dialog', form],
    ['dialog-question', await still(page, 'the question', shoot)],
  ]
}

/** Pixels that differ between two PNGs and the box around them; a change of size counts every pixel. */
async function differingPixels(page: Page, a: Buffer, b: Buffer): Promise<{ count: number; where: string }> {
  if (a.equals(b)) return { count: 0, where: '' }
  return page.evaluate(
    async ([left, right]) => {
      const read = async (data: string) => {
        const image = new Image()
        image.src = `data:image/png;base64,${data}`
        await image.decode()
        const canvas = new OffscreenCanvas(image.width, image.height)
        const context = canvas.getContext('2d')!
        context.drawImage(image, 0, 0)
        return context.getImageData(0, 0, image.width, image.height)
      }
      const [one, two] = [await read(left), await read(right)]
      if (one.width !== two.width || one.height !== two.height) {
        return {
          count: Math.max(one.width * one.height, two.width * two.height),
          where: `size ${one.width}x${one.height} -> ${two.width}x${two.height}`,
        }
      }
      let count = 0
      let [x0, y0, x1, y1, delta] = [one.width, one.height, 0, 0, 0]
      for (let i = 0; i < one.data.length; i += 4) {
        const change = Math.max(...[0, 1, 2, 3].map((k) => Math.abs(one.data[i + k] - two.data[i + k])))
        if (change === 0) continue
        count++
        const x = (i / 4) % one.width
        const y = Math.floor(i / 4 / one.width)
        ;[x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)]
        delta = Math.max(delta, change)
      }
      return { count, where: `x ${x0}-${x1}, y ${y0}-${y1}, largest channel step ${delta}` }
    },
    [a.toString('base64'), b.toString('base64')],
  )
}

test('the entries page follows a theme switched with it open', async ({ browser, baseURL }) => {
  const unknown = new Set<string>()
  const page = await openPage(browser, { size: SIZES[1], scheme: 'light', signedIn: true }, unknown)
  await page.goto(`${baseURL}/transactions`)
  await expect(page.getByText('Mercado exemplo')).toBeVisible()

  // What each part paints, beside what its token is worth on this page now.
  const painted = () =>
    page.evaluate(() => {
      const worth = (token: string) => {
        const probe = document.body.appendChild(document.createElement('i'))
        probe.style.color = `var(${token})`
        const colour = getComputedStyle(probe).color
        probe.remove()
        return colour
      }
      const style = (selector: string) => getComputedStyle(document.querySelector(selector)!)
      const button = style('.page-actions button[data-slot="button"]')
      const field = style('input.tx-search')
      return {
        'kit button, fill': [button.backgroundColor, worth('--cta-bg')],
        'kit button, ink': [button.color, worth('--cta-ink')],
        'field, fill': [field.backgroundColor, worth('--bg-surface')],
        'field, edge': [field.borderTopColor, worth('--control-border')],
        'rule under the day': [style('.tx-day').borderBottomColor, worth('--border')],
      }
    })
  // Colours ease from one theme to the other: wait for each to reach its token.
  const settled = async () => {
    await expect
      .poll(async () => Object.entries(await painted()).filter(([, [shown, token]]) => shown !== token))
      .toEqual([])
    return painted()
  }

  const light = await settled()
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  const dark = await settled()

  for (const part of Object.keys(light) as Array<keyof typeof light>) {
    expect(dark[part][0], part).not.toBe(light[part][0])
  }
  expect([...unknown], 'API reads without made-up data').toEqual([])
  await page.context().close()
})

test.describe('beside the earlier build', () => {
  test.skip(!BASE, 'só com KIT_BASE_URL')

  for (const size of SIZES) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`nothing outside the entries page changes, ${size.width}x${size.height} ${scheme}`, async ({
        browser,
        baseURL,
      }, info) => {
        const unknown = new Set<string>()
        const different: string[] = []
        for (const signedIn of [false, true]) {
          const options = { size, scheme, signedIn }
          const before = await openPage(browser, options, unknown)
          const after = await openPage(browser, options, unknown)
          const routes: Array<[string, string | RegExp, boolean]> = signedIn
            ? [
                ...SIGNED_IN.map(([path, proof]): [string, string | RegExp, boolean] => [path, proof, false]),
                // Above the page only: the entries page is on the kit, and
                // offline sync with no unlocked copy is an empty state.
                ['/transactions', 'Mercado exemplo', true],
                ['/offline-sync', /offline/i, true],
              ]
            : PUBLIC.map(([path, proof]) => [path, proof, false])
          for (const [path, proof, header] of routes) {
            const was = await settledShot(before, `${BASE}${path}`, proof, header)
            const is = await settledShot(after, `${baseURL}${path}`, proof, header)
            const { count, where } = await differingPixels(after, was, is)
            if (count > 0) {
              const name = `${path.replace(/\W+/g, '-').slice(1)}${header ? '-header' : ''}`
              writeFileSync(info.outputPath(`${name}-base.png`), was)
              writeFileSync(info.outputPath(`${name}-current.png`), is)
              different.push(`${path}${header ? ' (header)' : ''}: ${count} pixels (${where})`)
            }
          }
          if (signedIn) {
            const were = await otherDialog(before, BASE)
            const are = await otherDialog(after, baseURL!)
            for (const [index, [name, was]] of were.entries()) {
              const { count, where } = await differingPixels(after, was, are[index][1])
              if (count > 0) {
                writeFileSync(info.outputPath(`${name}-base.png`), was)
                writeFileSync(info.outputPath(`${name}-current.png`), are[index][1])
                different.push(`${name} of /accounts: ${count} pixels (${where})`)
              }
            }
          }
          await before.context().close()
          await after.context().close()
        }
        expect([...unknown], 'API reads without made-up data').toEqual([])
        expect(different, 'screens that changed').toEqual([])
      })
    }
  }
})
