import { useEffect, useState } from 'react'
import { Link, useLocation, useNavigate } from 'react-router-dom'
import { CircleAlert, Plus } from 'lucide-react'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState } from '../../components/states'
import useFocusAfterDelete from '../../components/useFocusAfterDelete'
import { formatDate, formatMonth } from '../../lib/format'
import CardUtilization, { CardMark } from './CardUtilization'
import { CardTilesLoading } from './CreditCardLoading'
import CreditCardForm from './CreditCardForm'
import InvoiceStatusBadge from './InvoiceStatusBadge'
import { useCreateCreditCard, useCreditCards } from './api'
import { CARD_BRAND_LABELS, type CreditCard, type CreditCardRequest } from './types'
import './credit-cards.css'

/**
 * Counts only, read from fields the API sent: `archived` for the closed cards
 * and `nextDueInvoice.status` for the overdue ones. No amount is added up here.
 */
function summarizeCards(cards: CreditCard[]) {
  return {
    cardCount: cards.length,
    closedCount: cards.filter((card) => card.archived).length,
    overdueCards: cards.filter((card) => card.nextDueInvoice?.status === 'OVERDUE').length,
  }
}

/** Overdue cards first, closed cards last; the API's order is kept within each. */
function orderCards(cards: CreditCard[]): CreditCard[] {
  const rank = (card: CreditCard) =>
    card.archived ? 2 : card.nextDueInvoice?.status === 'OVERDUE' ? 0 : 1
  return cards
    .map((card, index) => ({ card, index }))
    .sort((a, b) => rank(a.card) - rank(b.card) || a.index - b.index)
    .map(({ card }) => card)
}

function plural(count: number, one: string, many: string) {
  return `${count} ${count === 1 ? one : many}`
}

/**
 * One line of context above the grid: how many cards, how many are closed, and
 * how many cards owe an overdue invoice. Counts only, never a money total.
 */
function CardsSummary({ cards }: { cards: CreditCard[] }) {
  const summary = summarizeCards(cards)
  return (
    <section className="cc-summary" aria-label="Resumo dos cartões">
      <dl className="cc-summary-list">
        <div className="cc-summary-item">
          <dt>Cartões</dt>
          <dd>
            {summary.cardCount}
            {summary.closedCount > 0 && (
              <span className="cc-summary-sub">
                {' '}
                · {plural(summary.closedCount, 'encerrado', 'encerrados')}
              </span>
            )}
          </dd>
        </div>
        <div className="cc-summary-item">
          <dt>Faturas vencidas</dt>
          <dd className={summary.overdueCards > 0 ? 'cc-summary-alert' : 'cc-summary-calm'}>
            {summary.overdueCards > 0 ? plural(summary.overdueCards, 'cartão', 'cartões') : 'Nenhuma'}
          </dd>
        </div>
      </dl>
    </section>
  )
}

/**
 * One card, as an object: the only thing on the page that is raised. Emphasis
 * follows state: an overdue card leads with its overdue line, a card in order
 * stays calm, a closed card is muted and marked. The limit reads as a sentence
 * (used, "de" the limit, a bar, share and what is left); under a dashed rule
 * come the cycle and the next invoice due.
 */
function CardSummaryTile({ card }: { card: CreditCard }) {
  const nextDue = card.nextDueInvoice
  const overdue = nextDue?.status === 'OVERDUE'
  const classes = [
    'card card-raised cc-card',
    card.archived ? 'cc-card-archived' : '',
    overdue && !card.archived ? 'cc-card-overdue' : '',
  ]
  return (
    <Link to={`/credit-cards/${card.id}`} className={classes.filter(Boolean).join(' ')}>
      <div className="cc-card-head">
        <CardMark card={card} muted={card.archived} />
        <div className="cc-card-title">
          <h2 className="cc-card-name">{card.name}</h2>
          <span className="cc-card-meta">
            {CARD_BRAND_LABELS[card.brand]}
            {card.lastFourDigits ? ` •••• ${card.lastFourDigits}` : ''}
          </span>
          {card.archived && (
            <span className="badge badge-neutral cc-card-badge">
              Encerrado
              <span className="visually-hidden"> (cartão arquivado)</span>
            </span>
          )}
        </div>
      </div>
      {nextDue && overdue && (
        <p className="cc-card-overdue-line">
          <CircleAlert size={16} aria-hidden="true" />
          <span>
            Venceu em {formatDate(nextDue.dueDate)} ·{' '}
            {/* An invoice is always in its card's currency; the nested one may be unstamped. */}
            <Money value={nextDue.outstandingAmount} currency={card.currency} />
          </span>
        </p>
      )}
      <CardUtilization limit={card.limit} currency={card.currency} />
      <div className="cc-card-cycle">
        <dl className="cc-card-facts">
          <div>
            <dt>Fatura atual</dt>
            <dd>{formatMonth(card.currentCycle.referenceMonth)}</dd>
          </div>
          <div>
            <dt>Fechamento</dt>
            <dd>{formatDate(card.currentCycle.closingDate)}</dd>
          </div>
        </dl>
        {nextDue && !overdue ? (
          <div className="cc-card-next-due">
            <span>
              Próximo vencimento {formatDate(nextDue.dueDate)} ·{' '}
              <Money value={nextDue.outstandingAmount} currency={card.currency} />
            </span>
            <InvoiceStatusBadge status={nextDue.status} />
          </div>
        ) : !nextDue ? (
          <div className="cc-card-next-due cc-card-next-due-empty">Nenhuma fatura em aberto</div>
        ) : null}
      </div>
    </Link>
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

  return (
    <>
      <PageHeader
        title="Cartões"
        description="Cartões de crédito, faturas e parcelamentos."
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
        <>
          <CardsSummary cards={cards.data} />
          <section
            ref={headingRef}
            tabIndex={-1}
            aria-label="Cartões cadastrados"
            className="cc-grid"
          >
            {orderCards(cards.data).map((card) => (
              <CardSummaryTile key={card.id} card={card} />
            ))}
          </section>
        </>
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
