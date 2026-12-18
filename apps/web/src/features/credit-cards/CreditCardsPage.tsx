import { useState } from 'react'
import { Link } from 'react-router-dom'
import { CircleAlert, Plus } from 'lucide-react'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState } from '../../components/states'
import { formatDate, formatMonth } from '../../lib/format'
import type { CurrencyCode } from '../../lib/money'
import CardUtilization, { CardMark } from './CardUtilization'
import { CardTilesLoading } from './CreditCardLoading'
import CreditCardForm from './CreditCardForm'
import InvoiceStatusBadge from './InvoiceStatusBadge'
import { useCreateCreditCard, useCreditCards } from './api'
import { CARD_BRAND_LABELS, type CreditCard, type CreditCardRequest } from './types'
import './credit-cards.css'

/**
 * Display-only grouping of what the API sent. Nothing here decides a status or
 * a date: the overdue count reads `nextDueInvoice.status`, and amounts are only
 * added up inside one currency (currencies never mix).
 */
interface LimitTotals {
  currency: CurrencyCode
  used: number
  limit: number
}

function summarizeCards(cards: CreditCard[]) {
  const totals = new Map<CurrencyCode, LimitTotals>()
  for (const card of cards) {
    // A closed card has no limit left to use: it stays out of the limit line.
    if (card.archived) {
      continue
    }
    const entry = totals.get(card.currency) ?? { currency: card.currency, used: 0, limit: 0 }
    // Cents are whole numbers, so rounding after each step keeps the sum exact.
    entry.used = Math.round((entry.used + card.limit.usedLimit) * 100) / 100
    entry.limit = Math.round((entry.limit + card.limit.creditLimit) * 100) / 100
    totals.set(card.currency, entry)
  }
  return {
    cardCount: cards.length,
    closedCount: cards.filter((card) => card.archived).length,
    limits: [...totals.values()],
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
 * One line of context above the grid: how many cards, how much of the limit is
 * in use per currency, and how many cards owe an overdue invoice.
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
        {summary.limits.length > 0 && (
          <div className="cc-summary-item cc-summary-limit">
            <dt>Limite em uso</dt>
            {summary.limits.map((entry) => (
              <dd key={entry.currency}>
                <Money value={entry.used} currency={entry.currency} />
                <span className="cc-summary-sub">
                  {' '}
                  de <Money value={entry.limit} currency={entry.currency} />
                </span>
              </dd>
            ))}
          </div>
        )}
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
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={16} aria-hidden="true" />
              Adicionar cartão
            </button>
          }
        />
      ) : cards.data ? (
        <>
          <CardsSummary cards={cards.data} />
          <div className="cc-grid">
            {orderCards(cards.data).map((card) => (
              <CardSummaryTile key={card.id} card={card} />
            ))}
          </div>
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
