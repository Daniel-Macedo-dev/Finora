import { useEffect, useId, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { ChevronDown, Plus } from 'lucide-react'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState } from '../../components/states'
import useFocusAfterDelete from '../../components/useFocusAfterDelete'
import { formatDate } from '../../lib/format'
import CardUtilization, { CardMark } from './CardUtilization'
import { CardTilesLoading } from './CreditCardLoading'
import CreditCardForm from './CreditCardForm'
import InvoiceStatusBadge from './InvoiceStatusBadge'
import { useCreateCreditCard, useCreditCards } from './api'
import { CARD_BRAND_LABELS, type CreditCard, type CreditCardRequest } from './types'
import './credit-cards.css'
import './card-pages.css'

/**
 * The open cards as a queue: overdue first, then by the nearest due date, then
 * the cards with no invoice to pay. Ties keep the API's order.
 */
function queueCards(cards: CreditCard[]): CreditCard[] {
  const rank = ({ nextDueInvoice }: CreditCard) =>
    !nextDueInvoice ? 2 : nextDueInvoice.status === 'OVERDUE' ? 0 : 1
  const due = (card: CreditCard) => card.nextDueInvoice?.dueDate ?? ''
  return [...cards].sort((a, b) => rank(a) - rank(b) || due(a).localeCompare(due(b)))
}

/**
 * One card on one row: what is due, when and in which state, then the current
 * cycle and the free limit. The card's name is the link (its target covers the
 * row); "Ver fatura" sits above that target.
 */
function CardRow({ card }: { card: CreditCard }) {
  const nameId = useId()
  const nextDue = card.nextDueInvoice
  const overdue = nextDue?.status === 'OVERDUE'
  const owed = overdue ? 'cc-card-overdue-line' : ''
  const identity = [
    card.issuer?.trim(),
    CARD_BRAND_LABELS[card.brand],
    card.lastFourDigits ? `•••• ${card.lastFourDigits}` : '',
  ]
    .filter(Boolean)
    .join(' ')
  return (
    <li className="cc-row">
      <CardMark card={card} muted={card.archived} />
      <div className="cc-row-card">
        <h2 className="cc-row-title">
          <Link to={`/credit-cards/${card.id}`} id={nameId} className="cc-row-link">
            {card.name}
          </Link>
        </h2>
        <span className="cc-row-identity">{identity}</span>
        {card.archived && (
          <span className="badge badge-neutral cc-card-badge">
            Encerrado
            <span className="visually-hidden"> (cartão arquivado)</span>
          </span>
        )}
      </div>
      {nextDue ? (
        <>
          <p className={`cc-row-due ${owed}`}>
            {overdue ? 'Venceu em' : 'Vence em'} {formatDate(nextDue.dueDate)}
          </p>
          <p className={`cc-row-amount ${owed}`}>
            <span className="visually-hidden">Em aberto </span>
            {/* An invoice is always in its card's currency; the nested one may be unstamped. */}
            <Money value={nextDue.outstandingAmount} currency={card.currency} />
          </p>
          <div className="cc-row-status">
            <InvoiceStatusBadge status={nextDue.status} />
          </div>
          <Link
            to={`/credit-cards/${card.id}/invoices/${nextDue.id}`}
            className="btn btn-secondary cc-row-invoice"
            aria-describedby={nameId}
          >
            Ver fatura
          </Link>
        </>
      ) : (
        <p className="cc-row-none">Nenhuma fatura em aberto</p>
      )}
      <div className="cc-row-sub">
        <p className="cc-row-cycle">
          {/* The cycle new purchases go into, not the invoice the row says is due. */}
          Fatura atual: fecha {formatDate(card.currentCycle.closingDate)} · vence{' '}
          {formatDate(card.currentCycle.dueDate)}
        </p>
        <CardUtilization limit={card.limit} currency={card.currency} withUsed={false} />
      </div>
    </li>
  )
}

/** The closed cards, folded away until asked for. */
function ClosedCards({ cards }: { cards: CreditCard[] }) {
  const [open, setOpen] = useState(false)
  const listId = useId()
  return (
    <div className="cc-closed">
      {/* It only shows what is already loaded, so it works on the offline copy. */}
      <button
        type="button"
        data-offline-allowed="true"
        className="cc-disclosure"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <ChevronDown size={16} aria-hidden="true" className="cc-disclosure-chevron" />
        Encerrados ({cards.length})
      </button>
      {open && (
        <ul id={listId} className="cc-queue">
          {cards.map((card) => (
            <CardRow key={card.id} card={card} />
          ))}
        </ul>
      )}
    </div>
  )
}

export default function CreditCardsPage() {
  const [formOpen, setFormOpen] = useState(false)
  const cards = useCreditCards()
  const createMutation = useCreateCreditCard()
  // Deleting a card happens on its own page, which then lands here. The list
  // has no heading of its own: its labelled region stands for it.
  const location = useLocation()
  const navigate = useNavigate()
  const arrivedByDelete =
    (location.state as { focusAfterDelete?: boolean } | null)?.focusAfterDelete === true
  const { headingRef, emptyActionRef } = useFocusAfterDelete<HTMLElement>(
    cards.isFetching,
    arrivedByDelete,
    cards.isError,
  )
  // The hook has taken the request: history must not repeat it on Back or reload.
  useEffect(() => {
    if (arrivedByDelete) navigate(location, { replace: true, state: null })
  }, [arrivedByDelete, location, navigate])

  function openCreate() {
    createMutation.reset()
    setFormOpen(true)
  }

  function handleSubmit(request: CreditCardRequest) {
    createMutation.mutate(request, { onSuccess: () => setFormOpen(false) })
  }

  const active = queueCards((cards.data ?? []).filter((card) => !card.archived))
  const closed = (cards.data ?? []).filter((card) => card.archived)

  return (
    <>
      <PageHeader
        title="Cartões"
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Plus size={16} aria-hidden="true" />
            Adicionar cartão
          </button>
        }
      />

      {cards.isPending ? (
        <CardTilesLoading />
      ) : cards.isError ? (
        <ErrorState error={cards.error} onRetry={() => cards.refetch()} />
      ) : cards.data && cards.data.length === 0 ? (
        <EmptyState
          title="Nenhum cartão cadastrado"
          description="Cadastre um cartão para acompanhar faturas, parcelas e limite disponível."
          action={
            <span ref={emptyActionRef}>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={16} aria-hidden="true" />
                Adicionar cartão
              </button>
            </span>
          }
        />
      ) : cards.data ? (
        <section
          ref={headingRef}
          tabIndex={-1}
          aria-label="Cartões cadastrados"
          className="cc-queue-host"
        >
          {active.length > 0 && (
            <ul className="cc-queue">
              {active.map((card) => (
                <CardRow key={card.id} card={card} />
              ))}
            </ul>
          )}
          {closed.length > 0 && <ClosedCards cards={closed} />}
        </section>
      ) : null}

      <Dialog open={formOpen} title="Novo cartão" onClose={() => setFormOpen(false)} wide>
        <CreditCardForm
          busy={createMutation.isPending}
          submitError={createMutation.error}
          onSubmit={handleSubmit}
          onCancel={() => setFormOpen(false)}
        />
      </Dialog>
    </>
  )
}
