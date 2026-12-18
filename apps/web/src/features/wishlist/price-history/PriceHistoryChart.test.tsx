import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { formatMoney } from '../../../lib/money'
import type { PriceChartResponse } from '../types'
import PriceHistoryChart from './PriceHistoryChart'

interface Margin { top: number, right: number, bottom: number, left: number }
interface YAxisProps {
  width?: number
  domain?: [number, number]
  tickFormatter?: (value: number) => string
}
interface XAxisProps { interval?: string | number, minTickGap?: number }
interface ReferenceLineProps { y?: number, label?: { value?: string } }

const captured = vi.hoisted(() => ({
  lineChart: undefined as { margin?: Margin } | undefined,
  yAxis: undefined as YAxisProps | undefined,
  xAxis: undefined as XAxisProps | undefined,
  referenceLines: [] as ReferenceLineProps[],
}))

vi.mock('recharts', () => ({
  CartesianGrid: () => null, Line: () => null, Tooltip: () => null,
  XAxis: (props: XAxisProps) => {
    captured.xAxis = props
    return null
  },
  ReferenceLine: (props: ReferenceLineProps) => {
    captured.referenceLines.push(props)
    return null
  },
  LineChart: (props: { margin?: Margin, children: ReactNode }) => {
    captured.lineChart = props
    return <div>{props.children}</div>
  },
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  YAxis: (props: YAxisProps) => {
    captured.yAxis = props
    return null
  },
}))

const data: PriceChartResponse = {
  from: '2026-06-01', to: '2026-06-03',
  points: [
    { observedOn: '2026-06-01', nominalCost: 1500, observationCount: 1, snapshotId: 1 },
    { observedOn: '2026-06-02', nominalCost: 1450, observationCount: 1, snapshotId: 2 },
    { observedOn: '2026-06-03', nominalCost: 1480, observationCount: 1, snapshotId: 3 },
  ],
}

beforeEach(() => {
  captured.lineChart = undefined
  captured.yAxis = undefined
  captured.xAxis = undefined
  captured.referenceLines.length = 0
})

describe('PriceHistoryChart', () => {
  it('hides the textual summary visually using a class that exists in the stylesheet', () => {
    render(<PriceHistoryChart data={data} currency="BRL" />)
    const summary = screen.getByText(/Gráfico com 3 dias/)
    expect(summary).toHaveClass('visually-hidden')
    expect(summary).not.toHaveClass('sr' + '-only')
  })

  it('keeps room for wide currency ticks on the Y axis and the chart margin', () => {
    render(<PriceHistoryChart data={data} currency="BRL" />)
    expect(captured.yAxis?.width).toBe(104)
    expect(captured.lineChart?.margin).toEqual({ top: 8, right: 16, bottom: 4, left: 8 })
  })

  it('formats Y axis ticks with the currency of the item', () => {
    render(<PriceHistoryChart data={data} currency="USD" />)
    expect(captured.yAxis?.tickFormatter?.(1234.5)).toBe(formatMoney(1234.5, 'USD'))
    expect(captured.yAxis?.tickFormatter?.(1234.5)).toContain('US$')
  })

  it('fits the Y axis to the data instead of starting at zero', () => {
    render(<PriceHistoryChart data={data} currency="BRL" />)
    const [low, high] = captured.yAxis?.domain ?? [0, 0]
    // Prices move between 1.450 and 1.500: the axis wraps them, it does not reach 0.
    expect(low).toBeGreaterThan(1000)
    expect(low).toBeLessThanOrEqual(1450)
    expect(high).toBeGreaterThanOrEqual(1500)
    expect(high).toBeLessThan(2000)
  })

  it('keeps whole numbers on the axis of a currency without decimals', () => {
    render(<PriceHistoryChart data={data} currency="JPY" />)
    const [low, high] = captured.yAxis?.domain ?? [0.5, 0.5]
    expect(Number.isInteger(low)).toBe(true)
    expect(Number.isInteger(high)).toBe(true)
  })

  it('draws no target line for an item without a target', () => {
    render(<PriceHistoryChart data={data} currency="BRL" />)
    expect(captured.referenceLines).toHaveLength(0)
    render(<PriceHistoryChart data={data} currency="BRL" targetPrice={null} />)
    expect(captured.referenceLines).toHaveLength(0)
  })

  it('draws a labelled target line and keeps it inside the axis', () => {
    render(<PriceHistoryChart data={data} currency="BRL" targetPrice={1200} />)
    expect(captured.referenceLines).toHaveLength(1)
    expect(captured.referenceLines[0].y).toBe(1200)
    expect(captured.referenceLines[0].label?.value).toBe(`Alvo ${formatMoney(1200, 'BRL')}`)
    // A target below the prices must still be on screen.
    const [low] = captured.yAxis?.domain ?? [Infinity, 0]
    expect(low).toBeLessThanOrEqual(1200)
    expect(screen.getByText(/Linha tracejada no preço alvo/)).toBeInTheDocument()
  })

  it('shows a few dates, not one per day', () => {
    render(<PriceHistoryChart data={data} currency="BRL" />)
    expect(captured.xAxis?.interval).toBe('preserveStartEnd')
    expect(captured.xAxis?.minTickGap).toBeGreaterThanOrEqual(48)
  })
})
