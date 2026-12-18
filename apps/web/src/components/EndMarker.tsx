interface EndMarkerProps {
  /** Horizontal position of the latest point, in percent of the positioned parent. */
  left: number
  /** Vertical position of the latest point, in percent of the positioned parent. */
  top: number
  /** Where the thin drop line ends, in percent from the top of the parent. */
  dropTo?: number
}

/**
 * The signature of this direction: a small ring with a thin vertical drop line
 * at the latest point of a series (the current month on the dashboard line,
 * today on the invoice's closing-to-due line). Decorative: the value it points
 * at is always printed as text next to it. The parent must be
 * `position: relative`; the coordinates are display scaling only.
 */
export default function EndMarker({ left, top, dropTo = 100 }: EndMarkerProps) {
  return (
    <>
      <span
        className="end-marker-drop"
        data-end-marker-drop=""
        aria-hidden="true"
        style={{ left: `${left}%`, top: `${top}%`, bottom: `${100 - dropTo}%` }}
      />
      <span
        className="end-marker-ring"
        data-end-marker=""
        aria-hidden="true"
        style={{ left: `${left}%`, top: `${top}%` }}
      />
    </>
  )
}
