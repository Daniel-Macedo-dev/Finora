import { cloneElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import BalanceChart from './BalanceChart'
import {
  END_LABEL_PAD_PX,
  dotRect,
  estimateLabelWidth,
  labelRect,
  labelRectHitsSegments,
  labelRectsOverlap,
} from './chartScale'
import type { ForecastCurrencySummary, ForecastEvent } from './types'

// jsdom has no layout, so the container never measures a size: give the chart one.
const size = vi.hoisted(() => ({ width: 390, height: 256, scales: true }))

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
        height: size.height,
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
      <BalanceChart
        summary={summary({ lowestBalance: -400000, lowestBalanceDate: '2026-10-02' })}
        events={DROP_THEN_DRIFT}
        from={FROM}
        to={TO}
      />,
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

  it('pads the end label away from the plot edge the end dot sits on', () => {
    size.width = 1400
    const { container } = render(
      <BalanceChart
        summary={summary({ lowestBalance: -400000, lowestBalanceDate: '2026-10-02' })}
        events={DROP_THEN_DRIFT}
        from={FROM}
        to={TO}
      />,
    )

    const dot = container.querySelector('.balance-dot-balance')!
    const label = endLabel(container)
    expect(Number(dot.getAttribute('cx')) - Number(label.getAttribute('x'))).toBeCloseTo(
      END_LABEL_PAD_PX,
      5,
    )
    // The padding moves the text, not the placement rule: it still ends at the dot.
    expect(label.getAttribute('text-anchor')).toBe('end')
    expect(Number(label.getAttribute('dx') ?? 0)).toBe(0)
  })

  it('writes the date of the lowest balance on its label', () => {
    size.width = 390
    const { container } = render(
      <BalanceChart
        summary={summary({ lowestBalance: -400000, lowestBalanceDate: '2026-10-02' })}
        events={DROP_THEN_DRIFT}
        from={FROM}
        to={TO}
      />,
    )

    expect(lowLabel(container).textContent).toMatch(/^Menor .*400\.000,00 · 2 out$/)
  })
})

/* ---------- the curve as the picture of the page ---------- */

// The floor of the plot box (12rem at 16px): top margin, date axis and bottom take 62 of it.
const FLOOR_HEIGHT = 192

describe('BalanceChart, the lowest point and below zero', () => {
  beforeEach(() => {
    size.scales = true
    size.width = 900
    size.height = FLOOR_HEIGHT
  })
  afterEach(() => {
    size.height = 256
  })

  const labelTexts = (container: HTMLElement) => markerLabels(container).map((label) => label.textContent ?? '')

  const draw = (over: Partial<ForecastCurrencySummary>, events: ForecastEvent[], to = TO) =>
    render(<BalanceChart summary={summary(over)} events={events} from={FROM} to={to} />).container

  const POSITIVE = [event('2026-08-01', 400), event('2026-09-01', 1500)]

  it('writes the lowest point with value and date, and the end value, at the floor height', () => {
    const container = draw(
      { closingBalance: 1500, lowestBalance: 400, lowestBalanceDate: '2026-08-01' },
      POSITIVE,
    )

    expect(labelTexts(container)).toEqual([
      expect.stringMatching(/^R\$\s*1\.500,00$/),
      expect.stringMatching(/^Menor R\$\s*400,00 · 1 ago$/),
    ])
  })

  it('says a lowest point on the last day in one label, with its date', () => {
    const container = draw(
      { closingBalance: -500, lowestBalance: -500, lowestBalanceDate: TO },
      [event('2026-08-01', 400)],
    )

    expect(labelTexts(container)).toEqual([expect.stringMatching(/^Menor .*500,00 · 12 out$/)])
    // Even at the floor height the label stays over the date axis, and it is the
    // filled dot of the lowest point.
    expect(drawnRect(markerLabels(container)[0]).bottom).toBeLessThanOrEqual(axisY(container))
    expect(container.querySelectorAll('.balance-dot-low')).toHaveLength(1)
    expect(container.querySelector('.balance-dot-balance')).toBeNull()
  })

  it('names a late lowest point that stays flat to the end where it starts, once', () => {
    const container = draw(
      { closingBalance: -500, lowestBalance: -500, lowestBalanceDate: '2026-10-02' },
      [event('2026-08-01', 400), event('2026-10-02', -500)],
    )

    expect(labelTexts(container)).toEqual([expect.stringMatching(/^Menor .*500,00 · 2 out$/)])
    const low = container.querySelector('.balance-dot-low')!
    const end = container.querySelector('.balance-dot-balance')!
    expect(Number(low.getAttribute('cx'))).toBeLessThan(Number(end.getAttribute('cx')))
  })

  it('writes the year of the lowest date on a horizon long enough to repeat the day', () => {
    const to = '2027-07-14'
    const container = draw(
      { closingBalance: 100, lowestBalance: 100, lowestBalanceDate: to },
      [event('2026-08-01', 400)],
      to,
    )

    expect(labelTexts(container)).toEqual([expect.stringMatching(/^Menor .*100,00 · 14 jul 2027$/)])
  })

  it('keeps the lowest label above the date axis', () => {
    const container = draw(
      { closingBalance: 1500, lowestBalance: 400, lowestBalanceDate: '2026-08-01' },
      POSITIVE,
    )

    const axis = container.querySelector('.recharts-xAxis line')!
    // 4px: what a 13px label reaches under its baseline.
    expect(Number(lowLabel(container).getAttribute('y')) + Number(lowLabel(container).getAttribute('dy')) + 4)
      .toBeLessThanOrEqual(Number(axis.getAttribute('y1')))
    // The axis keeps room under the dot, the one place the line never crosses.
    expect(Number(lowLabel(container).getAttribute('dy'))).toBeGreaterThan(0)
  })

  it('hatches the stretch below a solid, named zero line', () => {
    const container = draw(
      { closingBalance: 300, lowestBalance: -500, lowestBalanceDate: '2026-08-01' },
      [event('2026-08-01', -500), event('2026-09-01', 300)],
    )

    const pattern = container.querySelector('pattern')!
    expect(pattern.querySelector('.balance-hatch-line')).not.toBeNull()
    const below = container.querySelector('.balance-below-zero path')!
    expect(below.getAttribute('fill')).toBe(`url(#${pattern.id})`)
    expect(container.querySelector('.recharts-reference-line-line')).not.toHaveAttribute('stroke-dasharray')
    expect(container.querySelector('.balance-zero-label')).toHaveTextContent('Saldo zero')
    expect(lowLabel(container).classList).toContain('is-negative')
  })

  it('draws the zero line even when the balance is below zero all the way', () => {
    const container = draw(
      { openingBalance: -100, closingBalance: -500, lowestBalance: -500, lowestBalanceDate: TO },
      [event('2026-08-01', -300)],
    )

    expect(container.querySelector('.recharts-reference-line-line')).not.toBeNull()
    expect(container.querySelector('.balance-below-zero')).not.toBeNull()
  })

  it('draws no zero line and no hatch while the balance stays above zero', () => {
    const container = draw(
      { closingBalance: 1500, lowestBalance: 400, lowestBalanceDate: '2026-08-01' },
      POSITIVE,
    )

    expect(container.querySelector('pattern')).toBeNull()
    expect(container.querySelector('.balance-below-zero')).toBeNull()
    expect(container.querySelector('.recharts-reference-line')).toBeNull()
    expect(lowLabel(container).classList).not.toContain('is-negative')
  })
})

/* ---------- labels against the axis, the line and each other ---------- */

/** Plot boxes for plots of 130 (the floor), 190 and 226px, as wide as in the three window sizes. */
const BOXES = [
  { plot: 130, width: 952, height: FLOOR_HEIGHT },
  { plot: 190, width: 952, height: 252 },
  { plot: 226, width: 1080, height: 288 },
]

const YEAR_END = '2027-07-14'

/** The day `n` days after the start of the horizon. */
const day = (n: number) => new Date(Date.parse(`${FROM}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

/** A forecast from an opening balance and its `[day, amount]` moves, with the figures the API would send. */
function forecast(opening: number, moves: Array<[number, number]>, to = TO) {
  let balance = opening
  let lowest = opening
  let lowestDay = 0
  const events = moves.map(([on, amount]) => {
    balance = Math.round((balance + amount) * 100) / 100
    if (balance < lowest) [lowest, lowestDay] = [balance, on]
    return { ...event(day(on), balance), description: `Conta ${on}`, amount }
  })
  return {
    events,
    to,
    summary: summary({
      openingBalance: opening,
      closingBalance: balance,
      lowestBalance: lowest,
      lowestBalanceDate: day(lowestDay),
    }),
  }
}

/** A year of one monthly salary and three bills that take a little more than it. */
function salaryYear(pay: number, opening = 300) {
  const moves: Array<[number, number]> = []
  for (let month = 0; month < 13; month++) {
    for (const [offset, amount] of [[pay, 6200], [pay + 1, -2530], [pay + 6, -2213], [pay + 15, -1581]]) {
      if (month * 30 + offset <= 365) moves.push([month * 30 + offset, amount])
    }
  }
  return forecast(opening, moves.sort((a, b) => a[0] - b[0]), YEAR_END)
}

function drawIn(box: (typeof BOXES)[number], data: ReturnType<typeof forecast>) {
  size.width = box.width
  size.height = box.height
  return render(<BalanceChart summary={data.summary} events={data.events} from={FROM} to={data.to} />).container
}

/** The plotted line, read back from the path the chart drew. */
function drawnLine(container: HTMLElement) {
  const path = container.querySelector('.recharts-area:not(.balance-below-zero) .recharts-area-curve')!
  const numbers = path.getAttribute('d')!.match(/-?\d+(\.\d+)?/g)!.map(Number)
  return Array.from({ length: numbers.length / 2 - 1 }, (_, i) => ({
    x1: numbers[2 * i],
    y1: numbers[2 * i + 1],
    x2: numbers[2 * i + 2],
    y2: numbers[2 * i + 3],
  }))
}

/** "Saldo zero" is placed by its baseline: 13px type reaches about 10px over it and 3px under. */
function zeroDrawn(container: HTMLElement) {
  const text = container.querySelector('.balance-zero-label')!
  const x = Number(text.getAttribute('x'))
  const y = Number(text.getAttribute('y'))
  const width = estimateLabelWidth('Saldo zero')
  const left = text.getAttribute('text-anchor') === 'end' ? x - width : x
  return { left, right: left + width, top: y - 10, bottom: y + 3 }
}

const axisY = (container: HTMLElement) =>
  Number(container.querySelector('.recharts-xAxis line')!.getAttribute('y1'))

const menor = (container: HTMLElement) =>
  markerLabels(container).filter((label) => label.textContent?.startsWith('Menor'))

describe('BalanceChart, the "Menor" label and the date axis', () => {
  beforeEach(() => {
    size.scales = true
  })
  afterEach(() => {
    size.height = 256
  })

  const CASES: Array<[string, ReturnType<typeof forecast>]> = [
    ['positive, on the last day', forecast(1000, [[90, -840]])],
    ['negative, on the last day', forecast(1000, [[90, -1500]])],
    ['positive, today, over a year', forecast(3039, [[15, 6982.64], [58, 6219.74]], YEAR_END)],
    ['negative, today', forecast(-900, [[15, 2000], [58, 3000]])],
    ['next to zero, today', forecast(10, [[15, 5000], [58, 6000]])],
    ['next to zero, on the last day', forecast(9000, [[40, -1000], [90, -7990]])],
    ['positive, late in a year of salaries (day 3)', salaryYear(3, 3000)],
    ['positive, late in a year of salaries (day 14)', salaryYear(14, 3000)],
    ['positive, late in a year of salaries (day 22)', salaryYear(22, 3000)],
  ]

  it.each(CASES)('keeps it over the axis and clear of the line: %s', (_case, data) => {
    for (const box of BOXES) {
      const container = drawIn(box, data)
      const [label, ...more] = menor(container)
      expect(more, `${box.plot}px`).toHaveLength(0)
      const rect = drawnRect(label)
      expect(rect.bottom, `${box.plot}px`).toBeLessThanOrEqual(axisY(container))
      expect(labelRectHitsSegments(rect, drawnLine(container)), `${box.plot}px`).toBe(false)
      for (const other of [...markerLabels(container), ...eventLabels(container)]) {
        if (other !== label) expect(labelRectsOverlap(rect, drawnRect(other), 0), `${box.plot}px`).toBe(false)
      }
    }
  })
})

describe('BalanceChart, "Saldo zero"', () => {
  beforeEach(() => {
    size.scales = true
  })
  afterEach(() => {
    size.height = 256
  })

  it.each([
    ['closing a little under zero, at the right end', forecast(10, [[18, 1990], [63, -3000], [79, 950]])],
    ['closing a little over zero, at the right end', forecast(10, [[18, 1990], [63, -3000], [79, 1050]])],
    ['closing further under zero than the opening', forecast(10, [[18, 1990], [63, -3000], [79, 700]])],
  ])('is not printed over a value: %s', (_case, data) => {
    for (const box of BOXES) {
      const container = drawIn(box, data)
      const zero = zeroDrawn(container)
      expect(markerLabels(container), `${box.plot}px`).toHaveLength(2)
      for (const label of [...markerLabels(container), ...eventLabels(container)]) {
        expect(labelRectsOverlap(zero, drawnRect(label), 0), `${box.plot}px ${label.textContent}`).toBe(false)
      }
    }
  })

  it.each([
    ['under zero', forecast(10, [[18, 1990], [63, -3000], [79, 950]])],
    ['over zero', forecast(10, [[18, 1990], [63, -3000], [79, 1050]])],
    ['further under zero', forecast(10, [[18, 1990], [63, -3000], [79, 700]])],
  ])('leaves the end value beside its own dot: closing %s', (_case, data) => {
    for (const box of BOXES) {
      const container = drawIn(box, data)
      const dot = container.querySelector('circle.balance-dot-balance')!
      const label = markerLabels(container).find((text) => !text.textContent?.startsWith('Menor'))!
      const gap = Number(dot.getAttribute('cx')) - drawnRect(label).right
      expect(Math.abs(gap), `${box.plot}px`).toBeLessThanOrEqual(12)
    }
  })

  it.each([3, 14, 22])('takes a free end, off the line and the dots (salary on day %i)', (pay) => {
    for (const box of BOXES) {
      const container = drawIn(box, salaryYear(pay))
      const zero = zeroDrawn(container)
      expect(labelRectHitsSegments(zero, drawnLine(container)), `${box.plot}px`).toBe(false)
      for (const dot of container.querySelectorAll('circle.balance-dot')) {
        const at = { x: Number(dot.getAttribute('cx')), y: Number(dot.getAttribute('cy')) }
        expect(labelRectsOverlap(zero, dotRect(at, Number(dot.getAttribute('r'))), 0), `${box.plot}px`).toBe(false)
      }
    }
  })

  it('is painted over the stripes, not under them', () => {
    const container = drawIn(BOXES[1], salaryYear(3))
    const stripes = container.querySelector('.balance-below-zero')!
    const label = container.querySelector('.balance-zero-label')!
    expect(stripes.compareDocumentPosition(label) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('BalanceChart, one value once', () => {
  beforeEach(() => {
    size.scales = true
  })
  afterEach(() => {
    size.height = 256
  })

  it.each([
    ['positive, flat from before the last 30%', forecast(1800, [[5, -64], [15, 420], [35, -1900], [60, -64]])],
    ['negative, flat from early on', forecast(100, [[9, -600]])],
    ['flat from the first day', forecast(500, [[1, -400], [30, 0]])],
    ['back at the lowest after a recovery', forecast(1000, [[10, -900], [30, 400], [60, -400]])],
  ])('writes no end value when the line ends at the lowest: %s', (_case, data) => {
    for (const box of BOXES) {
      const container = drawIn(box, data)
      expect(markerLabels(container).map((label) => label.textContent), `${box.plot}px`).toEqual([
        expect.stringMatching(/^Menor /),
      ])
      expect(container.querySelector('.balance-dot-balance'), `${box.plot}px`).not.toBeNull()
    }
  })

  it.each([
    ['the closing balance is the lowest', forecast(1000, [[40, -900]])],
    ['the closing balance is another', forecast(1000, [[40, -900], [60, 500]])],
  ])('keeps the closing value at the end when the lowest date is not a date and %s', (_case, data) => {
    const container = drawIn(BOXES[1], {
      ...data,
      summary: { ...data.summary, lowestBalanceDate: 'sem data' },
    })

    expect(menor(container)).toHaveLength(0)
    expect(markerLabels(container).map((label) => label.textContent)).toEqual([
      expect.stringMatching(data.summary.closingBalance === 100 ? /^R\$\s*100,00$/ : /^R\$\s*600,00$/),
    ])
    expect(container.querySelector('.balance-dot-low')).toBeNull()
  })
})

/* ---------- the closing value beside its own dot ---------- */

/** A salary of 6200 on day `pay` of each 30, and three bills that take `spend` of it. */
function household(opening: number, pay: number, spend: number, days = 90) {
  const moves: Array<[number, number]> = []
  for (let month = 0; month * 30 < days; month++) {
    for (const [offset, share] of [[0, 0], [1, 0.4], [6, 0.35], [15, 0.25]]) {
      const on = month * 30 + pay + offset
      if (on <= days) moves.push([on, share === 0 ? 6200 : -Math.round(6200 * spend * share)])
    }
  }
  return forecast(opening, moves.sort((a, b) => a[0] - b[0]), day(days))
}

const closingValue = (container: HTMLElement) =>
  markerLabels(container).find((label) => !label.textContent?.startsWith('Menor'))

/** Air between a label and the x of the end dot; 0 when the label spans it. */
function gapToEndDot(container: HTMLElement, label: SVGTextElement) {
  const x = Number(container.querySelector('circle.balance-dot-balance')!.getAttribute('cx'))
  const rect = drawnRect(label)
  return Math.max(0, x - rect.right, rect.left - x)
}

/** The closing value, where drawn, is within one label width of its dot and on nothing else. */
function expectClosingByItsDot(container: HTMLElement, where: string) {
  const value = closingValue(container)
  if (!value) return
  const rect = drawnRect(value)
  expect(gapToEndDot(container, value), where).toBeLessThanOrEqual(estimateLabelWidth(value.textContent ?? ''))
  expect(labelRectHitsSegments(rect, drawnLine(container)), `${where}: on the line`).toBe(false)
  for (const other of menor(container)) {
    expect(labelRectsOverlap(rect, drawnRect(other), 0), `${where}: on "Menor"`).toBe(false)
  }
  if (container.querySelector('.balance-zero-label')) {
    expect(labelRectsOverlap(rect, zeroDrawn(container), 0), `${where}: on "Saldo zero"`).toBe(false)
  }
}

/** "Menor" is written once, over the date axis, off the line and every other label. */
function expectMenorClear(container: HTMLElement, where: string) {
  const [label, ...more] = menor(container)
  expect(label, where).toBeDefined()
  expect(more, where).toHaveLength(0)
  const rect = drawnRect(label)
  expect(rect.bottom, `${where}: on the axis`).toBeLessThanOrEqual(axisY(container))
  expect(labelRectHitsSegments(rect, drawnLine(container)), `${where}: on the line`).toBe(false)
  for (const other of [...markerLabels(container), ...eventLabels(container)]) {
    if (other !== label) expect(labelRectsOverlap(rect, drawnRect(other), 0), where).toBe(false)
  }
  if (container.querySelector('.balance-zero-label')) {
    expect(labelRectsOverlap(rect, zeroDrawn(container), 0), `${where}: on "Saldo zero"`).toBe(false)
  }
}

describe('BalanceChart, the closing value and its own dot', () => {
  beforeEach(() => {
    size.scales = true
  })
  afterEach(() => {
    size.height = 256
  })

  // Plots of 190 and 226px.
  const TALL = BOXES.slice(1)

  it.each([
    ['a: three months of salaries, closing a little over zero', household(50, 20, 1.08)],
    ['b: a late recovery after a deep fall', forecast(10, [[10, 1990], [18, -3000], [85, 950]])],
    ['c: a payment on the last day', forecast(10, [[18, -1010], [40, 3000], [90, -1950]])],
    ['d: salaries from an opening under zero', household(-300, 10, 0.97)],
  ])('writes it beside its dot or not at all, and never at the cost of "Menor" (%s)', (_case, data) => {
    for (const box of TALL) {
      const container = drawIn(box, data)
      expectClosingByItsDot(container, `${box.plot}px`)
      expectMenorClear(container, `${box.plot}px`)
    }
  })

  it('writes it at the dot when the step that arrives there leaves that place free', () => {
    for (const box of TALL) {
      const container = drawIn(box, forecast(10, [[18, -1010], [40, 3000], [90, -1950]]))
      expect(gapToEndDot(container, closingValue(container)!), `${box.plot}px`).toBeLessThanOrEqual(12)
    }
  })

  it('holds over many series', () => {
    let seed = 20261225
    const random = () => {
      seed = (seed * 1103515245 + 12345) % 2147483648
      return seed / 2147483648
    }
    const series: Array<[string, ReturnType<typeof forecast>]> = []
    for (let i = 0; i < 60; i++) {
      const days = [30, 90, 180, 365][i % 4]
      const scale = [300, 2500, 15000, 250000][Math.floor(random() * 4)]
      const moves = Array.from({ length: 1 + Math.floor(random() * (days / 7)) }, (): [number, number] => [
        Math.floor(random() * (days + 1)),
        Math.round((random() - 0.52) * scale * 100) / 100,
      ]).sort((a, b) => a[0] - b[0])
      const opening = Math.round((random() * 1.4 - 0.2) * scale * 100) / 100
      series.push([`random ${i}`, forecast(opening, moves, day(days))])
    }
    for (const days of [30, 90]) {
      for (const pay of [1, 10, 20, 28]) {
        for (const opening of [-300, 50, 1200]) {
          for (const spend of [0.97, 1.08]) {
            series.push([`household ${days}/${pay}/${opening}/${spend}`, household(opening, pay, spend, days)])
          }
        }
      }
    }

    let values = 0
    let written = 0
    for (const [name, data] of series) {
      for (const box of TALL) {
        const container = drawIn(box, data)
        expectClosingByItsDot(container, `${name} ${box.plot}px`)
        if (data.summary.closingBalance !== data.summary.lowestBalance) {
          values++
          if (closingValue(container)) written++
        }
        cleanup()
      }
    }
    // The rule is not met by writing nothing: most series keep their closing value.
    expect(written / values).toBeGreaterThan(0.75)
  }, 60_000)
})

/* ---------- large text ---------- */

describe('BalanceChart with large text', () => {
  beforeEach(() => {
    size.scales = true
    // The plot is 16rem high: 512px with a 32px root.
    size.height = 512
    document.documentElement.style.fontSize = '32px'
  })
  afterEach(() => {
    size.height = 256
    document.documentElement.style.fontSize = ''
  })

  const chart = (width: number) => {
    size.width = width
    return render(
      <BalanceChart
        summary={summary({ openingBalance: 1000, lowestBalance: -400000, lowestBalanceDate: '2026-10-02' })}
        events={DROP_THEN_DRIFT}
        from={FROM}
        to={TO}
      />,
    ).container
  }

  /** The room each date takes, from the attributes it was drawn with. */
  const dates = (container: HTMLElement) =>
    [...container.querySelectorAll<SVGTextElement>('.balance-tick')].map((text) => {
      const x = Number(text.getAttribute('x'))
      const width = estimateLabelWidth(text.textContent ?? '', 2)
      const anchor = text.getAttribute('text-anchor')
      const left = anchor === 'start' ? x : anchor === 'end' ? x - width : x - width / 2
      return { text: text.textContent, left, right: left + width }
    })

  it('thins date ticks when the text is large, keeping the first and the last day', () => {
    const narrow = dates(chart(256))
    expect(narrow.map((date) => date.text)).toEqual(['14 jul', '12 out'])
    expect(narrow[0].left).toBeGreaterThanOrEqual(0)
    expect(narrow[1].left).toBeGreaterThanOrEqual(narrow[0].right + 8)
    expect(narrow[1].right).toBeLessThanOrEqual(256)
  })

  it('writes every date again where large text has the room, and at the default size', () => {
    expect(dates(chart(1400))).toHaveLength(5)
    document.documentElement.style.fontSize = ''
    expect(dates(chart(390))).toHaveLength(5)
  })

  it.each([256, 326, 544, 1400])('keeps every label inside the chart and off the others at %ipx', (width) => {
    const container = chart(width)
    const labels = [
      ...markerLabels(container),
      ...eventLabels(container),
      ...container.querySelectorAll<SVGTextElement>('.balance-zero-label'),
    ]
    const rects = labels.map((text) => {
      const x = Number(text.getAttribute('x')) + Number(text.getAttribute('dx') ?? 0)
      const textWidth = estimateLabelWidth(text.textContent ?? '', 2)
      const anchor = text.getAttribute('text-anchor')
      const left = anchor === 'start' ? x : anchor === 'end' ? x - textWidth : x - textWidth / 2
      const y = Number(text.getAttribute('y')) + Number(text.getAttribute('dy') ?? 0)
      // 26px type: 20px above the baseline, 6px below.
      return { left, right: left + textWidth, top: y - 20, bottom: y + 6 }
    })
    expect(labels.length).toBeGreaterThan(0)
    rects.forEach((rect, i) => {
      expect(rect.left, labels[i].textContent ?? '').toBeGreaterThanOrEqual(0)
      expect(rect.right, labels[i].textContent ?? '').toBeLessThanOrEqual(width)
      rects.slice(i + 1).forEach((other, j) => {
        expect(labelRectsOverlap(rect, other, 0), `${labels[i].textContent} / ${labels[i + 1 + j].textContent}`).toBe(
          false,
        )
      })
    })
  })

  it('leaves out a label wider than the chart, keeps its dot and the end value', () => {
    // "Menor …" is estimated at 392px here.
    const container = chart(326)
    expect(markerLabels(container).map((label) => label.textContent)).toEqual([endLabel(container).textContent])
    expect(container.querySelector('.balance-dot-low')).not.toBeNull()
    expect(container.querySelector('.balance-dot-balance')).not.toBeNull()
  })

  it('writes every label where large text has the room', () => {
    const container = chart(1400)
    expect(markerLabels(container)).toHaveLength(2)
    expect(container.querySelector('.balance-zero-label')).toHaveTextContent('Saldo zero')
    expect(lowLabel(container).getAttribute('dy')).toBe('38')
  })
})

/* ---------- the largest events on the line ---------- */

function eventLabels(container: HTMLElement): SVGTextElement[] {
  return [...container.querySelectorAll<SVGTextElement>('.balance-event-label')]
}

/** The rectangle a drawn label covers, from the attributes it was drawn with. */
function drawnRect(text: SVGTextElement) {
  const anchor = text.getAttribute('text-anchor') as 'start' | 'middle' | 'end'
  const side = Number(text.getAttribute('dy')) < 0 ? 'above' : 'below'
  return labelRect(
    { x: Number(text.getAttribute('x')), y: Number(text.getAttribute('y')) },
    side,
    anchor,
    Number(text.getAttribute('dx') ?? 0),
    estimateLabelWidth(text.textContent ?? ''),
  )
}

function described(date: string, description: string, amount: number, balanceAfter: number) {
  return { ...event(date, balanceAfter), description, amount }
}

describe('BalanceChart event markers', () => {
  const SALARY = described('2026-08-01', 'Salário', 3000, 4000)
  const RENT = described('2026-08-20', 'Aluguel do escritório', -3500, 500)
  const SMALL = described('2026-09-10', 'Pequeno', -10, 490)
  const EVENTS = [SALARY, RENT, SMALL]
  // The lowest balance is the last one, in the last 30% of the horizon, and equals the closing one.
  const BASE = { openingBalance: 1000, closingBalance: 490, lowestBalance: 490 }

  beforeEach(() => {
    size.scales = true
  })

  it('marks the largest events with the signed compact amount, once each, and keeps the name as hover text', () => {
    size.width = 1400
    const { container } = render(
      <BalanceChart
        summary={summary({ ...BASE, lowestBalanceDate: '2026-09-10' })}
        events={EVENTS}
        from={FROM}
        to={TO}
      />,
    )

    const texts = eventLabels(container).map((label) => label.textContent)
    expect(texts).toHaveLength(2)
    expect(texts[0]).toMatch(/^\+R\$\s*3\s*mil$/)
    expect(texts[1]).toMatch(/^-R\$\s*3,5\s*mil$/)
    // The name is not on the chart; it is the hover text of the marker.
    const titles = [...container.querySelectorAll('.balance-event > title')].map((t) => t.textContent)
    expect(titles[0]).toMatch(/^Salário \+R\$\s*3\s*mil$/)
    expect(titles[1]).toMatch(/^Aluguel do escritório -R\$\s*3,5\s*mil$/)
    // The small event is not one of the largest.
    expect(titles.join(' ')).not.toContain('Pequeno')
  })

  it('draws at least one largest-event label on a wide chart with a monthly salary', () => {
    size.width = 1400
    const salary = (date: string, balanceAfter: number) => described(date, 'Salário', 8200, balanceAfter)
    const { container } = render(
      <BalanceChart
        summary={summary({
          openingBalance: 1000,
          closingBalance: 25600,
          lowestBalance: 1000,
          lowestBalanceDate: FROM,
        })}
        events={[
          salary('2026-08-05', 9200),
          salary('2026-09-05', 17400),
          salary('2026-10-05', 25600),
        ]}
        from={FROM}
        to={TO}
      />,
    )

    const texts = eventLabels(container).map((label) => label.textContent)
    expect(texts.length).toBeGreaterThanOrEqual(1)
    expect(texts[0]).toMatch(/^\+R\$\s*8,2\s*mil$/)
  })

  it('leaves an event out when it sits on the lowest dot, which has a marker already', () => {
    size.width = 1400
    const { container } = render(
      <BalanceChart
        summary={summary({ ...BASE, lowestBalance: 500, lowestBalanceDate: '2026-08-20' })}
        events={EVENTS}
        from={FROM}
        to={TO}
      />,
    )

    expect(lowLabel(container).textContent).toMatch(/^Menor .*500,00 · 20 ago$/)
    const texts = eventLabels(container).map((label) => label.textContent ?? '')
    expect(texts).toHaveLength(1)
    expect(texts[0]).toMatch(/^\+R\$\s*3\s*mil$/)
  })

  it.each([390, 700, 1400])('keeps every label off every other label at %ipx', (width) => {
    size.width = width
    const { container } = render(
      <BalanceChart
        summary={summary({ ...BASE, lowestBalanceDate: '2026-09-10' })}
        events={EVENTS}
        from={FROM}
        to={TO}
      />,
    )

    const labels = [...markerLabels(container), ...eventLabels(container)]
    expect(labels.length).toBeGreaterThanOrEqual(2)
    const rects = labels.map(drawnRect)
    for (let i = 0; i < rects.length; i++) {
      for (let j = i + 1; j < rects.length; j++) {
        expect(labelRectsOverlap(rects[i], rects[j], 0), `${labels[i].textContent} / ${labels[j].textContent}`).toBe(
          false,
        )
      }
    }
  })

  it('draws no event marker before the chart has its scales, and does not fail', () => {
    size.width = 390
    size.scales = false
    const { container } = render(
      <BalanceChart
        summary={summary({ ...BASE, lowestBalanceDate: '2026-09-10' })}
        events={EVENTS}
        from={FROM}
        to={TO}
      />,
    )

    expect(eventLabels(container)).toHaveLength(0)
    expect(markerLabels(container).length).toBeGreaterThan(0)
  })

  it('writes no value on a short plot: the two dots stay and no event is marked', () => {
    size.width = 1400
    size.height = 120
    const { container } = render(
      <BalanceChart
        summary={summary({ ...BASE, lowestBalance: 500, lowestBalanceDate: '2026-08-20' })}
        events={EVENTS}
        from={FROM}
        to={TO}
      />,
    )
    size.height = 256

    expect(eventLabels(container)).toHaveLength(0)
    expect(markerLabels(container)).toHaveLength(0)
    expect(container.querySelector('.balance-dot-low')).not.toBeNull()
    expect(container.querySelector('.balance-dot-balance')).not.toBeNull()
  })

  it('gives the date of the point chosen with the arrow keys when Enter is pressed', async () => {
    size.width = 1400
    const picked = vi.fn()
    const { container } = render(
      <BalanceChart
        summary={summary({ ...BASE, lowestBalanceDate: '2026-09-10' })}
        events={EVENTS}
        from={FROM}
        to={TO}
        onPickDate={picked}
      />,
    )
    const surface = container.querySelector<SVGElement>('.recharts-surface[tabindex="0"]')!
    act(() => surface.focus())
    fireEvent.keyDown(surface, { key: 'ArrowRight' })
    await waitFor(() => expect(container.querySelector('.balance-tooltip')).not.toBeNull())
    const date = container.querySelector<HTMLElement>('.balance-tooltip')!.dataset.date
    fireEvent.keyDown(surface, { key: 'Enter' })

    expect(date).toMatch(/^2026-\d{2}-\d{2}$/)
    expect(picked).toHaveBeenCalledExactlyOnceWith(date)
  })

  it('uses only events of its own currency', () => {
    size.width = 1400
    const dollars = { ...described('2026-08-05', 'Compra em dólar', -9000, 700), currency: 'USD' as const }
    const { container } = render(
      <BalanceChart
        summary={summary({ ...BASE, lowestBalanceDate: '2026-09-10' })}
        events={[...EVENTS, dollars]}
        from={FROM}
        to={TO}
      />,
    )

    expect(eventLabels(container).map((label) => label.textContent).join(' ')).not.toContain('US$')
    const titles = Array.from(container.querySelectorAll('.balance-event > title')).map((t) => t.textContent ?? '')
    expect(titles.join(' ')).not.toContain('dólar')
  })
})
