/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../lib/month'
import type { OutboxEntry } from '../../offline/outbox/types'
import AnalysisPanel from './AnalysisPanel'
import LocalPriceHistory from './price-history/LocalPriceHistory'
import PriceHistorySection from './price-history/PriceHistorySection'
import type {
  AvailablePurchaseAnalysis,
  OptionAnalysis,
  PageResponse,
  PriceChartResponse,
  PriceHistorySummary,
  PriceSnapshot,
} from './types'

/**
 * Below the wide-container breakpoint the analysis and the price history turn
 * their tables into ledger entries with `display:block/grid`. That must not cost
 * a screen reader the table: the column headers stay in the accessibility tree
 * (clipped, never `display:none`) and every part keeps an explicit table role,
 * because a `display` override alone drops the implicit one in some engines.
 */

vi.mock('recharts', () => ({
  CartesianGrid: () => null,
  Line: () => null,
  LineChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ReferenceLine: () => null,
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

// Vitest hands back an empty string for `.css?raw`, so the sheets are read from disk.
const wishlistDir = dirname(fileURLToPath(import.meta.url))
const css: Record<string, string> = Object.fromEntries(
  readdirSync(wishlistDir, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.css'))
    .map((path): [string, string] => [
      `./${path.replace(/\\/g, '/')}`,
      readFileSync(join(wishlistDir, path), 'utf8'),
    ]),
)

/** Every rule whose selector list mentions one of the given elements. */
function rulesFor(source: string, element: RegExp): Array<{ selector: string; body: string }> {
  const rules: Array<{ selector: string; body: string }> = []
  const pattern = /([^{}]+)\{([^{}]*)\}/g
  for (const match of source.matchAll(pattern)) {
    const selector = match[1].replace(/\/\*[\s\S]*?\*\//g, '').trim()
    if (element.test(selector)) rules.push({ selector, body: match[2] })
  }
  return rules
}

describe('wishlist stylesheets keep column headers in the accessibility tree', () => {
  it('reads the stylesheets with their content', () => {
    expect(css['./AnalysisPanel.css']).toContain('.analysis-table')
    expect(css['./price-history/priceHistory.css']).toContain('.price-table')
  })

  it('never uses display:none on thead, th, caption or label', () => {
    const offenders: string[] = []
    for (const [file, source] of Object.entries(css)) {
      for (const rule of rulesFor(source, /(^|[\s>+~,.#\]):])(thead|th|caption|label)\b/)) {
        if (/display\s*:\s*none/.test(rule.body)) offenders.push(`${file}: ${rule.selector}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it.each([
    ['./AnalysisPanel.css', /\.analysis-table thead\b/],
    ['./price-history/priceHistory.css', /\.price-table thead\b/],
  ])('%s hides the narrow thead with the clip pattern', (file, selector) => {
    const rules = rulesFor(css[file], selector).filter((rule) => !/display\s*:\s*(block|table-header-group)/.test(rule.body))
    const clip = rules.find((rule) => /clip\s*:\s*rect\(0 0 0 0\)/.test(rule.body))
    expect(clip).toBeDefined()
    expect(clip?.body).toMatch(/position\s*:\s*absolute/)
    expect(clip?.body).toMatch(/width\s*:\s*1px/)
    expect(clip?.body).toMatch(/height\s*:\s*1px/)
    expect(clip?.body).toMatch(/overflow\s*:\s*hidden/)
  })

  it.each([
    ['./AnalysisPanel.css', /\.analysis-table thead\b/],
    ['./price-history/priceHistory.css', /\.price-table thead\b/],
  ])('%s restores the thead in the wide container', (file, selector) => {
    const restore = rulesFor(css[file], selector).find((rule) => /position\s*:\s*static/.test(rule.body))
    expect(restore).toBeDefined()
    expect(restore?.body).toMatch(/width\s*:\s*auto/)
    expect(restore?.body).toMatch(/height\s*:\s*auto/)
    expect(restore?.body).toMatch(/clip\s*:\s*auto/)
    expect(restore?.body).toMatch(/overflow\s*:\s*visible/)
  })
})

describe('wishlist stylesheets keep long figures and anchors inside the layout', () => {
  it('lets the base-currency note wrap and keeps only the amount on one line', () => {
    const note = rulesFor(css['./AnalysisPanel.css'], /\.analysis-base-figure\b/)
    expect(note.length).toBeGreaterThan(0)
    note.forEach((rule) => expect(rule.body).not.toMatch(/white-space\s*:\s*nowrap/))
    expect(note.some((rule) => /white-space\s*:\s*normal/.test(rule.body))).toBe(true)
    const amount = rulesFor(css['./AnalysisPanel.css'], /\.analysis-base-amount\b/)
    expect(amount.some((rule) => /white-space\s*:\s*nowrap/.test(rule.body))).toBe(true)
  })

  it('clears the sticky top bar and the sticky section links when a section is scrolled to below 900px', () => {
    const source = css['./wishlist.css']
    expect(source).toMatch(
      /@media \(max-width:\s*899\.98px\)\s*\{[^@]*scroll-margin-top:\s*calc\(var\(--topbar-height\)\s*\+\s*var\(--target-min\)\s*\+\s*var\(--space-xl\)\)/,
    )
  })
})

const OPTION: OptionAnalysis = {
  optionId: 1,
  merchant: 'Loja Miami',
  kind: 'CASH',
  currency: 'USD',
  nominalCost: 1000,
  presentValue: 1000,
  upfrontCost: 1000,
  monthlyBurden: null,
  installmentCount: null,
  nominalCostBase: 5432.1,
  upfrontCostBase: 5432.1,
  cashAfterPurchase: 14567.9,
  card: null,
  safe: true,
  issues: [],
}

const ANALYSIS: AvailablePurchaseAnalysis = {
  availability: 'AVAILABLE',
  itemId: 7,
  itemName: 'Câmera',
  baseCurrency: 'BRL',
  itemCurrency: 'USD',
  assumptions: {
    availableCash: 20000,
    minimumCashBuffer: 1000,
    monthlyOpportunityRate: 0,
    maxInstallmentCommitmentRatio: 0.3,
    avgMonthlyIncome: 8000,
    avgMonthlyExpense: 5000,
    avgMonthlySurplus: 3000,
    monthlyCommitments: 500,
    cardOutstandingTotal: 0,
    nextMonthCardInstallments: 0,
    historyMonthsUsed: 3,
  },
  options: [OPTION],
  recommendation: {
    type: 'BUY_CASH',
    recommendedOptionId: 1,
    reasonCodes: ['LOWEST_PRESENT_VALUE'],
    explanation: 'Comprar à vista em Loja Miami é a opção mais barata.',
    warnings: [],
    requiredAdditionalCash: null,
    estimatedMonthsToAfford: null,
  },
  appliedRates: [],
}

/** The explicit roles that survive a `display:block/grid` override. */
function expectTableRoles(table: HTMLElement) {
  expect(table).toHaveAttribute('role', 'table')
  const groups = table.querySelectorAll('thead, tbody')
  expect(groups.length).toBeGreaterThan(0)
  groups.forEach((group) => expect(group).toHaveAttribute('role', 'rowgroup'))
  table.querySelectorAll('tr').forEach((row) => expect(row).toHaveAttribute('role', 'row'))
  table.querySelectorAll('th').forEach((cell) => expect(cell).toHaveAttribute('role', 'columnheader'))
  table.querySelectorAll('td').forEach((cell) => expect(cell).toHaveAttribute('role', 'cell'))
}

describe('AnalysisPanel table semantics', () => {
  it('exposes the column headers and keeps explicit table roles', () => {
    render(
      <MemoryRouter>
        <AnalysisPanel analysis={ANALYSIS} />
      </MemoryRouter>,
    )
    const table = screen.getByRole('table')
    const headers = within(table).getAllByRole('columnheader')
    expect(headers.map((header) => header.textContent)).toEqual([
      'Opção',
      'Custo nominal',
      'Valor presente',
      'Peso mensal',
      'Caixa após compra',
    ])
    expectTableRoles(table)
  })
})

function daysAgo(days: number) {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return todayIso(date)
}

describe('price history table semantics', () => {
  it('exposes the column headers and keeps explicit table roles', async () => {
    const summary: PriceHistorySummary = {
      observationCount: 1, seriesCount: 1, firstObservedOn: daysAgo(2), lastObservedOn: daysAgo(2),
      bestCurrentOptionCost: 1000, latestObservedBestCost: 1000, previousComparableCost: null,
      absoluteChange: null, percentageChange: null, historicalMinimum: 1000, historicalMaximum: 1000,
      historicalAverage: 1000, targetPrice: null, distanceToTarget: null, distanceToTargetPercentage: null,
      targetReached: null, latestMerchant: 'Loja A', latestPaymentKind: 'CASH',
      latestSeriesKey: 'MANUAL:loja a:CASH', daysSinceLatestObservation: 2,
    }
    const row: PriceSnapshot = {
      id: 1, purchaseOptionId: null, linkedOptionAvailable: false, seriesKey: 'MANUAL:loja a:CASH',
      merchant: 'Loja A', paymentKind: 'CASH', basePrice: 0, shipping: 0, fees: 0, nominalCost: 1000,
      installmentCount: null, installmentAmount: null, observedOn: daysAgo(2), offerUrl: null,
      notes: null, version: 1,
    }
    const page: PageResponse<PriceSnapshot> = {
      content: [row], page: 0, size: 20, totalElements: 1, totalPages: 1,
    }
    const chart: PriceChartResponse = { from: daysAgo(30), to: daysAgo(1), points: [] }
    const json = (body: unknown) => new Response(JSON.stringify(body), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    })
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/price-history-summary')) return json(summary)
      if (url.includes('/price-history-series')) return json(chart)
      if (url.includes('/price-snapshots')) return json(page)
      return new Response(JSON.stringify({ title: 'Não encontrado' }), { status: 404 })
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <PriceHistorySection itemId={7} options={[]} currency="BRL" />
      </QueryClientProvider>,
    )
    await screen.findByRole('row', { name: /Loja A/ })
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      // No observation here has an offer link, so the "Oferta" column is not drawn.
      'Data', 'Loja', 'Pagamento', 'Total', 'Ações',
    ])
    expectTableRoles(table)
  })

  it('keeps the same semantics in the offline history', () => {
    const entry: OutboxEntry = {
      clientMutationId: 'mutation-snapshot-1',
      resourceType: 'PRICE_SNAPSHOT',
      operation: 'CREATE',
      target: { clientResourceId: 'snapshot-1' },
      clientResourceId: 'snapshot-1',
      baseVersion: null,
      payload: { merchant: 'Loja A', observedOn: daysAgo(1), paymentKind: 'CASH', basePrice: 1000, shipping: 0, fees: 0 },
      dependencies: ['item-1'],
      status: 'PENDING',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      attemptCount: 0,
      nextAttemptAt: null,
      lastError: null,
      conflict: null,
      label: 'Loja A',
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <LocalPriceHistory itemId={-1} options={[]} offline={{ itemClientResourceId: 'item-1' }}
          entries={[entry]} itemClientResourceId="item-1" currency="BRL" />
      </QueryClientProvider>,
    )
    const table = screen.getByRole('table')
    expect(within(table).getAllByRole('columnheader').length).toBeGreaterThan(0)
    expectTableRoles(table)
  })
})
