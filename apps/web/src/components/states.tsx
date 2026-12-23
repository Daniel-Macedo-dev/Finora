import type { ReactNode } from 'react'
import { CircleAlert, CircleCheck } from 'lucide-react'
import { ApiError, NetworkError, UnconfirmedSaveError } from '../lib/api'
import { QueueRejectedError } from '../offline/outbox/queue'
import { LocalRecordError } from '../offline/outbox/useOutbox'
import './states.css'

interface EmptyStateProps {
  /** An invitation sentence ("Registre sua primeira transação"), not a label. */
  title: string
  description?: string
  /** The button or link that does what the title invites. */
  action?: ReactNode
}

/** Nothing here yet: one sentence that invites an action, and the action. */
export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div className="state-box state-empty" role="status">
      {/* A chart with nothing to plot: a flat line. */}
      <svg className="state-empty-line" viewBox="0 0 320 24" preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" y1="12" x2="320" y2="12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      </svg>
      <h2 className="state-title">{title}</h2>
      {description && <p className="state-description">{description}</p>}
      {action && <div className="state-action">{action}</div>}
    </div>
  )
}

interface ErrorStateProps {
  error: unknown
  onRetry?: () => void
  /** What the person can do about it. Defaults to a generic next step. */
  hint?: string
}

export function errorMessage(error: unknown): string {
  if (error instanceof NetworkError) {
    return error.message
  }
  if (error instanceof ApiError) {
    return error.message
  }
  // Refusals made on this device already say what to do.
  if (error instanceof QueueRejectedError || error instanceof LocalRecordError) {
    return error.message
  }
  return 'Ocorreu um erro inesperado.'
}

/**
 * A write that failed, told where its form is no longer on screen. Only a known
 * failure may claim one (`failed`); a lost answer just names the record.
 */
export function writeFailure(failed: string, record: string, error: unknown, message = errorMessage(error)) {
  return `${error instanceof UnconfirmedSaveError ? record : failed}: ${message}`
}

/** What happened (negative ink + icon), how to fix it, and a way to retry. */
export function ErrorState({
  error,
  onRetry,
  // With no answer, the sentence and the button already say to try again.
  hint = error instanceof NetworkError ? undefined : 'Tente novamente.',
}: ErrorStateProps) {
  return (
    <div className="state-box state-error" role="alert">
      <CircleAlert className="state-icon" aria-hidden="true" />
      <div className="state-body">
        <h2 className="state-title">Não foi possível carregar os dados</h2>
        <p className="state-description">{errorMessage(error)}</p>
        {hint && <p className="state-hint">{hint}</p>}
        {onRetry && (
          <div className="state-action">
            <button type="button" className="btn btn-secondary" onClick={onRetry}>
              Tentar novamente
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

interface SuccessStateProps {
  /** Confirmation in the same verb as the button that caused it ("Transação salva"). */
  title: string
  description?: string
  action?: ReactNode
}

export function SuccessState({ title, description, action }: SuccessStateProps) {
  return (
    <div className="state-box state-success" role="status">
      <CircleCheck className="state-icon" aria-hidden="true" />
      <div className="state-body">
        <h2 className="state-title">{title}</h2>
        {description && <p className="state-description">{description}</p>}
        {action && <div className="state-action">{action}</div>}
      </div>
    </div>
  )
}

interface LoadingProps {
  /** Number of blocks (cards), rows (rows, table) or stats. */
  count?: number
  /** Height of one block in pixels. Used by the `cards` variant only. */
  height?: number
  /**
   * Shape of the placeholder. `cards` is a stack of blocks, `rows` is a list of
   * description + value rows, `stat` is a label + figure + caption, `table` is
   * a header line followed by rows.
   */
  variant?: 'cards' | 'rows' | 'stat' | 'table'
}

function SkeletonRow() {
  return (
    <div className="loading-row">
      <div className="loading-row-text">
        <span className="skeleton loading-line loading-line-wide" />
        <span className="skeleton loading-line loading-line-narrow" />
      </div>
      <span className="skeleton loading-line loading-value" />
    </div>
  )
}

export function LoadingCards({ count = 3, height = 120, variant = 'cards' }: LoadingProps) {
  return (
    <div className={`loading-${variant}`} role="status" aria-live="polite">
      <span className="visually-hidden">Carregando…</span>
      {variant === 'cards' &&
        Array.from({ length: count }, (_, index) => (
          <div key={index} className="skeleton" style={{ height }} aria-hidden="true" />
        ))}
      {variant === 'rows' &&
        Array.from({ length: count }, (_, index) => (
          <div key={index} aria-hidden="true">
            <SkeletonRow />
          </div>
        ))}
      {variant === 'stat' &&
        Array.from({ length: count }, (_, index) => (
          <div key={index} className="loading-stat-item" aria-hidden="true">
            <span className="skeleton loading-line loading-line-narrow" />
            <span className="skeleton loading-figure" />
            <span className="skeleton loading-line loading-line-wide" />
          </div>
        ))}
      {variant === 'table' && (
        <>
          <span className="skeleton loading-line loading-table-head" aria-hidden="true" />
          {Array.from({ length: count }, (_, index) => (
            <div key={index} aria-hidden="true">
              <SkeletonRow />
            </div>
          ))}
        </>
      )}
    </div>
  )
}
