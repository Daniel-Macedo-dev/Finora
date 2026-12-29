/**
 * What the screen captures share: a fake API with made-up data, the pages and
 * the text that proves each drew, the waiting for a still screen, the pixel
 * comparison and the report of the capture command.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { expect, type Browser, type BrowserContext, type Page, type Request } from '@playwright/test'
import type { Reporter, TestCase, TestResult } from '@playwright/test/reporter'

/**
 * The same page must paint the same bytes twice: without these, the edges of
 * rounded corners move by one colour step from one load to the next.
 */
export const STABLE_PIXELS = [
  '--disable-gpu',
  '--disable-gpu-rasterization',
  '--disable-partial-raster',
  '--disable-skia-runtime-opts',
  '--num-raster-threads=1',
  '--force-color-profile=srgb',
]

export const SIZES = [
  { width: 1000, height: 700 },
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
]

export type Size = (typeof SIZES)[number]
export type Scheme = 'light' | 'dark'

export const TODAY = '2026-08-15'
export const MONTH = '2026-08'
const STAMP = '2026-08-10T12:00:00Z'

export const totals = (amount: number) => ({
  baseCurrency: 'BRL',
  byCurrency: [{ amount, currency: 'BRL' }],
  homogeneous: true,
  homogeneousCurrency: 'BRL',
  nativeTotal: amount,
  baseComplete: true,
  baseTotal: amount,
  unconvertedCurrencies: [],
})

export const paged = (content: unknown[]) => ({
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

/** Who is signed in. */
export const person = { id: 1, displayName: 'Pessoa Exemplo', username: 'exemplo', hasRecoveryCode: true, createdAt: STAMP }

/** The answer to a read of the API, or undefined for one this file does not know. */
export function answer(path: string): unknown {
  const answers: Array<[RegExp, unknown]> = [
    [/^\/auth\/me$/, person],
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
        installments: [{ id: 1, purchaseId: 1, description: 'Compra exemplo', merchant: 'Papelaria exemplo', categoryName: 'Alimentação', purchaseDate: '2026-08-02', sequenceNumber: 1, totalInstallments: 1, amount: 300, status: 'ACTIVE' }],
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
    [/^\/wishlist\/1\/price-history-series$/, { from: '2026-02-15', to: TODAY, points: [{ observedOn: '2026-08-10', nominalCost: 1900, observationCount: 1, snapshotId: 1 }] }],
    [
      /^\/wishlist\/1\/price-snapshots$/,
      paged([{ id: 1, purchaseOptionId: 1, linkedOptionAvailable: true, seriesKey: 'OPTION:1', merchant: 'Loja exemplo', paymentKind: 'CASH', basePrice: 1900, shipping: 0, fees: 0, nominalCost: 1900, installmentCount: null, installmentAmount: null, observedOn: '2026-08-10', offerUrl: null, notes: null, version: 1 }]),
    ],
  ]
  return answers.find(([pattern]) => pattern.test(path))?.[1]
}

/** Each route with a piece of made-up data (or fixed text) that proves it drew. */
export const PUBLIC: Array<[string, string | RegExp]> = [
  ['/login', /Entrar/],
  ['/register', /Criar conta/],
  ['/forgot-password', /Código de recuperação/i],
]

export const SIGNED_IN: Array<[string, string | RegExp]> = [
  ['/dashboard', 'Aluguel exemplo'],
  ['/month-summary', 'Maiores gastos de agosto'],
  ['/statement-imports', 'extrato-exemplo.csv'],
  ['/accounts', 'Conta exemplo'],
  ['/credit-cards', 'Cartão exemplo'],
  ['/credit-cards/1', 'Cartão exemplo'],
  ['/credit-cards/1/invoices/1', 'Compra exemplo'],
  ['/legacy-credit', 'Crédito antigo exemplo'],
  // The date of the made-up rate: "USD" alone is in the page's own text.
  ['/exchange-rates', '14/08/2026'],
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

const WEB = fileURLToPath(new URL('..', import.meta.url))

/** The build the captures show: the one already made in this checkout. */
export const BUILD = join(WEB, 'dist')

/** Where captures and reports go; Git ignores it. */
export const OUTPUT = join(WEB, 'qa-screenshots', 'screens')

/** Never listened on: every request to it is answered from a build folder. */
export const BUILD_ORIGIN = 'http://localhost:4999'

/** The other build to compare with (SHOTS_BEFORE), named by its index.html. */
export function beforeBuild(): { folder: string; hash: string } | null {
  const given = process.env.SHOTS_BEFORE
  if (!given) return null
  // npm runs the script inside apps/web: a relative path is read from where it was typed.
  const folder = resolve(process.env.INIT_CWD ?? process.cwd(), given)
  requireBuild(folder, `SHOTS_BEFORE must be the folder of another build.`)
  const hash = createHash('sha256').update(readFileSync(join(folder, 'index.html'))).digest('hex').slice(0, 12)
  return { folder, hash }
}

export function requireBuild(folder: string, hint: string): void {
  if (!existsSync(join(folder, 'index.html'))) {
    throw new Error(`No index.html in ${folder}. ${hint}`)
  }
}

const CONTENT_TYPES: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

/** Answers BUILD_ORIGIN from the files of a build folder, with no server. */
async function serveBuild(context: BrowserContext, folder: string) {
  requireBuild(folder, 'Run "npm run build" first.')
  const root = resolve(folder)
  await context.route(
    (url) => url.origin === BUILD_ORIGIN && !url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname } = new URL(route.request().url())
      let file = resolve(root, `.${decodeURIComponent(pathname)}`)
      if (!file.startsWith(root + sep) || !existsSync(file) || !statSync(file).isFile()) {
        // A file that is not there is missing; any other address is a route of the app.
        if (extname(pathname)) return route.fulfill({ status: 404 })
        file = join(root, 'index.html')
      }
      return route.fulfill({ path: file, contentType: CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' })
    },
  )
}

/** What one call of the API answers instead of the data above. */
export interface Reply {
  status?: number
  body?: unknown
  /** Never answered, so that the screen stays loading. */
  hold?: boolean
}

/**
 * Keyed by method and path without "/api", as in "GET /goals". A key with a
 * query answers only that one, and comes first.
 */
export type Replies = Record<string, Reply>

/** The calls left unanswered on purpose: nothing waits for them. */
const held = new WeakSet<Request>()

/**
 * The long-names variant: each text a person types starts as above and goes on
 * to the limit of the API (the @Size of its field), unbroken or in words. A text
 * alone in its list is unbroken, the harder case; what stands beside it, and the
 * second of a pair, is in words.
 */
const PERSON_TEXTS: Array<[text: string, limit: number, words?: 'words']> = [
  ['Alimentação', 60, 'words'],
  ['Salário', 60],
  ['Transporte', 60],
  ['Reforma e manutenção da casa de praia da família no litoral', 60, 'words'],
  ['Conta exemplo', 100],
  ['Cartão exemplo', 100],
  ['Cartão Internacional Platinum de Viagens e Compras da Família Exemplo', 100, 'words'],
  ['Banco exemplo', 100, 'words'],
  ['Reserva exemplo', 100],
  ['Pessoa Exemplo', 100],
  ['Bicicleta exemplo', 150],
  ['Loja exemplo', 150],
  ['Papelaria exemplo', 150],
  ['Mercado exemplo', 200],
  ['Aluguel exemplo', 200],
  ['Compra exemplo', 200],
  ['Crédito antigo exemplo', 200],
  ['Passagem de ônibus', 200],
  ['Conta de água exemplo', 200, 'words'],
  ['Venda exemplo', 200],
  ['extrato-exemplo.csv', 255],
]

const UNBROKEN = 'prolongamentoinventadosemnenhumespaco'
const IN_WORDS = ' com um complemento inventado bem comprido'

function long(text: string, limit: number, words: boolean): string {
  const filler = words ? IN_WORDS : UNBROKEN
  // The API trims what it saves, so a long text never ends in a space.
  return (text + filler.repeat(Math.ceil(limit / filler.length))).slice(0, Math.max(limit, text.length)).replace(/ $/, 'o')
}

const TYPED = new RegExp(PERSON_TEXTS.map(([text]) => text).sort((a, b) => b.length - a.length).join('|'), 'g')

/** Every typed text inside a string made long, also in what the app writes around it. */
const lengthen = (value: string) =>
  value.replace(TYPED, (found) => {
    const [text, limit, words] = PERSON_TEXTS.find(([text]) => text === found)!
    return long(text, limit, words !== undefined)
  })

/** An answer of the API with the typed texts made long. */
function withLongNames(value: unknown): unknown {
  if (typeof value === 'string') return lengthen(value)
  if (Array.isArray(value)) return value.map(withLongNames)
  if (value === null || typeof value !== 'object') return value
  const record = value as Record<string, unknown>
  return Object.fromEntries(Object.entries(record).map(([key, field]) => {
    // New usernames take no space and 32 letters.
    if (key === 'username') return [key, long(field as string, 32, false)]
    // The data has no notes, and an option, a wish and a price show theirs.
    if (key === 'notes' && field === null) return [key, long('Nota', 2000, !('kind' in record))]
    // The two fares of a file share a description: the first one is in words.
    if (record.sourceIndex === 1 && (key === 'description' || key === 'originalDescription')) {
      return [key, long(field as string, 200, true)]
    }
    return [key, withLongNames(field)]
  }))
}

/** How each long text starts, to tell whether one is on the screen. */
export const LONG_STARTS = [
  ...PERSON_TEXTS,
  ['exemplo', 32] as const,
  ['Nota', 2000] as const,
  ['Nota', 2000, 'words'] as const,
].map(([text, limit, words]) => long(text, limit, words !== undefined).slice(0, text.length + 8))

const longPages = new WeakSet<Page>()

/** A name a state looks for, as this page shows it. */
export const named = (page: Page, name: string) => (longPages.has(page) ? lengthen(name) : name)

export async function openPage(
  browser: Browser,
  options: { size: Size; scheme: Scheme; signedIn: boolean; replies?: Replies; build?: string; long?: boolean },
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
  if (options.build) await serveBuild(context, options.build)
  const sent = (body: unknown) => (options.long ? withLongNames(body) : body)
  await context.route(
    (url) => url.pathname.startsWith('/api/'),
    async (route) => {
      const { pathname, search } = new URL(route.request().url())
      const path = pathname.slice('/api'.length)
      const method = route.request().method()
      const reply = options.replies?.[`${method} ${path}${search}`] ?? options.replies?.[`${method} ${path}`]
      if (reply?.hold) return void held.add(route.request())
      if (reply) {
        return route.fulfill({ status: reply.status ?? 200, ...(reply.body === undefined ? {} : { json: sent(reply.body) }) })
      }
      // The two calls the app makes on its own that carry no data.
      if (['GET /auth/csrf', 'POST /notifications/sync'].includes(`${method} ${path}`)) {
        return route.fulfill({ status: 204 })
      }
      const body = method === 'GET' ? answer(path) : undefined
      if (body === undefined) unknown.add(`${method} ${path}`)
      if (!options.signedIn) return route.fulfill({ status: 401, json: { status: 401 } })
      if (body === undefined) return route.fulfill({ status: 404, json: { status: 404 } })
      return route.fulfill({ json: sent(body) })
    },
  )
  const page = await context.newPage()
  if (options.long) longPages.add(page)
  await page.clock.setFixedTime(new Date(`${TODAY}T12:00:00-03:00`))
  return page
}

/** Waits until the text that proves the screen drew is there and nothing is still loading. */
export async function drawn(page: Page, what: string, proof: string | RegExp) {
  await expect(page.getByText(proof).filter({ visible: true }).first(), `${what} drew nothing`).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await expect(page.locator('[aria-busy="true"]')).toHaveCount(0)
}

/** The screen once it stopped changing: two shots in a row that are the same. */
export async function still(page: Page, what: string, shoot: () => Promise<Buffer>) {
  let last = await shoot()
  for (let i = 0; i < 10; i++) {
    await page.waitForTimeout(150)
    const next = await shoot()
    if (next.equals(last)) return next
    last = next
  }
  throw new Error(`${what} never stopped changing`)
}

/** The requests a page has sent and not had an answer to; watch it before the first goto. */
export function inFlight(page: Page): Set<Request> {
  const waiting = new Set<Request>()
  page.on('request', (request) => waiting.add(request))
  page.on('requestfinished', (request) => waiting.delete(request))
  page.on('requestfailed', (request) => waiting.delete(request))
  return waiting
}

/**
 * Chromium paints a sticky element in a layer of its own or with the page, and
 * the two round its text to different pixels. Which one it did depended on the
 * run once a dialog stopped the page from scrolling: give it its own, always.
 */
function keepStickyLayers(page: Page) {
  return page.evaluate(() => {
    for (const element of document.querySelectorAll<HTMLElement>('*')) {
      if (getComputedStyle(element).position === 'sticky') element.style.willChange = 'transform'
    }
  })
}

/** The screen drawn, with every request answered, and then no longer changing. */
export async function settled(
  page: Page,
  what: string,
  proof: string | RegExp,
  waiting: Set<Request>,
  shoot: () => Promise<Buffer>,
) {
  await drawn(page, what, proof)
  // The proof can be on screen while other data of the same page is still on its way.
  const unanswered = () => [...waiting].filter((request) => !held.has(request)).length
  await expect.poll(unanswered, { message: `${what} is still waiting for an answer` }).toBe(0)
  await keepStickyLayers(page)
  const png = await still(page, what, shoot)
  // The proof has to hold on the picture that is kept, not only on the way to it.
  const proofs = await page.getByText(proof).filter({ visible: true }).count()
  expect(proofs, `${what} lost "${proof}" before it stopped changing`).toBeGreaterThan(0)
  return png
}

/**
 * Pixels that differ between two PNGs and the box around them. With different
 * sizes, the shared area is compared and the rows and columns that only one
 * picture has all count. Content that moved is not lined up again.
 */
export async function differingPixels(page: Page, a: Buffer, b: Buffer): Promise<{ count: number; where: string }> {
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
      const [width, height] = [Math.min(one.width, two.width), Math.min(one.height, two.height)]
      let count = one.width * one.height + two.width * two.height - 2 * width * height
      let [x0, y0, x1, y1, delta] = [Infinity, Infinity, 0, 0, 0]
      const box = (left: number, top: number, right: number, bottom: number) => {
        ;[x0, y0, x1, y1] = [Math.min(x0, left), Math.min(y0, top), Math.max(x1, right), Math.max(y1, bottom)]
      }
      for (const picture of [one, two]) {
        if (picture.width > width) box(width, 0, picture.width - 1, picture.height - 1)
        if (picture.height > height) box(0, height, picture.width - 1, picture.height - 1)
      }
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const [i, j] = [(y * one.width + x) * 4, (y * two.width + x) * 4]
          let change = 0
          for (let k = 0; k < 4; k++) change = Math.max(change, Math.abs(one.data[i + k] - two.data[j + k]))
          if (change === 0) continue
          count++
          box(x, y, x, y)
          delta = Math.max(delta, change)
        }
      }
      const resized = one.width !== two.width || one.height !== two.height
      const size = resized ? `size ${one.width}x${one.height} -> ${two.width}x${two.height}, ` : ''
      return { count, where: `${size}x ${x0}-${x1}, y ${y0}-${y1}, largest channel step ${delta}` }
    },
    [a.toString('base64'), b.toString('base64')],
  )
}

/** What the capture command says about one capture. */
export interface Findings {
  image: string
  /** Pixels that scroll sideways; `dialog` is null when none is open. */
  sideways: { page: number; dialog: number | null }
  cut: string[]
  outside: string[]
  spills: string[]
  /** Null when nothing has the focus. */
  focus: { element: string; ring: boolean } | null
  /** Only in the long-names tests, where `cut` leaves out what ends in "…". */
  long?: { ellipsis: string[]; onScreen: boolean }
  /** Only with SHOTS_BEFORE. */
  before?: { pixels: number; where: string } | { missing: string }
}

const list = (names: string[]) => (names.length ? names.join('; ') : 'none')

function lines(found: Findings): string[] {
  const { sideways, focus, before } = found
  return [
    `sideways scroll: page ${sideways.page}px, dialog ${sideways.dialog === null ? 'not open' : `${sideways.dialog}px`}`,
    `cut text: ${list(found.cut)}`,
    `outside the window: ${list(found.outside)}`,
    `spills: ${list(found.spills)}`,
    `focus: ${focus ? `${focus.element}, ${focus.ring ? 'visible ring' : 'NO visible ring'}` : 'nothing focused'}`,
    ...(before === undefined
      ? []
      : 'missing' in before
        ? [`before/after: not compared (${before.missing})`]
        : [`before/after: ${before.pixels} pixels differ${before.pixels ? ` (${before.where})` : ''}`]),
  ]
}

/** The short form of a capture for the console: only what deserves a look. */
function flags(found: Findings): string {
  const { sideways, focus, before } = found
  return [
    sideways.page || sideways.dialog ? 'sideways scroll' : '',
    found.cut.length ? `${found.cut.length} cut` : '',
    found.outside.length ? `${found.outside.length} outside` : '',
    found.spills.length ? `${found.spills.length} spills` : '',
    focus && !focus.ring ? 'focus without ring' : '',
    before && 'missing' in before ? 'no before' : '',
    before && 'pixels' in before && before.pixels ? `${before.pixels} pixels differ` : '',
  ].filter(Boolean).join(', ') || 'ok'
}

/**
 * The reporter of the capture command. It runs once for all workers and writes
 * one summary of the tests of this run.
 */
export default class ScreenReport implements Reporter {
  private results = new Map<string, { found?: Findings; failure?: string }>()

  printsToStdio() {
    return false
  }

  onTestEnd(test: TestCase, result: TestResult) {
    if (result.status === 'skipped') return
    const attached = result.attachments.find((attachment) => attachment.name === 'screen')?.body
    const found = attached ? (JSON.parse(attached.toString()) as Findings) : undefined
    const failure = result.status === 'passed'
      ? undefined
      : result.errors.map((error) => stripVTControlCharacters(error.message ?? '').split('\n')[0]).join('; ') || result.status
    this.results.set(test.title, { found, failure })
    console.log(`screens: ${test.title}: ${failure ? 'FAILED' : found ? flags(found) : 'ok'}`)
  }

  onEnd() {
    const sorted = [...this.results].sort(([a], [b]) => a.localeCompare(b))
    const longNames = sorted.filter(([title]) => title.endsWith(' long-names'))
    if (longNames.length) write('long-names.md', longReport(longNames))
    // Nothing ran (as with --list): the report of the last run stays.
    const all = sorted.filter(([title]) => !title.endsWith(' long-names'))
    if (all.length === 0) return
    const before = beforeBuild()
    const titles = (keep: (result: { found?: Findings; failure?: string }) => unknown) => {
      const names = all.filter(([, result]) => keep(result)).map(([title]) => title)
      return names.length ? `${names.length}: ${names.join('; ')}` : 'none'
    }
    const text = [
      '# Screen captures',
      '',
      `Compared with: ${before ? `${before.folder} (before-${before.hash})` : 'nothing (SHOTS_BEFORE not set)'}`,
      `Tests in this run: ${all.length}`,
      '',
      '## Summary',
      '',
      `- failed: ${titles((result) => result.failure)}`,
      `- sideways scroll: ${titles(({ found }) => found && (found.sideways.page || found.sideways.dialog))}`,
      `- cut text: ${titles(({ found }) => found?.cut.length)}`,
      `- outside the window: ${titles(({ found }) => found?.outside.length)}`,
      `- spills: ${titles(({ found }) => found?.spills.length)}`,
      `- focus without a visible ring: ${titles(({ found }) => found?.focus && !found.focus.ring)}`,
      ...(before
        ? [
            `- differs from before: ${titles(({ found }) => found?.before && 'pixels' in found.before && found.before.pixels)}`,
            `- not compared: ${titles(({ found }) => found?.before && 'missing' in found.before)}`,
          ]
        : []),
      '',
      '## Captures',
      ...all.flatMap(([title, { found, failure }]) => [
        '',
        `### ${title}`,
        '',
        ...(failure ? [`- FAILED: ${failure}`] : []),
        ...(found ? [`- image: ${found.image}`, ...lines(found).map((line) => `- ${line}`)] : []),
      ]),
      '',
    ].join('\n')
    write('report.md', text)
  }
}

function write(name: string, text: string) {
  const file = join(OUTPUT, 'report', name)
  mkdirSync(join(OUTPUT, 'report'), { recursive: true })
  writeFileSync(file, text)
  console.log(`screens: report in ${file}`)
}

/** What the long-names tests measured: totals, then each state with its elements. */
function longReport(all: Array<[string, { found?: Findings; failure?: string }]>): string {
  const states = all.map(([title, { found, failure }]) => ({
    state: title.split(' ').slice(0, 2).join(' '),
    found,
    failure,
    sideways: found && (found.sideways.page || found.sideways.dialog)
      ? [`page ${found.sideways.page}px, dialog ${found.sideways.dialog === null ? 'not open' : `${found.sideways.dialog}px`}`]
      : [],
    cut: found?.cut ?? [],
    outside: found?.outside ?? [],
    spills: found?.spills ?? [],
    ellipsis: found?.long?.ellipsis ?? [],
  }))
  type State = (typeof states)[number]
  const count = (keep: (state: State) => unknown) => `${states.filter(keep).length} of ${states.length} states`
  const names = (keep: (state: State) => unknown) => states.filter(keep).map((state) => state.state).join('; ') || 'none'
  const section = (title: string, key: 'sideways' | 'cut' | 'outside' | 'spills' | 'ellipsis') => [
    '',
    `## ${title}: ${count((state) => state[key].length)}`,
    ...states.filter((state) => state[key].length).flatMap((state) => [
      '',
      `### ${state.state} (${state[key].length})`,
      ...state[key].map((element) => `- ${element}`),
    ]),
  ]
  return [
    '# Long names, 1000x700 light',
    '',
    `- fail (sideways, hard cut, outside or spills): ${count((state) => state.sideways.length || state.cut.length || state.outside.length || state.spills.length)}`,
    `- sideways scroll: ${count((state) => state.sideways.length)}`,
    `- text cut without "…": ${count((state) => state.cut.length)}`,
    `- outside the window: ${count((state) => state.outside.length)}`,
    `- spills: ${count((state) => state.spills.length)}`,
    `- cut with "…" (fails only on an element that is not listed): ${count((state) => state.ellipsis.length)}`,
    `- did not reach the state: ${names((state) => state.failure && !state.found)}`,
    `- no long text on the screen: ${names((state) => state.found && !state.found.long?.onScreen)}`,
    ...states.filter((state) => state.failure).map((state) => `- ${state.state} FAILED: ${state.failure}`),
    ...section('Sideways scroll', 'sideways'),
    ...section('Text cut without "…"', 'cut'),
    ...section('Outside the window', 'outside'),
    ...section('Spills', 'spills'),
    ...section('Cut with "…"', 'ellipsis'),
    '',
  ].join('\n')
}
