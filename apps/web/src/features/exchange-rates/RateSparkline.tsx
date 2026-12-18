import { sparkline } from './sparkline'

const WIDTH = 72
const HEIGHT = 28

/**
 * The trend of a pair's loaded rates as a small line. Decorative: the figures
 * beside it carry the information, so it is hidden from assistive technology.
 */
export default function RateSparkline({ rates }: { rates: readonly string[] }) {
  const line = sparkline(rates, WIDTH, HEIGHT)
  if (!line) {
    return null
  }
  return (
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
  )
}
