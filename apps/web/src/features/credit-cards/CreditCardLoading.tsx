import type { ReactNode } from 'react'
import '../../components/states.css'

/**
 * Loading placeholders shaped like the pages they stand for. They reuse the
 * shared skeleton blocks and loading lines (components/states.css); only the
 * arrangement is this feature's: the card list's lead and queue, and a limit line
 * above ruled rows. Each is one status region, announced once.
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

function SkeletonTitle() {
  return (
    <div className="cl-loading-title">
      <span className="skeleton loading-line" />
    </div>
  )
}

/** The card list: its two titles, the invoice to pay and the queue beside it. */
export function CardTilesLoading() {
  return (
    <Status className="cl-board">
      <div className="cl-layout" data-split="true" aria-hidden="true">
        <div>
          <SkeletonTitle />
          <div className="cl-loading-box cl-loading-lead">
            <span className="skeleton loading-line loading-line-wide" />
            <span className="skeleton loading-figure" />
            <span className="skeleton cc-bar-skeleton" />
          </div>
        </div>
        <div>
          <SkeletonTitle />
          <div className="cl-loading-box cl-loading-queue">
            <SkeletonRows count={3} />
          </div>
        </div>
      </div>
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
