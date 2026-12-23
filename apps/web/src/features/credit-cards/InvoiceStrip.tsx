import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import Money from '../../components/Money'
import { formatDate, formatMonth } from '../../lib/format'
import InvoiceStatusBadge from './InvoiceStatusBadge'
import type { InvoiceSummary } from './types'

/**
 * The month the strip opens on: the open invoice, else the one the API says is
 * next to pay, else the oldest one not yet paid. None when all are paid.
 */
function markedInvoice(ordered: InvoiceSummary[], nextDueId: number | undefined) {
  return (
    ordered.find((invoice) => invoice.status === 'OPEN') ??
    ordered.find((invoice) => invoice.id === nextDueId) ??
    ordered.find((invoice) => invoice.status !== 'PAID') ??
    null
  )
}

/** Centres a month by moving the strip alone, never the window. */
function centre(strip: HTMLElement, item: HTMLElement) {
  const outer = strip.getBoundingClientRect()
  const inner = item.getBoundingClientRect()
  strip.scrollLeft += inner.left - outer.left - (outer.width - inner.width) / 2
}

/** Moves the strip just enough to show a whole month. */
function reveal(strip: HTMLElement, item: HTMLElement) {
  const outer = strip.getBoundingClientRect()
  const inner = item.getBoundingClientRect()
  if (inner.left < outer.left) strip.scrollLeft -= outer.left - inner.left
  else if (inner.right > outer.right) strip.scrollLeft += inner.right - outer.right
}

function isInView(strip: HTMLElement, item: HTMLElement) {
  const outer = strip.getBoundingClientRect()
  const inner = item.getBoundingClientRect()
  return inner.left >= outer.left - 1 && inner.right <= outer.right + 1
}

/** A click also focuses the link; only the keyboard may move the strip. */
function focusedByKeyboard(element: Element) {
  try {
    return element.matches(':focus-visible')
  } catch {
    return false
  }
}

/**
 * Every invoice of a card on one line, oldest to newest, scrolled sideways by
 * the strip itself. Each month shows the status, the due date and one amount the
 * API sent: what is open, or the total once it is paid. The marked month also
 * shows its closing date and total.
 */
export default function InvoiceStrip({
  cardId,
  invoices,
  nextDueId,
  overdueSlot,
}: {
  cardId: number
  invoices: InvoiceSummary[]
  nextDueId?: number
  /** Where the "Vencidas (n)" button goes: beside the section's heading. */
  overdueSlot: (button: React.ReactNode) => React.ReactNode
}) {
  const ordered = [...invoices].sort((a, b) => a.referenceMonth.localeCompare(b.referenceMonth))
  const marked = markedInvoice(ordered, nextDueId)
  const overdue = ordered.filter((invoice) => invoice.status === 'OVERDUE')
  const baseId = useId()
  const stripRef = useRef<HTMLDivElement>(null)
  const items = useRef(new Map<number, HTMLLIElement>())
  /** Whether the strip is not showing some overdue month whole. */
  const [overdueHidden, setOverdueHidden] = useState(false)
  /** The overdue month "Vencidas (n)" went to last. */
  const lastVisited = useRef<number | null>(null)

  const overdueKey = overdue.map((invoice) => invoice.id).join(',')
  const isHidden = useCallback((id: number) => {
    const strip = stripRef.current
    const item = items.current.get(id)
    return strip !== null && item !== undefined && !isInView(strip, item)
  }, [])
  const measure = useCallback(() => {
    setOverdueHidden(overdueKey.split(',').filter(Boolean).map(Number).some(isHidden))
  }, [overdueKey, isHidden])

  // Once, when the strip first appears: a later refetch must not move the months
  // under the reader.
  const opensAt = useRef(marked?.id ?? ordered[ordered.length - 1]?.id)
  useLayoutEffect(() => {
    const strip = stripRef.current
    const item = items.current.get(opensAt.current)
    if (strip && item) centre(strip, item)
  }, [])

  useEffect(() => {
    measure()
    window.addEventListener('resize', measure)
    return () => window.removeEventListener('resize', measure)
  }, [measure, invoices])

  /** The next hidden overdue month after the last one visited, in time order. */
  function goToOverdue() {
    const ids = overdue.map((invoice) => invoice.id)
    const from = ids.indexOf(lastVisited.current ?? -1) + 1
    const id = [...ids.slice(from), ...ids.slice(0, from)].find(isHidden)
    const strip = stripRef.current
    const item = id === undefined ? undefined : items.current.get(id)
    if (id === undefined || !strip || !item) return
    lastVisited.current = id
    centre(strip, item)
    item.querySelector('a')?.focus({ preventScroll: true })
    measure()
  }

  return (
    <>
      {overdueSlot(
        overdueHidden && (
          <button
            type="button"
            // It only moves the strip, so it works on the offline copy.
            data-offline-allowed="true"
            className="btn btn-secondary cc-months-overdue"
            onClick={goToOverdue}
          >
            Vencidas ({overdue.length})
          </button>
        ),
      )}
      <div
        ref={stripRef}
        className="cc-months"
        role="region"
        aria-label="Faturas do cartão"
        onScroll={measure}
      >
        <ol className="cc-months-list">
          {ordered.map((invoice) => {
            const isMarked = invoice.id === marked?.id
            const factsId = `${baseId}-${invoice.id}`
            const paid = invoice.status === 'PAID'
            return (
              <li
                key={invoice.id}
                ref={(node) => {
                  if (node) items.current.set(invoice.id, node)
                  else items.current.delete(invoice.id)
                }}
                className={isMarked ? 'cc-month cc-month-marked' : 'cc-month'}
              >
                <Link
                  to={`/credit-cards/${cardId}/invoices/${invoice.id}`}
                  className="cc-month-name"
                  aria-describedby={factsId}
                  aria-current={isMarked ? 'true' : undefined}
                  onFocus={(event) => {
                    const strip = stripRef.current
                    const item = items.current.get(invoice.id)
                    if (strip && item && focusedByKeyboard(event.target)) reveal(strip, item)
                  }}
                >
                  {formatMonth(invoice.referenceMonth)}
                </Link>
                <div id={factsId} className="cc-month-facts">
                  <div className="cc-month-main">
                    <InvoiceStatusBadge status={invoice.status} />
                    <span>Vencimento {formatDate(invoice.dueDate)}</span>
                    <span className="cc-month-amount">
                      {paid ? 'Total ' : 'Em aberto '}
                      <Money
                        value={paid ? invoice.invoiceTotal : invoice.outstandingAmount}
                        currency={invoice.currency}
                        className={invoice.status === 'OVERDUE' ? 'cc-owed' : ''}
                      />
                    </span>
                  </div>
                  {isMarked && (
                    <div className="cc-month-more">
                      <span className="cc-month-kicker">
                        {invoice.status === 'OPEN' ? 'Fatura atual' : 'Próxima a pagar'}
                      </span>
                      <span>Fechamento {formatDate(invoice.closingDate)}</span>
                      <p className="cc-featured-total">
                        Total da fatura{' '}
                        <Money value={invoice.invoiceTotal} currency={invoice.currency} />
                      </p>
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ol>
      </div>
    </>
  )
}
