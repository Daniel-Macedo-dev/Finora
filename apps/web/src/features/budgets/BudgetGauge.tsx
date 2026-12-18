import type { CSSProperties } from 'react'

interface BudgetGaugeProps {
  /** What the server reports as consumed, in the budget's own currency. */
  consumed: number
  /** The limit the server reports, in the same currency. */
  limit: number
  /** The server's percentUsed. Never null here: with none, draw `BudgetGaugeUnknown`. */
  percent: number
  /** Fill tone, one of the server statuses in lower case ("healthy", "exceeded"…). */
  tone: string
  /**
   * The server called this exceeded, so the part beyond the limit is drawn and
   * the bar is stretched to hold it. Only a drawing decision: the verdict, the
   * percentage and the amounts are all read from the response.
   */
  overrun: boolean
  /** The total bar always carries the 100% mark; a row only when it is exceeded. */
  alwaysMark?: boolean
  size: 'row' | 'total'
  /** Accessible name of the bar: it says what the drawing says. */
  label: string
}

const clamp = (value: number) => Math.min(Math.max(value, 0), 100)

/**
 * A budget bar with an optional 100% mark and overrun segment.
 *
 * Inside the limit the fill is the returned percent, and only that: when the
 * server sent none there is no bar at all (see `BudgetGaugeUnknown`), never a
 * width worked out here from the amounts. Once the server reports the budget as
 * exceeded, the track stretches to the consumed amount: the fill ends at the
 * 100% mark (where the limit sits) and the hatched segment after it is the
 * overrun. The only arithmetic is where that mark sits on the stretched track.
 */
export default function BudgetGauge({
  consumed,
  limit,
  percent,
  tone,
  overrun,
  alwaysMark = false,
  size,
  label,
}: BudgetGaugeProps) {
  const drawOverrun = overrun && limit > 0 && consumed > limit
  const limitPosition = drawOverrun ? (limit / consumed) * 100 : 100
  const fillWidth = drawOverrun ? limitPosition : clamp(percent)
  const showMark = drawOverrun || alwaysMark

  return (
    <div
      className={`budget-gauge budget-gauge-${size}${showMark ? ' budget-gauge-marked' : ''}`}
      style={{ '--mark': `${limitPosition}%` } as CSSProperties}
    >
      <div className="budget-track" role="img" aria-label={label}>
        <div
          className={`budget-fill budget-fill-${tone}${drawOverrun ? ' budget-fill-cut' : ''}`}
          style={{ width: `${fillWidth}%` }}
        />
        {drawOverrun && (
          <div className="budget-overrun" style={{ width: `${100 - limitPosition}%` }} />
        )}
      </div>
      {showMark && <span className="budget-mark" aria-hidden="true" />}
      {showMark && size === 'total' && (
        <span className="budget-mark-label" aria-hidden="true">
          100% do limite
        </span>
      )}
    </div>
  )
}

interface BudgetGaugeUnknownProps {
  size: 'row' | 'total'
  /**
   * Accessible name when nothing else on screen says the percentage is missing.
   * A row already says it in words under the bar, so it leaves this out and the
   * track stays decorative.
   */
  label?: string
  /** Keeps the 100% mark, as on the month's bar. */
  alwaysMark?: boolean
}

/**
 * The bar for a percentage the server withheld (INCOMPLETE, RATE_STALE): a
 * dashed, empty track. No fill, no tone and no overrun, because any of them
 * would be a verdict the API did not give. The 100% mark may stay: it is where
 * the limit sits, not a reading.
 */
export function BudgetGaugeUnknown({ size, label, alwaysMark = false }: BudgetGaugeUnknownProps) {
  return (
    <div
      className={`budget-gauge budget-gauge-${size}${alwaysMark ? ' budget-gauge-marked' : ''}`}
      style={{ '--mark': '100%' } as CSSProperties}
    >
      <div
        className="budget-track budget-track-unknown"
        {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      />
      {alwaysMark && <span className="budget-mark" aria-hidden="true" />}
      {alwaysMark && size === 'total' && (
        <span className="budget-mark-label" aria-hidden="true">
          100% do limite
        </span>
      )}
    </div>
  )
}
