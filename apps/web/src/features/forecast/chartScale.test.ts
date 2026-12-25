import { describe, expect, it } from 'vitest'
import {
  balanceAxisDomain,
  balanceAxisTicks,
  compactMoney,
  dateTickLabel,
  dotRect,
  endLabelSide,
  endsAtLowest,
  estimateLabelWidth,
  fitDateTicks,
  labelBaseline,
  labelRect,
  labelRectHitsSegments,
  labelRectsOverlap,
  layoutMarkerLabels,
  niceTicks,
  placeEndLabel,
  placeLowestLabel,
  placeZeroLabel,
  stepSegments,
  toTime,
  zeroLabelPosition,
  zeroLabelRect,
  type Segment,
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

describe('endsAtLowest', () => {
  const t0 = toTime('2026-12-09')
  const t1 = toTime('2027-03-09')
  const at = (fraction: number) => t0 + Math.round((t1 - t0) * fraction)

  it('holds wherever the balance got to the lowest, when the line ends there', () => {
    for (const fraction of [0, 0.4, 0.7, 0.97, 1]) {
      for (const balance of [-124_669.36, 0, 192]) {
        expect(
          endsAtLowest({ lowestT: at(fraction), lowestBalance: balance, closingBalance: balance }),
        ).toBe(true)
      }
    }
  })

  it('does not hold for a lowest date that is not a date', () => {
    for (const closingBalance of [-50, 10]) {
      expect(endsAtLowest({ lowestT: Number.NaN, lowestBalance: -50, closingBalance })).toBe(false)
    }
  })

  it('does not hold when the closing balance is another', () => {
    for (const lowestT of [at(0.9), t1]) {
      expect(
        endsAtLowest({ lowestT, lowestBalance: -131_169.36, closingBalance: -124_669.36 }),
      ).toBe(false)
    }
  })
})

describe('stepSegments', () => {
  it('turns pixel points into a horizontal run and a vertical step for each change', () => {
    expect(
      stepSegments([
        { x: 10, y: 50 },
        { x: 40, y: 80 },
        { x: 70, y: 60 },
      ]),
    ).toEqual([
      { x1: 10, y1: 50, x2: 40, y2: 50 },
      { x1: 40, y1: 50, x2: 40, y2: 80 },
      { x1: 40, y1: 80, x2: 70, y2: 80 },
      { x1: 70, y1: 80, x2: 70, y2: 60 },
    ])
  })

  it('draws no vertical when the level does not change, and nothing for one point', () => {
    expect(
      stepSegments([
        { x: 0, y: 5 },
        { x: 9, y: 5 },
      ]),
    ).toEqual([{ x1: 0, y1: 5, x2: 9, y2: 5 }])
    expect(stepSegments([{ x: 0, y: 5 }])).toEqual([])
  })
})

describe('labelRectHitsSegments', () => {
  // Text rectangle 100..200 x 50..70; the check keeps a few pixels of air around it.
  const rect = { left: 100, right: 200, top: 50, bottom: 70 }

  it('hits a vertical or a horizontal run that crosses the rectangle', () => {
    expect(labelRectHitsSegments(rect, [{ x1: 150, y1: 0, x2: 150, y2: 60 }])).toBe(true)
    expect(labelRectHitsSegments(rect, [{ x1: 0, y1: 60, x2: 120, y2: 60 }])).toBe(true)
  })

  it('hits a segment inside the air gap around the rectangle', () => {
    expect(labelRectHitsSegments(rect, [{ x1: 203, y1: 0, x2: 203, y2: 100 }])).toBe(true)
    expect(labelRectHitsSegments(rect, [{ x1: 0, y1: 47, x2: 300, y2: 47 }])).toBe(true)
  })

  it('does not hit a segment that stays outside, or only touches the edge of the air gap', () => {
    expect(labelRectHitsSegments(rect, [{ x1: 204, y1: 0, x2: 204, y2: 100 }])).toBe(false)
    expect(labelRectHitsSegments(rect, [{ x1: 0, y1: 46, x2: 300, y2: 46 }])).toBe(false)
    expect(labelRectHitsSegments(rect, [{ x1: 150, y1: 0, x2: 150, y2: 40 }])).toBe(false)
    expect(labelRectHitsSegments(rect, [])).toBe(false)
  })
})

describe('placeEndLabel', () => {
  const labelWidth = estimateLabelWidth('-R$ 124.669,36')
  const hits = (
    placed: { side: 'above' | 'below'; anchor: 'start' | 'end'; dx: number },
    dot: { x: number; y: number },
    segments: Segment[],
  ) =>
    labelRectHitsSegments(
      labelRect(dot, placed.side, placed.anchor, placed.dx, labelWidth),
      segments,
    )

  it('estimates the width from the character count', () => {
    expect(labelWidth).toBe(14 * 7)
  })

  // The F7 shape: a long flat run, a drop at x=290, a small rise at x=340, the end
  // dot at x=365 (y 211) and a label above it. Left of the drop the label would be
  // struck through by the flat run; the clear place is under the line, left of the drop.
  const endX = 365
  const endY = 211
  const f7: Segment[] = [
    { x1: 60, y1: 189, x2: 290, y2: 189 },
    { x1: 290, y1: 189, x2: 290, y2: 230 },
    { x1: 290, y1: 230, x2: 340, y2: 230 },
    { x1: 340, y1: 230, x2: 340, y2: 211 },
    { x1: 340, y1: 211, x2: 365, y2: 211 },
  ]
  const f7Input = {
    endX,
    endY,
    side: 'above' as const,
    labelWidth,
    plotWidth: 305,
    rightRoom: 8,
    segments: f7,
  }

  it('F7: every position above the dot collides, so the label goes to the other side of the dot', () => {
    const dot = { x: endX, y: endY }
    // Default (anchored at the dot): the drop at x=290 crosses its span.
    expect(hits({ side: 'above', anchor: 'end', dx: 0 }, dot, f7)).toBe(true)
    // Right of the drop: no room beyond the end dot.
    expect(290 + 4 + labelWidth).toBeGreaterThan(endX + 8)
    // Left of the drop: the flat run at y=189 strikes the label through.
    expect(hits({ side: 'above', anchor: 'end', dx: 286 - endX }, dot, f7)).toBe(true)

    const placed = placeEndLabel(f7Input)!
    expect(placed.side).toBe('below')
    expect(hits(placed, dot, f7)).toBe(false)
    expect(placed).toEqual({ side: 'below', anchor: 'end', dx: 286 - endX })
  })

  it('keeps the preferred side when a position on it is clear', () => {
    const placed = placeEndLabel({ ...f7Input, side: 'below' })!
    expect(placed.side).toBe('below')
    expect(hits(placed, { x: endX, y: endY }, f7)).toBe(false)
  })

  it('has no place when every position collides; a label that must be written stays at the dot', () => {
    // Two long runs, one in each label band: nothing is clear anywhere.
    const blocked: Segment[] = [
      { x1: 0, y1: endY - 19, x2: endX + 20, y2: endY - 19 },
      { x1: 0, y1: endY + 19, x2: endX + 20, y2: endY + 19 },
      { x1: 290, y1: endY - 40, x2: 290, y2: endY + 40 },
    ]
    for (const side of ['above', 'below'] as const) {
      expect(placeEndLabel({ ...f7Input, side, segments: blocked })).toBeNull()
      expect(placeEndLabel({ ...f7Input, side, segments: blocked, keep: true })).toEqual({
        side,
        anchor: 'end',
        dx: 0,
      })
    }
  })

  it('does not go further from the dot than one label width', () => {
    // A step 150px before the end: left of it is clear, but reads as another point.
    const segments: Segment[] = [
      { x1: endX - 150, y1: endY - 40, x2: endX - 150, y2: endY + 40 },
      { x1: endX - 150, y1: endY - 19, x2: endX - 20, y2: endY - 19 },
      { x1: endX - 150, y1: endY + 19, x2: endX - 20, y2: endY + 19 },
      { x1: endX - 20, y1: endY - 40, x2: endX - 20, y2: endY + 40 },
    ]
    const short = estimateLabelWidth('R$ 236,00')
    expect(placeEndLabel({ ...f7Input, labelWidth: short, segments })).toBeNull()
  })

  it('judges the padded label where it is drawn, so the step into the dot leaves it free', () => {
    const segments: Segment[] = [{ x1: endX, y1: endY - 60, x2: endX, y2: endY }]
    expect(placeEndLabel({ ...f7Input, segments, pad: 8 })).toEqual({ side: 'above', anchor: 'end', dx: 0 })
  })

  it('does not move the label on a wide plot with nothing in the way', () => {
    const segments: Segment[] = [
      { x1: 100, y1: 100, x2: 760, y2: 100 },
      { x1: 760, y1: 100, x2: 760, y2: 160 },
      { x1: 760, y1: 160, x2: 900, y2: 160 },
    ]
    expect(
      placeEndLabel({
        endX: 900,
        endY: 160,
        side: 'below',
        labelWidth,
        plotWidth: 860,
        rightRoom: 24,
        segments,
      }),
    ).toEqual({ side: 'below', anchor: 'end', dx: 0 })
  })

  it('does not move the label when the previous step is far to the left', () => {
    const segments: Segment[] = [
      { x1: 20, y1: 40, x2: 120, y2: 40 },
      { x1: 120, y1: 40, x2: 120, y2: 140 },
      { x1: 120, y1: 140, x2: 300, y2: 140 },
    ]
    expect(
      placeEndLabel({
        endX: 300,
        endY: 140,
        side: 'above',
        labelWidth,
        plotWidth: 280,
        rightRoom: 8,
        segments,
      }),
    ).toEqual({ side: 'above', anchor: 'end', dx: 0 })
  })

  it('does not treat the run that ends at the end dot as an obstacle', () => {
    const segments: Segment[] = [{ x1: 100, y1: 100, x2: 300, y2: 100 }]
    expect(
      placeEndLabel({
        endX: 300,
        endY: 100,
        side: 'above',
        labelWidth,
        plotWidth: 280,
        rightRoom: 8,
        segments,
      }),
    ).toEqual({ side: 'above', anchor: 'end', dx: 0 })
  })

  it('goes to the right of the previous step when the margin has room for it', () => {
    // The drop at x=270 crosses the span of a short label; its right side is free.
    const segments: Segment[] = [
      { x1: 100, y1: 60, x2: 270, y2: 60 },
      { x1: 270, y1: 60, x2: 270, y2: 140 },
      { x1: 270, y1: 140, x2: 300, y2: 140 },
      { x1: 300, y1: 140, x2: 300, y2: 100 },
    ]
    const width = estimateLabelWidth('R$ 1,00')
    const placed = placeEndLabel({
      endX: 300,
      endY: 100,
      side: 'above',
      labelWidth: width,
      plotWidth: 280,
      rightRoom: 24,
      segments,
    })
    expect(placed).toEqual({ side: 'above', anchor: 'start', dx: 270 + 4 - 300 })
    expect(
      labelRectHitsSegments(labelRect({ x: 300, y: 100 }, 'above', 'start', placed!.dx, width), segments),
    ).toBe(false)
  })

  it('goes to the left of the previous step when the right side has no room, inside the plot', () => {
    const segments: Segment[] = [
      { x1: 100, y1: 60, x2: 270, y2: 60 },
      { x1: 270, y1: 60, x2: 270, y2: 140 },
      { x1: 270, y1: 140, x2: 300, y2: 140 },
      { x1: 300, y1: 140, x2: 300, y2: 100 },
    ]
    const placed = placeEndLabel({
      endX: 300,
      endY: 100,
      side: 'above',
      labelWidth,
      plotWidth: 280,
      rightRoom: 8,
      segments,
    })
    expect(placed).toEqual({ side: 'above', anchor: 'end', dx: 270 - 4 - 300 })
    expect(300 + placed!.dx - labelWidth).toBeGreaterThanOrEqual(300 - 280)
  })

  it('does not go left of the plot', () => {
    const segments: Segment[] = [{ x1: 270, y1: 60, x2: 270, y2: 140 }]
    const placed = placeEndLabel({
      endX: 300,
      endY: 100,
      side: 'above',
      labelWidth,
      plotWidth: 120,
      rightRoom: 8,
      segments,
    })
    // Left of the step does not fit inside the plot and right of it has no room:
    // with the step crossing both sides, there is no place for it.
    expect(placed).toBeNull()
  })
})

describe('placeZeroLabel with no free corner', () => {
  // A run of the balance just above and just under the zero line: every corner touches the line.
  const input = {
    preferred: 'insideBottomLeft' as const,
    zeroY: 100,
    plotLeft: 40,
    plotWidth: 400,
    width: 70,
    maxY: 200,
    segments: [
      { x1: 0, y1: 88, x2: 500, y2: 88 },
      { x1: 0, y1: 112, x2: 500, y2: 112 },
    ],
  }

  it('clears a dot on the first or the last day at its painted size, without leaving the corner', () => {
    // The "Menor" dot is 6px in radius and its outline paints 1px more.
    for (const [preferred, x] of [
      ['insideBottomLeft', 40],
      ['insideBottomRight', 440],
    ] as const) {
      const corner = { ...input, preferred, segments: [], dots: [dotRect({ x, y: 96 }, 6)] }
      expect(placeZeroLabel(corner)).toBe(preferred)
      const rect = zeroLabelRect(preferred, 100, 40, 400, 70)
      expect(labelRectsOverlap(rect, dotRect({ x, y: 96 }, 7), 0)).toBe(false)
    }
  })

  it('takes a corner clear of the dots rather than stay over one', () => {
    const dots = [dotRect({ x: 60, y: 90 }, 6)]
    expect(placeZeroLabel({ ...input, dots })).toBe('insideBottomRight')
  })

  it('keeps off the dots and the axis', () => {
    const dots = [dotRect({ x: 60, y: 90 }, 6), dotRect({ x: 420, y: 90 }, 5)]
    // Above the line both ends hold a dot; under it, the axis is too close.
    expect(placeZeroLabel({ ...input, dots })).toBe('insideTopLeft')
    expect(placeZeroLabel({ ...input, dots, maxY: 110 })).toBe('insideBottomLeft')
  })

  it('keeps off another label while a corner allows it', () => {
    const labels = [{ left: 45, right: 160, top: 75, bottom: 95 }]
    expect(placeZeroLabel({ ...input, dots: [], labels })).toBe('insideBottomRight')
  })
})

describe('layoutMarkerLabels, "Saldo zero" and the closing value', () => {
  // The line runs just above the end dot's level, so the only place for the value
  // is under the dot, where "Saldo zero" would be written by preference.
  const run: Segment = { x1: 0, y1: 132, x2: 430, y2: 132 }
  const input = {
    plotLeft: 40,
    plotWidth: 400,
    maxY: 300,
    rightRoom: 8,
    segments: [run],
    end: { dot: { x: 440, y: 150 }, radius: 5, labelWidth: 70, side: 'below' as const, isLowest: false },
    low: null,
    zero: { preferred: 'insideTopRight' as const, zeroY: 150, width: 70 },
  }

  it('moves "Saldo zero" to another corner of its line to make room for the value', () => {
    expect(layoutMarkerLabels(input)).toEqual({
      zero: 'insideTopLeft',
      low: null,
      end: { side: 'below', anchor: 'end', dx: 0 },
    })
  })

  it('leaves the value out, and "Saldo zero" where it was, when no corner helps', () => {
    const segments = [run, { x1: 0, y1: 165, x2: 130, y2: 165 }]
    expect(layoutMarkerLabels({ ...input, segments })).toEqual({ zero: 'insideTopRight', low: null, end: null })
  })
})

describe('placeLowestLabel', () => {
  const labelWidth = estimateLabelWidth('Menor -R$ 131.169,36')
  const base = { dotX: 200, dotY: 150, labelWidth, minX: 0, maxX: 500 }

  it('keeps the placement below the dot, at the anchor of its position, when it is clear', () => {
    expect(placeLowestLabel({ ...base, preferred: 'middle', segments: [] })).toEqual({
      side: 'below',
      anchor: 'middle',
    })
  })

  it('tries the other anchors before the other side of the dot', () => {
    // A step under the dot, right of it: the middle and start spans cross it.
    const segments: Segment[] = [{ x1: 230, y1: 150, x2: 230, y2: 180 }]
    expect(placeLowestLabel({ ...base, preferred: 'middle', segments })).toEqual({
      side: 'below',
      anchor: 'end',
    })
  })

  it('goes above the dot when nothing below is clear', () => {
    const segments: Segment[] = [{ x1: 0, y1: 169, x2: 500, y2: 169 }]
    expect(placeLowestLabel({ ...base, preferred: 'start', segments })).toEqual({
      side: 'above',
      anchor: 'start',
    })
  })

  it('skips anchors that would leave the plot', () => {
    const segments: Segment[] = [{ x1: 230, y1: 150, x2: 230, y2: 180 }]
    // Below the dot only the end anchor is clear, and it needs room left of x=200;
    // the middle one would also start left of x=150. Above, the start anchor fits.
    expect(placeLowestLabel({ ...base, minX: 150, preferred: 'middle', segments })).toEqual({
      side: 'above',
      anchor: 'start',
    })
  })

  it('keeps the current placement when nothing is clear', () => {
    const segments: Segment[] = [
      { x1: 0, y1: 169, x2: 500, y2: 169 },
      { x1: 0, y1: 131, x2: 500, y2: 131 },
    ]
    expect(placeLowestLabel({ ...base, preferred: 'end', segments })).toEqual({
      side: 'below',
      anchor: 'end',
    })
  })
})

describe('labels follow the text size', () => {
  it('keeps the 16px geometry and doubles it with the text', () => {
    expect(estimateLabelWidth('abcd')).toBe(28)
    expect(estimateLabelWidth('abcd', 2)).toBe(56)
    expect([labelBaseline('above'), labelBaseline('below')]).toEqual([-14, 24])
    expect([labelBaseline('above', 2), labelBaseline('below', 2)]).toEqual([-18, 38])
    const dot = { x: 100, y: 100 }
    expect(labelRect(dot, 'above', 'start', 0, 10)).toMatchObject({ top: 72, bottom: 90 })
    expect(labelRect(dot, 'above', 'start', 0, 10, 2)).toMatchObject({ top: 54, bottom: 90 })
    expect(labelRect(dot, 'below', 'start', 0, 10, 2)).toMatchObject({ top: 110, bottom: 146 })
  })
})

describe('fitDateTicks', () => {
  const widths = [84, 84, 84, 84, 84]
  const kept = (ticks: ReturnType<typeof fitDateTicks>) => ticks.map((tick) => tick.index)

  it('writes every date while they fit side by side', () => {
    expect(kept(fitDateTicks([0, 150, 300, 450, 600], widths, 0))).toEqual([0, 1, 2, 3, 4])
  })

  it('writes fewer, always the first and the last day', () => {
    expect(kept(fitDateTicks([0, 80, 160, 240, 320], widths, 0))).toEqual([0, 2, 4])
    expect(kept(fitDateTicks([0, 50, 100, 150, 200], widths, 0))).toEqual([0, 4])
  })

  it('moves the first date left, under the value axis, when the plot holds only one', () => {
    expect(fitDateTicks([120, 152, 184, 216, 248], widths, 0)).toEqual([
      { index: 0, x: 72, anchor: 'start' },
      { index: 4, x: 248, anchor: 'end' },
    ])
  })

  it('writes only the last day when there is no room for two anywhere', () => {
    expect(fitDateTicks([40, 60, 80, 100, 120], widths, 0)).toEqual([{ index: 4, x: 120, anchor: 'end' }])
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

describe('balanceAxisDomain', () => {
  it('ends at the ticks when the lowest balance already has room for its label', () => {
    expect(balanceAxisDomain([15_000, 20_000, 35_000], 19_676)).toEqual([15_000, 35_000])
  })

  it('reaches just far enough under a lowest balance close to the bottom', () => {
    const [bottom, top] = balanceAxisDomain([-20_000, 0, 20_000, 40_000], -11_973)
    expect(top).toBe(40_000)
    expect((-11_973 - bottom) / (top - bottom)).toBeCloseTo(0.22, 5)
  })

  it('goes under zero for a lowest balance that is positive but next to it', () => {
    for (const lowest of [0, 50, 300]) {
      const [bottom, top] = balanceAxisDomain([0, 1000, 2000], lowest)
      expect(top).toBe(2000)
      expect(bottom).toBeLessThan(0)
      expect((lowest - bottom) / (top - bottom)).toBeCloseTo(0.22, 5)
    }
  })
})

describe('compactMoney', () => {
  it('writes a zero tick without a minus sign', () => {
    expect(compactMoney(-0, 'BRL')).not.toContain('-')
    expect(compactMoney(0, 'BRL')).toMatch(/R\$\s*0/)
  })
})
