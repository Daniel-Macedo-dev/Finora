import type { CSSProperties } from 'react'

export type RulerTone = 'healthy' | 'warning' | 'exceeded' | 'incomplete' | 'rate_stale'

interface BudgetRulerProps {
  /** The API's `percentUsed`; null when it withheld one, and then there is no bar. */
  percent: number | null
  /** The server's verdict in lower case; the colour of the bar, never its only cue. */
  tone: RulerTone
  /** Accessible name of the drawing. */
  label: string
}

/**
 * The thick bar along the lower edge of a tile. The length is `percentUsed` and
 * nothing else: up to 100 the whole width is the limit; past it the whole width
 * is what was spent and the limit line falls at 100 / percentUsed.
 */
export default function BudgetRuler({ percent, tone, label }: BudgetRulerProps) {
  // Words, not a bar: none of the bar's height limits apply to them.
  if (percent === null) {
    return <span className="budget-ruler-unknown">Percentual indisponível</span>
  }
  const over = percent > 100
  const limitAt = over ? (100 / percent) * 100 : 100
  return (
    <div
      className={`budget-ruler budget-tone-${tone}${over ? ' budget-ruler-past' : ''}`}
      role="img"
      aria-label={label}
      style={over ? ({ '--limit-at': `${limitAt}%` } as CSSProperties) : undefined}
    >
      {over && (
        <span className="budget-limit-word" aria-hidden="true">
          limite
        </span>
      )}
      <span className="budget-track">
        <span
          className="budget-mark"
          style={{ width: `${over ? 100 : Math.max(percent, 0)}%` }}
        />
        {over && (
          <>
            <span className="budget-excess" />
            <span className="budget-limit-line" />
          </>
        )}
      </span>
    </div>
  )
}
