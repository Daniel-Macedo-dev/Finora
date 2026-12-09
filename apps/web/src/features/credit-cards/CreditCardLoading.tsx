import type { ReactNode } from 'react'
import '../../components/states.css'

/**
 * Loading placeholders shaped like the pages they stand for. They reuse the
 * shared skeleton blocks and loading lines (components/states.css); only the
 * arrangement is this feature's: a grid of card tiles, and a limit line above
 * ruled rows. Each is one status region, announced once.
 */

function Status({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={className} role="status" aria-live="polite">
      <span className="visually-hidden">Carregando…</span>
      {children}
    </div>
  )
}

function SkeletonRows({ count }: { count: number }) {
  return (
    <div className="loading-rows" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="loading-row">
          <div className="loading-row-text">
            <span className="skeleton loading-line loading-line-wide" />
            <span className="skeleton loading-line loading-line-narrow" />
          </div>
          <span className="skeleton loading-line loading-value" />
        </div>
      ))}
    </div>
  )
}

/** The card list: tiles in the same grid as the real ones. */
export function CardTilesLoading({ count = 3 }: { count?: number }) {
  return (
    <Status className="cc-grid">
      {Array.from({ length: count }, (_, index) => (
        <div key={index} className="cc-tile-skeleton" aria-hidden="true">
          <span className="skeleton loading-line loading-line-wide" />
          <span className="skeleton loading-figure" />
          <span className="skeleton cc-bar-skeleton" />
          <span className="skeleton loading-line loading-line-narrow" />
        </div>
      ))}
    </Status>
  )
}

/** A card or an invoice: the headline figures, then ruled rows. */
export function CardPageLoading({ rows = 4 }: { rows?: number }) {
  return (
    <Status className="cc-page-loading">
      <div className="cc-page-loading-figures" aria-hidden="true">
        <span className="skeleton loading-line loading-line-narrow" />
        <span className="skeleton loading-figure" />
        <span className="skeleton cc-bar-skeleton" />
      </div>
      <SkeletonRows count={rows} />
    </Status>
  )
}
