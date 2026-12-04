import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OutboxEntry } from '../../../offline/outbox/types'
import type { PriceChartResponse, PriceHistorySummary } from '../types'
import LocalPriceHistory from './LocalPriceHistory'
import PriceHistoryChart from './PriceHistoryChart'
import { PriceSummary } from './PriceHistorySection'

/**
 * The price history inherits the item's currency. These tests hold every
 * amount it prints to that currency: no reais for a dollar item, and no
 * invented cents for a yen one.
 */

const captured = vi.hoisted(() => ({
  yAxis: [] as Array<Record<string, unknown>>,
  tooltip: [] as Array<Record<string, unknown>>,
  snapshotDialog: [] as Array<Record<string, unknown>>,
}))

vi.mock('recharts', () => ({
  CartesianGrid: () => null,
  Line: () => null,
  LineChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Tooltip: (props: Record<string, unknown>) => { captured.tooltip.push(props); return null },
  XAxis: () => null,
  YAxis: (props: Record<string, unknown>) => { captured.yAxis.push(props); return null },
}))

// The dialog is not what is under test here: it only records the currency
// LocalPriceHistory hands it.
vi.mock('./PriceHistorySection', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./PriceHistorySection')>()),
  SnapshotDialog: (props: Record<string, unknown>) => { captured.snapshotDialog.push(props); return null },
}))

afterEach(() => {
  cleanup()
  captured.yAxis.length = 0
  captured.tooltip.length = 0
  captured.snapshotDialog.length = 0
})

const summary: PriceHistorySummary = {
  observationCount: 3, seriesCount: 1, firstObservedOn: '2026-06-01', lastObservedOn: '2026-07-01',
  bestCurrentOptionCost: 1700, latestObservedBestCost: 1500, previousComparableCost: 1600,
  absoluteChange: -100, percentageChange: -6.25, historicalMinimum: 1450,
  historicalMaximum: 1800, historicalAverage: 1583.33, targetPrice: 1450,
  distanceToTarget: 50, distanceToTargetPercentage: 3.45, targetReached: false,
  latestMerchant: 'Loja', latestPaymentKind: 'CASH', latestSeriesKey: 'MANUAL:loja:CASH',
  daysSinceLatestObservation: 2,
}

describe('PriceSummary currency', () => {
  it('shows every amount in dollars and never in reais', () => {
    render(<PriceSummary data={summary} currency="USD" />)
    expect(screen.getByText('US$ 1.500,00')).toBeInTheDocument()
    expect(screen.getByText('US$ 1.450,00')).toBeInTheDocument()
    expect(screen.getByText('US$ 1.583,33')).toBeInTheDocument()
    expect(screen.getByText(/faltam US\$\s?50,00/)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$')
  })

  it('shows yen without invented cents', () => {
    render(<PriceSummary data={{ ...summary, latestObservedBestCost: 150000, historicalMinimum: 145000,
      historicalAverage: 158333, distanceToTarget: 5000 }} currency="JPY" />)
    expect(screen.getByText('JP¥ 150.000')).toBeInTheDocument()
    expect(screen.getByText('JP¥ 145.000')).toBeInTheDocument()
    expect(screen.getByText('JP¥ 158.333')).toBeInTheDocument()
    expect(screen.getByText(/faltam JP¥\s?5\.000$/)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$')
    expect(document.body.textContent).not.toContain(',00')
  })

  it('keeps the empty placeholder when there is no observed price', () => {
    render(<PriceSummary data={{ ...summary, latestObservedBestCost: null, historicalMinimum: null,
      historicalAverage: null }} currency="JPY" />)
    expect(screen.getAllByText('—')).toHaveLength(3)
  })
})

describe('PriceHistoryChart currency', () => {
  const chart: PriceChartResponse = {
    points: [
      { observedOn: '2026-06-01', nominalCost: 1500 },
      { observedOn: '2026-06-02', nominalCost: 1450 },
    ],
  } as PriceChartResponse

  function formatters() {
    const tick = captured.yAxis.at(-1)?.tickFormatter as (value: unknown) => string
    const tip = captured.tooltip.at(-1)?.formatter as (value: unknown) => string
    // Intl separates symbol and number with a no-break space.
    const plain = (fn: (value: unknown) => string) => (value: unknown) => fn(value).replace(/\s/g, ' ')
    return { tick: plain(tick), tip: plain(tip) }
  }

  it('formats the axis ticks and the tooltip in dollars', () => {
    render(<PriceHistoryChart data={chart} currency="USD" />)
    const { tick, tip } = formatters()
    expect(tick(1500)).toBe('US$ 1.500,00')
    expect(tip(1450)).toBe('US$ 1.450,00')
  })

  it('formats the axis ticks and the tooltip in yen without cents', () => {
    render(<PriceHistoryChart data={chart} currency="JPY" />)
    const { tick, tip } = formatters()
    expect(tick(150000)).toBe('JP¥ 150.000')
    expect(tip(145000)).toBe('JP¥ 145.000')
    expect(tick(150000)).not.toContain(',00')
  })
})

describe('LocalPriceHistory currency', () => {
  const itemRef = 'item-1'
  const entry: OutboxEntry = {
    clientMutationId: 'mutation-snapshot-1',
    resourceType: 'PRICE_SNAPSHOT',
    operation: 'CREATE',
    target: { clientResourceId: 'snapshot-1' },
    clientResourceId: 'snapshot-1',
    baseVersion: null,
    payload: { merchant: 'Loja A', observedOn: '2026-07-01', paymentKind: 'CASH',
      basePrice: 1000, shipping: 200, fees: 50 },
    dependencies: [itemRef],
    status: 'PENDING',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: 'Loja A',
  }

  function renderLocal(currency: 'USD' | 'JPY') {
    return render(<LocalPriceHistory itemId={-1} options={[]} offline={{ itemClientResourceId: itemRef }}
      entries={[entry]} itemClientResourceId={itemRef} currency={currency} />)
  }

  it('shows the queued observation in dollars and hands the dialog the currency', () => {
    renderLocal('USD')
    expect(screen.getByText('US$ 1.250,00')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$')
    expect(captured.snapshotDialog.at(-1)?.currency).toBe('USD')
  })

  it('shows the queued observation in yen without cents and hands the dialog the currency', () => {
    renderLocal('JPY')
    expect(screen.getByText('JP¥ 1.250')).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$')
    expect(document.body.textContent).not.toContain(',00')
    expect(captured.snapshotDialog.at(-1)?.currency).toBe('JPY')
  })
})
