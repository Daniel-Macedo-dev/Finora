import { cloneElement, type ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import BalanceChart from './BalanceChart'
import type { ForecastCurrencySummary, ForecastEvent } from './types'

// jsdom has no layout, so the container never measures a size: give the chart one.
const size = vi.hoisted(() => ({ width: 390, scales: true }))

vi.mock('recharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('recharts')>()
  return {
    ...actual,
    // A chart without layout yet has no scales: the labels must still be drawn.
    useXAxisScale: (...args: Parameters<typeof actual.useXAxisScale>) => {
      const scale = actual.useXAxisScale(...args)
      return size.scales ? scale : undefined
    },
    useYAxisScale: (...args: Parameters<typeof actual.useYAxisScale>) => {
      const scale = actual.useYAxisScale(...args)
      return size.scales ? scale : undefined
    },
    ResponsiveContainer: ({ children }: { children: ReactElement }) =>
      cloneElement(children as ReactElement<{ width: number; height: number }>, {
        width: size.width,
        height: 256,
      }),
  }
})

const FROM = '2026-07-14'
const TO = '2026-10-12'

function event(date: string, balanceAfter: number): ForecastEvent {
  return {
    date,
    description: 'Evento',
    amount: -1,
    currency: 'BRL',
    source: 'RECURRING_ACCOUNT_OCCURRENCE',
    accountId: 10,
    accountName: 'Conta Principal',
    unassigned: false,
    commitmentId: 5,
    transactionId: null,
    invoiceId: null,
    creditCardId: null,
    balanceAfter,
  }
}

function summary(over: Partial<ForecastCurrencySummary>): ForecastCurrencySummary {
  return {
    currency: 'BRL',
    openingBalance: 1000,
    income: 0,
    accountExpenses: 0,
    invoiceOutflows: 0,
    closingBalance: -124669.36,
    lowestBalance: -124669.36,
    lowestBalanceDate: TO,
    firstNegativeDate: null,
    unassignedInflows: 0,
    unassignedOutflows: 0,
    assignedEventCount: 0,
    months: [],
    ...over,
  }
}

function markerLabels(container: HTMLElement): SVGTextElement[] {
  return [...container.querySelectorAll<SVGTextElement>('.balance-marker-label')]
}

function endLabel(container: HTMLElement): SVGTextElement {
  const label = markerLabels(container).find((text) => text.textContent?.includes('124.669,36'))
  if (!label) throw new Error('end label not drawn')
  return label
}

function lowLabel(container: HTMLElement): SVGTextElement {
  const label = markerLabels(container).find((text) => text.textContent?.startsWith('Menor'))
  if (!label) throw new Error('lowest label not drawn')
  return label
}

// The balance falls hard ten days before the end, then recovers to the closing value:
// that vertical drop reaches the level where the end label is written.
const DROP_THEN_DRIFT = [event('2026-08-01', 40000), event('2026-10-02', -400000)]

describe('BalanceChart marker labels', () => {
  beforeEach(() => {
    size.scales = true
  })

  it('moves the end label clear of the previous step on a narrow plot', () => {
    size.width = 390
    const { container } = render(
      <BalanceChart summary={summary({})} events={DROP_THEN_DRIFT} from={FROM} to={TO} />,
    )

    const label = endLabel(container)
    expect(Number(label.getAttribute('dx'))).toBeLessThan(0)
  })

  it('keeps the end label at the end dot on a wide plot', () => {
    size.width = 1400
    const { container } = render(
      <BalanceChart summary={summary({})} events={DROP_THEN_DRIFT} from={FROM} to={TO} />,
    )

    const label = endLabel(container)
    expect(label.getAttribute('text-anchor')).toBe('end')
    expect(Number(label.getAttribute('dx') ?? 0)).toBe(0)
  })

  it('writes one label when the lowest point is the closing balance in the last 30%', () => {
    size.width = 390
    const { container } = render(
      <BalanceChart
        summary={summary({ lowestBalanceDate: '2026-10-05' })}
        events={DROP_THEN_DRIFT}
        from={FROM}
        to={TO}
      />,
    )

    expect(markerLabels(container)).toHaveLength(1)
  })

  it('keeps its own label for a lowest point that differs from the closing balance', () => {
    size.width = 390
    const { container } = render(
      <BalanceChart
        summary={summary({ lowestBalance: -400000, lowestBalanceDate: '2026-10-02' })}
        events={DROP_THEN_DRIFT}
        from={FROM}
        to={TO}
      />,
    )

    expect(markerLabels(container)).toHaveLength(2)
  })

  it('writes the "Menor" label below its dot, ending at it when the lowest point is late', () => {
    size.width = 390
    const { container } = render(
      <BalanceChart
        summary={summary({ lowestBalance: -400000, lowestBalanceDate: '2026-10-02' })}
        events={DROP_THEN_DRIFT}
        from={FROM}
        to={TO}
      />,
    )

    const low = lowLabel(container)
    expect(low.getAttribute('text-anchor')).toBe('end')
    expect(low.getAttribute('dy')).toBe('24')
  })

  it('keeps both labels at their default place while the chart has no scales yet', () => {
    size.width = 390
    size.scales = false
    const { container } = render(
      <BalanceChart
        summary={summary({ lowestBalance: -400000, lowestBalanceDate: '2026-10-02' })}
        events={DROP_THEN_DRIFT}
        from={FROM}
        to={TO}
      />,
    )

    const end = endLabel(container)
    expect(end.getAttribute('text-anchor')).toBe('end')
    expect(Number(end.getAttribute('dx') ?? 0)).toBe(0)
    expect(end.getAttribute('dy')).toBe('-14')
    const low = lowLabel(container)
    expect(low.getAttribute('text-anchor')).toBe('end')
    expect(low.getAttribute('dy')).toBe('24')
  })
})
