import { cloneElement, type ReactElement } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import BalanceChart from './BalanceChart'
import { END_LABEL_PAD_PX, estimateLabelWidth, labelRect, labelRectsOverlap } from './chartScale'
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

  it('pads the end label away from the plot edge the end dot sits on', () => {
    size.width = 1400
    const { container } = render(
      <BalanceChart summary={summary({})} events={DROP_THEN_DRIFT} from={FROM} to={TO} />,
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
