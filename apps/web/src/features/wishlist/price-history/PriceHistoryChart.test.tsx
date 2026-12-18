import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import type { ReactNode } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { formatMoney } from '../../../lib/money'
import type { PriceChartResponse } from '../types'
import PriceHistoryChart from './PriceHistoryChart'

interface Margin { top: number, right: number, bottom: number, left: number }
interface YAxisProps { width?: number, tickFormatter?: (value: number) => string }

const captured = vi.hoisted(() => ({
  lineChart: undefined as { margin?: Margin } | undefined,
  yAxis: undefined as YAxisProps | undefined,
}))

vi.mock('recharts', () => ({
  CartesianGrid: () => null, Line: () => null, Tooltip: () => null, XAxis: () => null,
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
})
