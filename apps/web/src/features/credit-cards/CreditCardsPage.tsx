import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Plus } from 'lucide-react'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState } from '../../components/states'
import { formatDate, formatMonth } from '../../lib/format'
import CardUtilization from './CardUtilization'
import { CardTilesLoading } from './CreditCardLoading'
import CreditCardForm from './CreditCardForm'
import InvoiceStatusBadge from './InvoiceStatusBadge'
import { useCreateCreditCard, useCreditCards } from './api'
import { CARD_BRAND_LABELS, type CreditCard, type CreditCardRequest } from './types'
import './credit-cards.css'

/**
 * One card, as an object: the only thing on the page that is raised. The limit
 * reads as a sentence (used, "de" the limit, a bar, share and what is left);
 * under a dashed rule come the cycle and the next invoice due.
 */
function CardSummaryTile({ card }: { card: CreditCard }) {
  const nextDue = card.nextDueInvoice
  return (
    <Link
      to={`/credit-cards/${card.id}`}
      className={`card card-raised cc-card ${card.archived ? 'cc-card-archived' : ''}`}
    >
      <div className="cc-card-head">
        <h2 className="cc-card-name">{card.name}</h2>
        <span className="cc-card-meta">
          {CARD_BRAND_LABELS[card.brand]}
          {card.lastFourDigits ? ` •••• ${card.lastFourDigits}` : ''}
        </span>
      </div>
      {card.archived && <span className="badge badge-neutral cc-card-badge">Arquivado</span>}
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
        {nextDue ? (
          <div className="cc-card-next-due">
            <span>
              Próximo vencimento {formatDate(nextDue.dueDate)} ·{' '}
              {/* An invoice is always in its card's currency; the nested one may be unstamped. */}
              <Money value={nextDue.outstandingAmount} currency={card.currency} />
            </span>
            <InvoiceStatusBadge status={nextDue.status} />
          </div>
        ) : (
          <div className="cc-card-next-due cc-card-next-due-empty">Nenhuma fatura em aberto</div>
        )}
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
        <div className="cc-grid">
          {cards.data.map((card) => (
            <CardSummaryTile key={card.id} card={card} />
          ))}
        </div>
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
