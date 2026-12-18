import { describe, expect, it } from 'vitest'
import {
  balanceAxisTicks,
  compactMoney,
  crossingStepX,
  dateTickLabel,
  endLabelAnchor,
  endLabelSide,
  estimateLabelWidth,
  lowestMergesWithEnd,
  niceTicks,
  toTime,
  zeroLabelPosition,
} from './chartScale'

describe('endLabelSide', () => {
  // The line is a step: the level before the last change arrives as a vertical
  // segment right next to the end label, so the label goes on the other side.
  it('goes below the line when the last change was a drop', () => {
    expect(endLabelSide([100, 90, -20, -20])).toBe('below')
  })

  it('goes above the line when the last change was a rise', () => {
    expect(endLabelSide([-50, -80, 40, 40])).toBe('above')
  })

  it('skips the flat stretch and looks at the last change that moved the level', () => {
    expect(endLabelSide([300, 10, 10, 10, 10])).toBe('below')
  })

  it('goes above when the balance never moved or there is a single point', () => {
    expect(endLabelSide([70, 70, 70])).toBe('above')
    expect(endLabelSide([70])).toBe('above')
    expect(endLabelSide([])).toBe('above')
  })

  it('ignores values that are not numbers', () => {
    expect(endLabelSide([5, Number.NaN, 5])).toBe('above')
  })
})

describe('zeroLabelPosition', () => {
  // On a horizontal Recharts ReferenceLine `insideTop*` draws the label BELOW the
  // line and `insideBottom*` ABOVE it. The label belongs on the side of the zero
  // line away from the balance line.
  it('sits at the right end, above the zero line, when the line ends below zero', () => {
    expect(zeroLabelPosition(120, -125)).toBe('insideBottomRight')
  })

  it('sits at the left end when that end is the one further below zero', () => {
    expect(zeroLabelPosition(-300, -125)).toBe('insideBottomLeft')
  })

  it('goes under the zero line at an end where the line is above zero', () => {
    expect(zeroLabelPosition(900, 20)).toBe('insideTopLeft')
    expect(zeroLabelPosition(20, 900)).toBe('insideTopRight')
  })
})

describe('lowestMergesWithEnd', () => {
  const t0 = toTime('2026-12-09')
  const t1 = toTime('2027-03-09')
  const at = (fraction: number) => t0 + Math.round((t1 - t0) * fraction)

  it('merges when the lowest point is the last day with the closing balance', () => {
    expect(
      lowestMergesWithEnd({ lowestT: t1, t0, t1, lowestBalance: -50, closingBalance: -50 }),
    ).toBe(true)
  })

  it('merges when the lowest date is not a date', () => {
    expect(
      lowestMergesWithEnd({ lowestT: Number.NaN, t0, t1, lowestBalance: -50, closingBalance: 10 }),
    ).toBe(true)
  })

  it('merges when the balance stays flat from a lowest point in the last 30% of the horizon', () => {
    for (const fraction of [0.7, 0.8, 0.97]) {
      expect(
        lowestMergesWithEnd({
          lowestT: at(fraction),
          t0,
          t1,
          lowestBalance: -124_669.36,
          closingBalance: -124_669.36,
        }),
      ).toBe(true)
    }
  })

  it('keeps its own label when the lowest point is early, even with the same balance', () => {
    expect(
      lowestMergesWithEnd({ lowestT: at(0.4), t0, t1, lowestBalance: -90, closingBalance: -90 }),
    ).toBe(false)
  })

  it('keeps its own label when a late lowest point differs from the closing balance', () => {
    expect(
      lowestMergesWithEnd({
        lowestT: at(0.9),
        t0,
        t1,
        lowestBalance: -131_169.36,
        closingBalance: -124_669.36,
      }),
    ).toBe(false)
    expect(
      lowestMergesWithEnd({
        lowestT: t1,
        t0,
        t1,
        lowestBalance: -131_169.36,
        closingBalance: -124_669.36,
      }),
    ).toBe(false)
  })
})

describe('crossingStepX', () => {
  const endX = 300
  const endY = 100

  it('finds the nearest earlier step that reaches the band above the end dot', () => {
    // A drop from far above to below the end level, then a small rise up to it.
    const edges = [
      { x: 120, yFrom: 40, yTo: 90 },
      { x: 222, yFrom: 90, yTo: 140 },
      { x: 285, yFrom: 104, yTo: 100 },
    ]
    expect(crossingStepX(edges, endX, endY, 'above')).toBe(222)
  })

  it('ignores a step that stays on the other side of the end level', () => {
    const edges = [{ x: 285, yFrom: 104, yTo: 100 }]
    expect(crossingStepX(edges, endX, endY, 'above')).toBeUndefined()
    expect(crossingStepX(edges, endX, endY, 'below')).toBeUndefined()
  })

  it('looks at the band below the dot when the label goes below', () => {
    const edges = [{ x: 240, yFrom: 100, yTo: 160 }]
    expect(crossingStepX(edges, endX, endY, 'below')).toBe(240)
    expect(crossingStepX(edges, endX, endY, 'above')).toBeUndefined()
  })

  it('ignores steps at or after the end x', () => {
    expect(crossingStepX([{ x: endX, yFrom: 0, yTo: 100 }], endX, endY, 'above')).toBeUndefined()
  })
})

describe('endLabelAnchor', () => {
  const labelWidth = estimateLabelWidth('-R$ 124.669,36')

  // The end label ends at the end dot by default. On a narrow plot the step before
  // it can fall inside that span: the label then moves clear of the step's x.
  const spanOf = (layout: { anchor: 'start' | 'end'; dx: number }, endX: number) => {
    const x = endX + layout.dx
    return layout.anchor === 'end' ? [x - labelWidth, x] : [x, x + labelWidth]
  }

  it('estimates the width from the character count', () => {
    expect(labelWidth).toBe(14 * 7)
  })

  it('does not move the label on a wide plot', () => {
    expect(
      endLabelAnchor({ endX: 900, previousStepX: 760, plotWidth: 860, labelWidth, rightRoom: 24 }),
    ).toEqual({ anchor: 'end', dx: 0 })
  })

  it('does not move the label when there is no step before it', () => {
    expect(
      endLabelAnchor({
        endX: 300,
        previousStepX: undefined,
        plotWidth: 260,
        labelWidth,
        rightRoom: 24,
      }),
    ).toEqual({ anchor: 'end', dx: 0 })
  })

  it('keeps the previous step x out of the label span on a narrow plot', () => {
    const endX = 300
    const previousStepX = 222
    const layout = endLabelAnchor({ endX, previousStepX, plotWidth: 260, labelWidth, rightRoom: 24 })
    const [from, to] = spanOf(layout, endX)
    expect(previousStepX < from || previousStepX > to).toBe(true)
    expect(layout).not.toEqual({ anchor: 'end', dx: 0 })
  })

  it('stays inside the plot and its right margin', () => {
    const endX = 300
    const plotWidth = 260
    const layout = endLabelAnchor({ endX, previousStepX: 222, plotWidth, labelWidth, rightRoom: 24 })
    const [from, to] = spanOf(layout, endX)
    expect(from).toBeGreaterThanOrEqual(endX - plotWidth)
    expect(to).toBeLessThanOrEqual(endX + 24)
  })

  it('goes to the left of the step when the right side has no room', () => {
    const endX = 300
    const previousStepX = 270
    const layout = endLabelAnchor({ endX, previousStepX, plotWidth: 280, labelWidth, rightRoom: 8 })
    const [from, to] = spanOf(layout, endX)
    expect(previousStepX < from || previousStepX > to).toBe(true)
    expect(from).toBeGreaterThanOrEqual(endX - 280)
  })
})

describe('dateTickLabel', () => {
  it('returns an empty label, and does not throw, for a time that is not a date', () => {
    expect(() => dateTickLabel(Number.NaN, false)).not.toThrow()
    expect(dateTickLabel(Number.NaN, false)).toBe('')
    expect(dateTickLabel(Number.NaN, true)).toBe('')
    expect(dateTickLabel(Number.POSITIVE_INFINITY, false)).toBe('')
    expect(dateTickLabel(toTime('not-a-date'), false)).toBe('')
  })

  it('writes day and month on a short horizon, month and year on a long one', () => {
    const t = toTime('2026-12-09')
    expect(dateTickLabel(t, false)).toMatch(/^9 \p{L}+$/u)
    expect(dateTickLabel(t, true)).toMatch(/^\p{L}+ 26$/u)
  })
})

describe('niceTicks', () => {
  it('has no floating point noise in its steps', () => {
    expect(niceTicks(0, 0.5)).toEqual([0, 0.2, 0.4, 0.6])
    expect(niceTicks(0.1, 0.9)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1])
  })

  it('never produces a negative zero', () => {
    for (const ticks of [niceTicks(-1, 1), niceTicks(-3000, 4000), niceTicks(-0.4, 0.4)]) {
      expect(ticks.some((tick) => Object.is(tick, -0))).toBe(false)
      expect(ticks).toContain(0)
    }
  })

  it('covers the range with ascending round values', () => {
    const ticks = niceTicks(10_340, 28_900)
    expect(ticks[0]).toBeLessThanOrEqual(10_340)
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(28_900)
    expect(ticks).toEqual([...ticks].sort((a, b) => a - b))
    expect(ticks).toEqual([10_000, 15_000, 20_000, 25_000, 30_000])
  })

  it('copes with a flat range and with values that are not numbers', () => {
    expect(niceTicks(500, 500).length).toBeGreaterThan(1)
    expect(niceTicks(Number.NaN, 5)).toEqual([0, 1])
  })
})

describe('balanceAxisTicks', () => {
  it('keeps the lowest projected balance inside the axis', () => {
    // The API's lowest balance is below every plotted point.
    const ticks = balanceAxisTicks([1000, 1200, 1100], 400)
    expect(ticks[0]).toBeLessThanOrEqual(400)
    expect(ticks.at(-1)).toBeGreaterThanOrEqual(1200)
  })

  it('keeps a negative lowest balance inside the axis too', () => {
    const ticks = balanceAxisTicks([200, 300], -750)
    expect(ticks[0]).toBeLessThanOrEqual(-750)
    expect(ticks.some((tick) => Object.is(tick, -0))).toBe(false)
  })
})

describe('compactMoney', () => {
  it('writes a zero tick without a minus sign', () => {
    expect(compactMoney(-0, 'BRL')).not.toContain('-')
    expect(compactMoney(0, 'BRL')).toMatch(/R\$\s*0/)
  })
})
