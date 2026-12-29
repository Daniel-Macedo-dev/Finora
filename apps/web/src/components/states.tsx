import type { ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'
import { ApiError, NetworkError, UnconfirmedSaveError } from '../lib/api'
import { QueueRejectedError } from '../offline/outbox/queue'
import { LocalRecordError } from '../offline/outbox/useOutbox'
import { WRAPS } from './buttonClasses'
import { Alert, AlertDescription, AlertTitle } from './ui/alert'
import { Button } from './ui/button'
import { EmptyContent, EmptyDescription } from './ui/empty'
import { Skeleton } from './ui/skeleton'
import './states.css'

interface EmptyStateProps {
  /** An invitation sentence ("Registre sua primeira transação"), not a label. */
  title: string
  description?: string
  /** The button or link that does what the title invites. */
  action?: ReactNode
}

/**
 * Nothing here yet: one sentence that invites an action, and the action. It is
 * the kit's empty state, except for padding, edge, corner and surface: page
 * sheets set those, so they stay in states.css.
 */
export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    // "self" on each: the action is the page's own markup, which the reset must
    // not reach. No header wrapper: the title and the action share a parent,
    // which pages rely on to find the one from the other.
    <div
      className="state-box state-empty flex min-w-0 flex-col items-center justify-center gap-2 text-center text-balance"
      data-kit="self"
      role="status"
    >
      <h2 className="state-title max-w-sm text-sm font-medium tracking-tight" data-kit="self">
        {title}
      </h2>
      {description && (
        <EmptyDescription className="state-description max-w-sm" data-kit="self">
          {description}
        </EmptyDescription>
      )}
      {/* With the gap, the kit's 16px above the action. */}
      {action && <EmptyContent className="state-action mt-2">{action}</EmptyContent>}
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
    // The summary panel's 16px: a state that stands for a page needs the room.
    <Alert variant="destructive" className="state-box state-error gap-y-1 p-4" data-kit="">
      <CircleAlert className="state-icon" aria-hidden="true" />
      <AlertTitle>
        <h2 className="state-title text-sm font-medium">Não foi possível carregar os dados</h2>
      </AlertTitle>
      <AlertDescription className="state-description">{errorMessage(error)}</AlertDescription>
      {/* What to do, in quiet ink: apart from what happened. */}
      {hint && <p className="state-hint col-start-2 text-sm text-muted-foreground">{hint}</p>}
      {onRetry && (
        <div className="state-action col-start-2">
          <Button
            type="button"
            variant="outline"
            className={`${WRAPS} text-foreground`}
            onClick={onRetry}
          >
            Tentar novamente
          </Button>
        </div>
      )}
    </Alert>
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

/** One kit list row: a single 24px line in 8px of padding, over its 1px rule. */
function SkeletonRow() {
  return (
    <div className="loading-row min-h-10 gap-4 border-b border-border p-2">
      <div className="loading-row-text h-6 flex-row items-center gap-4">
        <Skeleton className="skeleton loading-line loading-line-wide h-4 w-2/5" />
        <Skeleton className="skeleton loading-line loading-line-narrow h-4 w-1/5" />
      </div>
      <Skeleton className="skeleton loading-line loading-value h-4 w-20" />
    </div>
  )
}

/** Rows stand on the surface their list will have, so the blocks show on it. */
const LIST_SURFACE = 'overflow-hidden rounded-lg border border-border bg-background'

export function LoadingCards({ count = 3, height = 120, variant = 'cards' }: LoadingProps) {
  return (
    <div
      className={`loading-${variant}${variant === 'rows' || variant === 'table' ? ` ${LIST_SURFACE}` : ''}`}
      role="status"
      aria-live="polite"
      data-kit=""
    >
      <span className="visually-hidden">Carregando…</span>
      {variant === 'cards' &&
        Array.from({ length: count }, (_, index) => (
          <Skeleton key={index} className="skeleton rounded-xl" style={{ height }} aria-hidden="true" />
        ))}
      {variant === 'rows' &&
        Array.from({ length: count }, (_, index) => (
          <div key={index} className="last:*:border-b-0" aria-hidden="true">
            <SkeletonRow />
          </div>
        ))}
      {variant === 'stat' &&
        Array.from({ length: count }, (_, index) => (
          <div key={index} className="loading-stat-item" aria-hidden="true">
            <Skeleton className="skeleton loading-line loading-line-narrow h-4 w-1/3" />
            <Skeleton className="skeleton loading-figure h-8 w-3/5" />
            <Skeleton className="skeleton loading-line loading-line-wide h-4 w-2/3" />
          </div>
        ))}
      {variant === 'table' && (
        <>
          <Skeleton className="skeleton loading-line loading-table-head mb-0 h-10 rounded-none" aria-hidden="true" />
          {Array.from({ length: count }, (_, index) => (
            <div key={index} className="last:*:border-b-0" aria-hidden="true">
              <SkeletonRow />
            </div>
          ))}
        </>
      )}
    </div>
  )
}
