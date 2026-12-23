/** Where the shared axis ends, in percent of the limit. The limit line sits at 100. */
const AXIS_END = 150

export type RulerTone = 'healthy' | 'warning' | 'exceeded' | 'incomplete' | 'rate_stale'

interface BudgetRulerProps {
  /** The API's `percentUsed`; null when it withheld one, and then there is no mark. */
  percent: number | null
  /** The server's verdict in lower case; the colour of the mark, never its only cue. */
  tone: RulerTone
  /** Accessible name of the drawing. */
  label: string
}

/**
 * One thin mark on the axis every row shares, so lengths compare from row to
 * row. The length is `percentUsed` and nothing else; past the end of the axis
 * the mark stops with "»" and the figures beside it say by how much. The limit
 * line is drawn by the row, not here, so it can run through the whole table.
 */
export default function BudgetRuler({ percent, tone, label }: BudgetRulerProps) {
  if (percent === null) {
    return (
      <span className="budget-ruler">
        <span className="budget-ruler-unknown">Percentual indisponível</span>
      </span>
    )
  }
  const length = (Math.min(Math.max(percent, 0), AXIS_END) / AXIS_END) * 100
  return (
    <span className="budget-ruler">
      <span className={`budget-axis budget-tone-${tone}`} role="img" aria-label={label}>
        <span className="budget-mark" style={{ width: `${length}%` }} />
        {percent > AXIS_END && (
          <span className="budget-beyond" aria-hidden="true">
            »
          </span>
        )}
      </span>
    </span>
  )
}
