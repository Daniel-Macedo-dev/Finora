import type { CSSProperties } from 'react'
import { Marco } from './signature'

interface EndMarkerProps {
  /** Horizontal position of the latest point, in percent of the positioned parent. */
  left: number
  /** Vertical position of the latest point, in percent of the positioned parent. */
  top: number
  /** Where the thin drop line ends, in percent from the top of the parent. */
  dropTo?: number
  /** Delay of the settle and of the stem ("340ms"), so a chart can sequence them. */
  delay?: string
  /** A dashed stem is the drop line of a timeline; the solid one is the quiet default. */
  stem?: 'solid' | 'dashed'
  /** The datum's drawing: the open ring (variant A) or the solid core (variant B). */
  kind?: 'ring' | 'core'
}

/**
 * The Marco at the latest point of a series (the current month on the dashboard
 * line, today on the invoice's closing-to-due line) with its thin drop stem.
 * Decorative: the value it points at is always printed as text next to it. The
 * parent must be `position: relative`; the coordinates are display scaling only.
 */
export default function EndMarker({
  left,
  top,
  dropTo = 100,
  delay,
  stem = 'solid',
  kind = 'ring',
}: EndMarkerProps) {
  const timing = delay ? { '--marco-delay': delay, '--stem-delay': delay } : {}
  return (
    <>
      <span
        className="marco-stem"
        data-end-marker-drop=""
        data-draw=""
        data-variant={stem}
        aria-hidden="true"
        style={
          {
            left: `${left}%`,
            top: `${top}%`,
            bottom: `${100 - dropTo}%`,
            ...timing,
          } as CSSProperties
        }
      />
      <span data-end-marker="" aria-hidden="true">
        <Marco
          size="md"
          kind={kind}
          settle
          delay={delay}
          className="marco-at"
          style={{ left: `${left}%`, top: `${top}%` }}
        />
      </span>
    </>
  )
}
