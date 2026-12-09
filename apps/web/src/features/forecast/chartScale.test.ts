import { describe, expect, it } from 'vitest'
import {
  balanceAxisTicks,
  compactMoney,
  dateTickLabel,
  endLabelSide,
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
  it('sits at the right end, above the zero line, when the line ends below zero', () => {
    expect(zeroLabelPosition(120, -125)).toBe('insideTopRight')
  })

  it('sits at the left end when that end is the one further below zero', () => {
    expect(zeroLabelPosition(-300, -125)).toBe('insideTopLeft')
  })

  it('goes under the zero line at an end where the line is above zero', () => {
    expect(zeroLabelPosition(900, 20)).toBe('insideBottomLeft')
    expect(zeroLabelPosition(20, 900)).toBe('insideBottomRight')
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
