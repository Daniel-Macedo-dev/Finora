import { describe, expect, it } from 'vitest'
import {
  compactSigned,
  dotRect,
  labelRect,
  labelRectsOverlap,
  pickLargestEvents,
  placeEventLabel,
  placeLowestLabel,
  shortenText,
  zeroLabelRect,
  type LabelRect,
  type Segment,
} from './chartScale'

describe('pickLargestEvents', () => {
  const ev = (description: string, amount: number) => ({ description, amount })

  it('takes the largest by absolute amount and keeps them in the order they came', () => {
    const events = [ev('A', -50), ev('B', 3000), ev('C', -4000), ev('D', 10)]
    expect(pickLargestEvents(events, 2).map((e) => e.description)).toEqual(['B', 'C'])
  })

  it('marks a repeated charge once: one description, one marker', () => {
    const events = [ev('Faxina', -100), ev('Faxina', -100), ev('Faxina', -100), ev('Aluguel', -90)]
    expect(pickLargestEvents(events, 2).map((e) => e.description)).toEqual(['Faxina', 'Aluguel'])
  })

  it('takes the largest occurrence of a description, the first one on a tie', () => {
    const first = ev('Faxina', -100)
    const picked = pickLargestEvents([first, ev('Faxina', -100), ev('Faxina', -250)], 1)
    expect(picked[0].amount).toBe(-250)
    expect(pickLargestEvents([first, ev('Faxina', -100)], 1)[0]).toBe(first)
  })

  it('returns fewer when there are fewer, and none for none', () => {
    expect(pickLargestEvents([ev('A', 1)], 2)).toHaveLength(1)
    expect(pickLargestEvents([], 2)).toEqual([])
  })

  it('ignores an amount that is not a number', () => {
    expect(pickLargestEvents([ev('A', Number.NaN), ev('B', 5)], 2).map((e) => e.description)).toEqual(['B'])
  })

  it('adds nothing up and leaves the amounts as they were', () => {
    const events = [ev('A', 1234.56), ev('B', -789.01)]
    expect(pickLargestEvents(events, 2).map((e) => e.amount)).toEqual([1234.56, -789.01])
  })
})

describe('placeLowestLabel and the date axis', () => {
  it('goes above the dot when the label under it would reach the axis', () => {
    const input = { dotX: 200, dotY: 150, labelWidth: 80, minX: 0, maxX: 500, segments: [] }
    expect(placeLowestLabel({ ...input, preferred: 'middle', maxY: 178 }).side).toBe('below')
    expect(placeLowestLabel({ ...input, preferred: 'middle', maxY: 170 }).side).toBe('above')
  })
})

describe('shortenText', () => {
  it('keeps a short text', () => {
    expect(shortenText('Aluguel', 14)).toBe('Aluguel')
  })

  it('cuts a long one to the limit with an ellipsis', () => {
    const shortened = shortenText('Aluguel do escritório', 14)
    expect([...shortened]).toHaveLength(14)
    expect(shortened.endsWith('…')).toBe(true)
  })

  it('does not leave a space before the ellipsis', () => {
    expect(shortenText('Aluguel do escritório', 8)).toBe('Aluguel…')
  })
})

describe('compactSigned', () => {
  it('writes the direction of a receipt and of a payment', () => {
    expect(compactSigned(3000, 'BRL')).toMatch(/^\+R\$\s*3\s*mil$/)
    expect(compactSigned(-3000, 'BRL')).toMatch(/^-R\$\s*3\s*mil$/)
  })

  it('prints the same exact text on every ICU version: no trailing ",0", one decimal at most', () => {
    const plain = (text: string) => text.replace(/\s/g, ' ')
    expect(plain(compactSigned(3000, 'BRL'))).toBe('+R$ 3 mil')
    expect(plain(compactSigned(8200, 'BRL'))).toBe('+R$ 8,2 mil')
    expect(plain(compactSigned(-1500, 'USD'))).toBe('-US$ 1,5 mil')
  })
})

describe('labelRectsOverlap', () => {
  const a: LabelRect = { left: 0, right: 50, top: 0, bottom: 18 }

  it('is true for rectangles that share pixels', () => {
    expect(labelRectsOverlap(a, { left: 40, right: 90, top: 5, bottom: 20 })).toBe(true)
  })

  it('is true for rectangles closer than the gap, false once the gap is kept', () => {
    expect(labelRectsOverlap(a, { left: 52, right: 90, top: 0, bottom: 18 })).toBe(true)
    expect(labelRectsOverlap(a, { left: 54, right: 90, top: 0, bottom: 18 })).toBe(false)
    expect(labelRectsOverlap(a, { left: 0, right: 50, top: 22, bottom: 40 })).toBe(false)
  })

  it('takes a wider gap when asked', () => {
    expect(labelRectsOverlap(a, { left: 54, right: 90, top: 0, bottom: 18 }, 8)).toBe(true)
  })
})

describe('zeroLabelRect', () => {
  it('sits above the zero line for an "insideBottom" position and below it for "insideTop"', () => {
    const above = zeroLabelRect('insideBottomRight', 100, 40, 300, 60)
    const below = zeroLabelRect('insideTopLeft', 100, 40, 300, 60)
    expect(above.bottom).toBeLessThan(100)
    expect(below.top).toBeGreaterThan(100)
  })

  it('hugs the right edge of the plot for a right position and the left edge for a left one', () => {
    const right = zeroLabelRect('insideBottomRight', 100, 40, 300, 60)
    const left = zeroLabelRect('insideBottomLeft', 100, 40, 300, 60)
    expect(right.right).toBeLessThanOrEqual(340)
    expect(right.right).toBeGreaterThan(300)
    expect(left.left).toBeGreaterThanOrEqual(40)
    expect(left.left).toBeLessThan(60)
  })
})

describe('placeLowestLabel next to the end label', () => {
  const base = { dotX: 200, dotY: 100, preferred: 'middle' as const, labelWidth: 120, minX: 0, maxX: 400, segments: [] }

  it('keeps its usual place, below the dot, when nothing else is there', () => {
    expect(placeLowestLabel(base)).toEqual({ side: 'below', anchor: 'middle' })
  })

  it('moves off a rectangle another label already holds', () => {
    const taken = labelRect({ x: 200, y: 100 }, 'below', 'middle', 0, 120)
    const placement = placeLowestLabel({ ...base, obstacles: [taken] })
    const rect = labelRect({ x: 200, y: 100 }, placement.side, placement.anchor, 0, 120)
    expect(labelRectsOverlap(rect, taken)).toBe(false)
  })
})

describe('placeEventLabel', () => {
  const bounds: LabelRect = { left: 0, right: 400, top: 8, bottom: 260 }
  const dot = { x: 200, y: 130 }
  const width = 100

  function place(over: { segments?: Segment[]; obstacles?: LabelRect[]; dot?: { x: number; y: number } }) {
    return placeEventLabel({
      dot: over.dot ?? dot,
      labelWidth: width,
      preferred: 'middle',
      bounds,
      segments: over.segments ?? [],
      obstacles: over.obstacles ?? [],
    })
  }

  it('puts the label above the dot, centred, when nothing is in the way', () => {
    expect(place({})).toEqual({ side: 'above', anchor: 'middle' })
  })

  it('goes below the dot when the line crosses the place above it', () => {
    const crossing: Segment[] = [{ x1: 0, y1: 110, x2: 400, y2: 110 }]
    expect(place({ segments: crossing })).toEqual({ side: 'below', anchor: 'middle' })
  })

  it('shifts to another anchor when a label already sits there', () => {
    const taken = labelRect(dot, 'above', 'middle', 0, width)
    const placement = place({ obstacles: [taken] })
    expect(placement).not.toBeNull()
    const rect = labelRect(dot, placement!.side, placement!.anchor, 0, width)
    expect(labelRectsOverlap(rect, taken)).toBe(false)
  })

  it('keeps clear of another dot', () => {
    const neighbour = dotRect({ x: 200, y: 112 }, 4)
    const placement = place({ obstacles: [neighbour] })
    expect(placement).not.toBeNull()
    const rect = labelRect(dot, placement!.side, placement!.anchor, 0, width)
    expect(labelRectsOverlap(rect, neighbour)).toBe(false)
  })

  it('stays inside the bounds: a dot at the left edge takes a start-anchored label', () => {
    expect(place({ dot: { x: 10, y: 130 } })).toEqual({ side: 'above', anchor: 'start' })
  })

  it('stays inside the bounds on the right too', () => {
    expect(place({ dot: { x: 395, y: 130 } })).toEqual({ side: 'above', anchor: 'end' })
  })

  it('does not draw above the top edge: a dot near it takes the label below', () => {
    expect(place({ dot: { x: 200, y: 20 } })?.side).toBe('below')
  })

  it('returns null when no place is clear, so the marker is left out', () => {
    const everything: LabelRect = { left: -1000, right: 1000, top: -1000, bottom: 1000 }
    expect(place({ obstacles: [everything] })).toBeNull()
  })

  it('never returns a place the line crosses', () => {
    const lines: Segment[] = [
      { x1: 0, y1: 110, x2: 400, y2: 110 },
      { x1: 0, y1: 150, x2: 400, y2: 150 },
    ]
    // Both bands are crossed and the plot has no more room: nothing is clear.
    expect(place({ segments: lines })).toBeNull()
  })
})
