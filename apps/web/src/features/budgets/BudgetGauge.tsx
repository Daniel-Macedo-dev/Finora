import type { CSSProperties } from 'react'

interface BudgetGaugeProps {
  /** What the server reports as consumed, in the budget's own currency. */
  consumed: number
  /** The limit the server reports, in the same currency. */
  limit: number
  /** The server's percentUsed; null when it could not be computed. */
  percent: number | null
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
 * Inside the limit the fill is the returned percent. Once the server reports the
 * budget as exceeded, the track stretches to the consumed amount: the fill ends
 * at the 100% mark (where the limit sits) and the hatched segment after it is
 * the overrun. Widths are the only arithmetic here, and they are ratios of two
 * figures the API already sent.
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
  const ratio = limit > 0 ? (consumed / limit) * 100 : 0
  const limitPosition = drawOverrun ? (limit / consumed) * 100 : 100
  const fillWidth = drawOverrun ? limitPosition : clamp(percent ?? ratio)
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
