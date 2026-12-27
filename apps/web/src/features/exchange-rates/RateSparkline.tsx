import { formatDate } from '../../lib/format'
import { sparkline } from './sparkline'

const WIDTH = 160
const HEIGHT = 28

/**
 * The trend of a pair's loaded rates as a small line, with the first and last
 * date it covers under it. The line is decorative: the figures beside it carry
 * the information, so it is hidden from assistive technology. With too few
 * points there is neither.
 */
export default function RateSparkline({
  rates,
  from,
  to,
}: {
  rates: readonly string[]
  /** ISO days of the oldest and the newest point. */
  from: string
  to: string
}) {
  const line = sparkline(rates, WIDTH, HEIGHT)
  if (!line) {
    return null
  }
  return (
    <span className="flex w-40 flex-col gap-1">
      <svg
        className="fx-spark"
        width={WIDTH}
        height={HEIGHT}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        aria-hidden="true"
        focusable="false"
      >
        <polyline className="fx-spark-line" points={line.points} />
        <circle className="fx-spark-dot" cx={line.last.x} cy={line.last.y} r={2.5} />
      </svg>
      <span className="flex justify-between gap-2 text-xs text-muted-foreground tabular-nums">
        <span>{formatDate(from)}</span>
        <span>{formatDate(to)}</span>
      </span>
    </span>
  )
}
