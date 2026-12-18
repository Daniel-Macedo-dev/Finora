import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../../lib/money'
import { todayIso } from '../../../lib/month'
import type { OutboxEntry } from '../../../offline/outbox/types'
import type {
  PageResponse, PriceChartResponse, PriceHistorySummary, PriceSnapshot, PurchaseOption,
} from '../types'
import CaptureOptionPriceDialog from './CaptureOptionPriceDialog'
import LocalPriceHistory from './LocalPriceHistory'
import PriceHistoryChart from './PriceHistoryChart'
import PriceHistorySection, { PriceSummary, SnapshotDialog } from './PriceHistorySection'

/**
 * The price history inherits the item's currency. Every amount it prints is
 * proven here in dollars and in yen, through the real components, so that going
 * back to reais or dropping the currency on the way down fails a test: no 'R$'
 * for a dollar or yen item, and no invented ',00' for yen.
 */

const captured = vi.hoisted(() => ({
  yAxis: [] as Array<Record<string, unknown>>,
  tooltip: [] as Array<Record<string, unknown>>,
}))

vi.mock('recharts', () => ({
  CartesianGrid: () => null,
  Line: () => null,
  LineChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ReferenceLine: () => null,
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Tooltip: (props: Record<string, unknown>) => { captured.tooltip.push(props); return null },
  XAxis: () => null,
  YAxis: (props: Record<string, unknown>) => { captured.yAxis.push(props); return null },
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  captured.yAxis.length = 0
  captured.tooltip.length = 0
})

/** Intl separates symbol and number with a no-break space. */
const plain = (text: string | null | undefined) => (text ?? '').replace(/\s/g, ' ')

/** A date relative to today, never to a fixed calendar day. */
function daysAgo(days: number) {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return todayIso(date)
}

/** Everything a currency needs to be proven end to end. */
interface Case {
  currency: CurrencyCode
  /** Stored amounts (the API sends plain numbers in the item's currency). */
  cashTotal: number
  installmentAmount: number
  installmentTotal: number
  latest: number
  minimum: number
  average: number
  distance: number
  /** The same amounts as the user must read them. */
  shown: {
    cashTotal: string
    installment: string
    installmentTotal: string
    latest: string
    minimum: string
    average: string
    distance: string
    tick: string
  }
  zeroDecimal: boolean
}

const CASES: Case[] = [
  {
    currency: 'USD',
    cashTotal: 1250, installmentAmount: 125, installmentTotal: 1300,
    latest: 1190, minimum: 1100, average: 1245.5, distance: 90,
    shown: {
      cashTotal: 'US$ 1.250,00', installment: '10× US$ 125,00', installmentTotal: 'US$ 1.300,00',
      latest: 'US$ 1.190,00', minimum: 'US$ 1.100,00', average: 'US$ 1.245,50',
      distance: 'faltam US$ 90,00', tick: 'US$ 1.190,00',
    },
    zeroDecimal: false,
  },
  {
    currency: 'JPY',
    cashTotal: 125000, installmentAmount: 12500, installmentTotal: 130000,
    latest: 119000, minimum: 110000, average: 124550, distance: 9000,
    shown: {
      cashTotal: 'JP¥ 125.000', installment: '10× JP¥ 12.500', installmentTotal: 'JP¥ 130.000',
      latest: 'JP¥ 119.000', minimum: 'JP¥ 110.000', average: 'JP¥ 124.550',
      distance: 'faltam JP¥ 9.000', tick: 'JP¥ 119.000',
    },
    zeroDecimal: true,
  },
]

function summaryFor(c: Case): PriceHistorySummary {
  return {
    observationCount: 3, seriesCount: 1, firstObservedOn: daysAgo(30), lastObservedOn: daysAgo(2),
    bestCurrentOptionCost: c.cashTotal, latestObservedBestCost: c.latest, previousComparableCost: c.latest + 10,
    absoluteChange: -10, percentageChange: -6.25, historicalMinimum: c.minimum,
    historicalMaximum: c.installmentTotal, historicalAverage: c.average, targetPrice: c.latest - c.distance,
    distanceToTarget: c.distance, distanceToTargetPercentage: 3.45, targetReached: false,
    latestMerchant: 'Loja A', latestPaymentKind: 'CASH', latestSeriesKey: 'MANUAL:loja a:CASH',
    daysSinceLatestObservation: 2,
  }
}

function snapshot(overrides: Partial<PriceSnapshot>): PriceSnapshot {
  return {
    id: 1, purchaseOptionId: null, linkedOptionAvailable: false, seriesKey: 'MANUAL:loja a:CASH',
    merchant: 'Loja A', paymentKind: 'CASH', basePrice: 0, shipping: 0, fees: 0, nominalCost: 0,
    installmentCount: null, installmentAmount: null, observedOn: daysAgo(2), offerUrl: null,
    notes: null, version: 1, ...overrides,
  }
}

function snapshotsFor(c: Case): PriceSnapshot[] {
  return [
    snapshot({ id: 1, merchant: 'Loja A', paymentKind: 'CASH', nominalCost: c.cashTotal }),
    snapshot({
      id: 2, merchant: 'Loja B', paymentKind: 'INSTALLMENT', seriesKey: 'MANUAL:loja b:INSTALLMENT',
      installmentCount: 10, installmentAmount: c.installmentAmount, nominalCost: c.installmentTotal,
    }),
  ]
}

function chartFor(c: Case): PriceChartResponse {
  return {
    from: daysAgo(30), to: daysAgo(1),
    points: [
      { observedOn: daysAgo(10), nominalCost: c.minimum, observationCount: 1, snapshotId: 1 },
      { observedOn: daysAgo(2), nominalCost: c.latest, observationCount: 1, snapshotId: 2 },
    ],
  }
}

function option(overrides: Partial<PurchaseOption>): PurchaseOption {
  return {
    id: 11, merchant: 'Loja A', kind: 'CASH', basePrice: 0, shipping: 0, fees: 0, nominalCost: 0,
    installmentCount: null, installmentAmount: null, creditCardId: null, creditCardName: null,
    notes: null, version: 1, ...overrides,
  }
}

function withClient(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>
}

/** Stubs the three read endpoints the section talks to. */
function stubHistoryApi(c: Case, rows: PriceSnapshot[] = snapshotsFor(c)) {
  const page: PageResponse<PriceSnapshot> = {
    content: rows, page: 0, size: 20, totalElements: rows.length, totalPages: 1,
  }
  const json = (body: unknown) => new Response(JSON.stringify(body), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/price-history-summary')) return json(summaryFor(c))
    if (url.includes('/price-history-series')) return json(chartFor(c))
    if (url.includes('/price-snapshots')) return json(page)
    return new Response(JSON.stringify({ title: 'Não encontrado' }), { status: 404 })
  }))
}

function expectNoForeignMoney(c: Case) {
  expect(document.body.textContent).not.toContain('R$')
  if (c.zeroDecimal) expect(document.body.textContent).not.toContain(',00')
}

function optionLabels(select: HTMLElement) {
  return within(select).getAllByRole('option').map((o) => plain(o.textContent))
}

describe.each(CASES)('PriceHistorySection ($currency item)', (c) => {
  async function renderSection() {
    stubHistoryApi(c)
    render(withClient(<PriceHistorySection itemId={7} options={[]} currency={c.currency} />))
    await screen.findByRole('row', { name: /Loja A/ })
  }

  it('shows the cash row and the installment row in the item currency', async () => {
    await renderSection()
    const cash = within(screen.getByRole('row', { name: /Loja A/ })).getAllByRole('cell')
    expect(plain(cash[2].textContent)).toBe('À vista')
    expect(plain(cash[3].textContent)).toBe(c.shown.cashTotal)

    const installment = within(screen.getByRole('row', { name: /Loja B/ })).getAllByRole('cell')
    expect(plain(installment[2].textContent)).toBe(c.shown.installment)
    expect(plain(installment[3].textContent)).toBe(c.shown.installmentTotal)
    expectNoForeignMoney(c)
  })

  it('hands the currency to the summary cards', async () => {
    await renderSection()
    expect(plain(screen.getByText('Último preço observado').nextElementSibling?.textContent)).toBe(c.shown.latest)
    expect(plain(screen.getByText('Menor preço registrado').nextElementSibling?.textContent)).toBe(c.shown.minimum)
    expect(plain(screen.getByText('Média histórica').nextElementSibling?.textContent)).toBe(c.shown.average)
    expect(plain(screen.getByText(/Preço alvo ainda não atingido/).textContent)).toContain(c.shown.distance)
    expectNoForeignMoney(c)
  })

  it('hands the currency to the lazy chart formatters and axis', async () => {
    await renderSection()
    await screen.findByRole('img', { name: 'Linha da evolução dos preços observados' })
    const axis = captured.yAxis.at(-1) as { tickFormatter: (v: unknown) => string; allowDecimals: boolean }
    const tooltip = captured.tooltip.at(-1) as { formatter: (v: unknown) => string }
    expect(plain(axis.tickFormatter(c.latest))).toBe(c.shown.tick)
    expect(plain(tooltip.formatter(c.latest))).toBe(c.shown.tick)
    expect(axis.allowDecimals).toBe(!c.zeroDecimal)
  })
})

describe('PriceHistorySection rows without an installment amount', () => {
  it('prints the placeholder instead of an invented zero', async () => {
    const [jpy] = CASES.filter((c) => c.currency === 'JPY')
    stubHistoryApi(jpy, [snapshot({
      id: 3, merchant: 'Loja C', paymentKind: 'INSTALLMENT', installmentCount: 3,
      installmentAmount: null, nominalCost: jpy.cashTotal,
    })])
    render(withClient(<PriceHistorySection itemId={7} options={[]} currency="JPY" />))
    const cells = within(await screen.findByRole('row', { name: /Loja C/ })).getAllByRole('cell')
    expect(plain(cells[2].textContent)).toBe('3× —')
    expect(document.body.textContent).not.toContain('JP¥ 0')
  })
})

describe.each(CASES)('PriceSummary ($currency)', (c) => {
  it('shows every amount in the currency it was given', () => {
    render(<PriceSummary data={summaryFor(c)} currency={c.currency} />)
    expect(screen.getByText(c.shown.latest)).toBeInTheDocument()
    expect(screen.getByText(c.shown.minimum)).toBeInTheDocument()
    expect(screen.getByText(c.shown.average)).toBeInTheDocument()
    expect(plain(screen.getByText(/Preço alvo ainda não atingido/).textContent)).toContain(c.shown.distance)
    expectNoForeignMoney(c)
  })
})

describe('PriceSummary placeholders', () => {
  it('keeps the empty placeholder when there is no observed price', () => {
    render(<PriceSummary data={{ ...summaryFor(CASES[1]), latestObservedBestCost: null,
      historicalMinimum: null, historicalAverage: null }} currency="JPY" />)
    expect(screen.getAllByText('—')).toHaveLength(3)
  })
})

describe.each(CASES)('PriceHistoryChart ($currency)', (c) => {
  it('formats ticks and tooltip in the currency and only allows decimals when it has them', () => {
    render(<PriceHistoryChart data={chartFor(c)} currency={c.currency} />)
    const axis = captured.yAxis.at(-1) as { tickFormatter: (v: unknown) => string; allowDecimals: boolean }
    const tooltip = captured.tooltip.at(-1) as { formatter: (v: unknown) => string }
    expect(plain(axis.tickFormatter(c.latest))).toBe(c.shown.tick)
    expect(plain(tooltip.formatter(c.minimum))).toBe(c.shown.minimum)
    expect(axis.allowDecimals).toBe(!c.zeroDecimal)
  })
})

const OPTIONS_BY_CURRENCY: Record<string, PurchaseOption[]> = {
  USD: [
    option({ id: 11, merchant: 'Loja A', nominalCost: 1250 }),
    option({ id: 12, merchant: 'Loja B', kind: 'INSTALLMENT', installmentCount: 10, installmentAmount: 125, nominalCost: 1300 }),
  ],
  JPY: [
    option({ id: 11, merchant: 'Loja A', nominalCost: 125000 }),
    option({ id: 12, merchant: 'Loja B', kind: 'INSTALLMENT', installmentCount: 10, installmentAmount: 12500, nominalCost: 130000 }),
  ],
}

function expectedLabels(c: Case) {
  return ['Sem associação', `Loja A · ${c.shown.cashTotal}`, `Loja B · ${c.shown.installmentTotal}`]
}

describe.each(CASES)('SnapshotDialog ($currency)', (c) => {
  it('labels the associate-with-option choices in the item currency', () => {
    render(withClient(<SnapshotDialog itemId={7} options={OPTIONS_BY_CURRENCY[c.currency]}
      currency={c.currency} open initial={null} onClose={() => undefined} />))
    const select = screen.getByLabelText('Associar a uma opção atual')
    expect(optionLabels(select)).toEqual(expectedLabels(c))
    expectNoForeignMoney(c)
  })
})

describe.each(CASES)('LocalPriceHistory ($currency)', (c) => {
  const itemRef = 'item-1'
  const base = c.currency === 'JPY' ? { basePrice: 100000, shipping: 20000, fees: 5000 }
    : { basePrice: 1000, shipping: 200, fees: 50 }
  const entry: OutboxEntry = {
    clientMutationId: 'mutation-snapshot-1',
    resourceType: 'PRICE_SNAPSHOT',
    operation: 'CREATE',
    target: { clientResourceId: 'snapshot-1' },
    clientResourceId: 'snapshot-1',
    baseVersion: null,
    payload: { merchant: 'Loja A', observedOn: daysAgo(1), paymentKind: 'CASH', ...base },
    dependencies: [itemRef],
    status: 'PENDING',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: 'Loja A',
  }

  function renderLocal() {
    render(withClient(<LocalPriceHistory itemId={-1} options={OPTIONS_BY_CURRENCY[c.currency]}
      offline={{ itemClientResourceId: itemRef }} entries={[entry]} itemClientResourceId={itemRef}
      currency={c.currency} />))
  }

  it('shows the queued observation in the item currency', () => {
    renderLocal()
    const cells = within(screen.getByRole('row', { name: /Loja A/ })).getAllByRole('cell')
    expect(plain(cells[3].textContent)).toBe(c.shown.cashTotal)
    expectNoForeignMoney(c)
  })

  it('opens the real dialog with the option choices in the same currency', () => {
    renderLocal()
    fireEvent.click(screen.getByRole('button', { name: 'Registrar preço' }))
    const select = screen.getByLabelText('Associar a uma opção atual')
    expect(optionLabels(select)).toEqual(expectedLabels(c))
    expectNoForeignMoney(c)
  })
})

describe.each(CASES)('CaptureOptionPriceDialog ($currency)', (c) => {
  it('shows price, shipping, fees and total in the item currency', () => {
    const jpy = c.zeroDecimal
    const captureOption = option({
      id: 11, merchant: 'Loja A',
      basePrice: jpy ? 140000 : 1000, shipping: jpy ? 500 : 200, fees: jpy ? 300 : 50,
      nominalCost: jpy ? 140800 : 1250,
    })
    render(withClient(<CaptureOptionPriceDialog itemId={7} option={captureOption}
      currency={c.currency} onClose={() => undefined} />))
    const values = plain(screen.getByLabelText('Valores atuais da opção').textContent)
    expect(values).toContain(jpy
      ? 'Preço JP¥ 140.000 · frete JP¥ 500 · taxas JP¥ 300'
      : 'Preço US$ 1.000,00 · frete US$ 200,00 · taxas US$ 50,00')
    expect(values).toContain(jpy ? 'Total JP¥ 140.800' : 'Total US$ 1.250,00')
    expectNoForeignMoney(c)
  })
})
