/**
 * Coordinates for the small trend line beside a pair's latest rate.
 *
 * <p>This is the one place in the feature where a rate string meets `Number`, and
 * only to place a point on a 2D canvas: the result is never shown as text, never
 * compared with a rule and never turned into a difference or a percentage. The
 * digits a person reads always come from `formatRateFixed`, which stays text-only.
 */

/** A line through fewer points than this says nothing. */
export const MIN_SPARKLINE_POINTS = 3

export interface Sparkline {
  /** `x,y` pairs for an SVG polyline, oldest first. */
  points: string
  /** Where the newest point sits, for the dot that marks "now". */
  last: { x: number; y: number }
}

function round(value: number): number {
  return Math.round(value * 10) / 10
}

/**
 * Lays `rates` (oldest first) out on a `width` × `height` box with `inset` of
 * room on every side. The vertical scale is the pair's own min..max, so the line
 * shows the shape of the pair and not its size; equal values draw a level line.
 * Returns null when there are too few points or one is not a plain decimal.
 */
export function sparkline(
  rates: readonly string[],
  width: number,
  height: number,
  inset = 3,
): Sparkline | null {
  if (rates.length < MIN_SPARKLINE_POINTS) {
    return null
  }
  const values = rates.map((rate) => (/^\d+(\.\d+)?$/.test(rate) ? Number(rate) : Number.NaN))
  if (values.some((value) => !Number.isFinite(value))) {
    return null
  }
  const min = Math.min(...values)
  const max = Math.max(...values)
  const span = max - min
  const innerWidth = width - 2 * inset
  const innerHeight = height - 2 * inset
  const coordinates = values.map((value, index) => ({
    x: round(inset + (innerWidth * index) / (values.length - 1)),
    y: round(span === 0 ? height / 2 : inset + innerHeight * (1 - (value - min) / span)),
  }))
  return {
    points: coordinates.map(({ x, y }) => `${x},${y}`).join(' '),
    last: coordinates[coordinates.length - 1],
  }
}
