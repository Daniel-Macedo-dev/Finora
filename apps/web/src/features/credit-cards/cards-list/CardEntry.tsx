import { useId } from 'react'
import { Link } from 'react-router-dom'
import { ArrowRight } from 'lucide-react'
import Money from '../../../components/Money'
import { formatDate } from '../../../lib/format'
import CardUtilization, { CardMark } from '../CardUtilization'
import InvoiceStatusBadge from '../InvoiceStatusBadge'
import { CARD_BRAND_LABELS, type CreditCard } from '../types'
import { dueInWords } from './dueInWords'

/**
 * One card, in the lead or in the queue: what is due, when and in which state,
 * then the free limit and the current cycle. The card's name is the link (its
 * target covers the box); "Ver fatura" sits above that target.
 */
export default function CardEntry({
  card,
  today,
  first = false,
  marked = false,
  quiet = false,
}: {
  card: CreditCard
  /** Today's calendar date (yyyy-MM-dd), which the due date is counted from. */
  today: string
  /** The one invoice to open next: its button is the filled one. */
  first?: boolean
  /** Says so in words, where other invoices share the lead. */
  marked?: boolean
  /** The page has already said that nothing is to be paid. */
  quiet?: boolean
}) {
  const nameId = useId()
  const nextDue = card.nextDueInvoice
  const overdue = nextDue?.status === 'OVERDUE'
  const owed = overdue ? 'cc-card-overdue-line' : ''
  const identity = [card.issuer?.trim(), CARD_BRAND_LABELS[card.brand]].filter(Boolean).join(' ')
  return (
    <li className="cc-row" data-overdue={overdue || undefined} data-first={marked || undefined}>
      <CardMark card={card} muted={card.archived} />
      <div className="cl-head">
        {marked && <span className="badge cl-first">Pagar primeiro</span>}
        <h3 className="cl-name">
          <Link to={`/credit-cards/${card.id}`} id={nameId} className="cl-link">
            {card.name}
          </Link>
        </h3>
        <span className="cl-identity">
          {identity}
          {/* The dots and the digits never part. */}
          {card.lastFourDigits && (
            <>
              {' '}
              <span className="cl-digits">•••• {card.lastFourDigits}</span>
            </>
          )}
        </span>
        {card.archived && (
          <span className="badge badge-neutral cc-card-badge">
            Encerrado
            <span className="visually-hidden"> (cartão arquivado)</span>
          </span>
        )}
      </div>
      {nextDue ? (
        <div className="cl-pay">
          <div className="cl-due">
            <div className="cl-state">
              <p className={`cl-date ${owed}`}>
                {overdue ? 'Venceu em' : 'Vence em'} {formatDate(nextDue.dueDate)}
              </p>
              <p className="cl-when">{dueInWords(nextDue.dueDate, today)}</p>
              <InvoiceStatusBadge status={nextDue.status} />
            </div>
            <p className={`cl-amount ${owed}`}>
              <span className="visually-hidden">Em aberto </span>
              {/* An invoice is always in its card's currency; the nested one may be unstamped. */}
              <Money value={nextDue.outstandingAmount} currency={card.currency} variant="hero" />
            </p>
          </div>
          <Link
            to={`/credit-cards/${card.id}/invoices/${nextDue.id}`}
            className={`btn ${first ? 'btn-primary' : 'btn-secondary'} cl-action`}
            aria-describedby={nameId}
          >
            Ver fatura
            <ArrowRight size={16} aria-hidden="true" className="cl-action-arrow" />
          </Link>
        </div>
      ) : (
        !quiet && <p className="cl-none">Nenhuma fatura em aberto</p>
      )}
      <div className="cl-foot">
        <div className="cl-limit">
          <CardUtilization limit={card.limit} currency={card.currency} withUsed={false} />
        </div>
        <p className="cl-cycle">
          {/* The cycle new purchases go into, not the invoice the box says is due. */}
          Fatura atual: fecha {formatDate(card.currentCycle.closingDate)} · vence{' '}
          {formatDate(card.currentCycle.dueDate)}
        </p>
      </div>
    </li>
  )
}
