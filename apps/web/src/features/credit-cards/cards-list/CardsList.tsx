import { useId, useState, type Ref } from 'react'
import { ChevronDown } from 'lucide-react'
import type { CreditCard } from '../types'
import { arrangeCards } from './arrangeCards'
import CardEntry from './CardEntry'
import './cards-list.css'

/** The closed cards, folded away until asked for. */
function ClosedCards({ cards, quiet }: { cards: CreditCard[]; quiet: boolean }) {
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
            <CardEntry key={card.id} card={card} quiet={quiet} />
          ))}
        </ul>
      )}
    </div>
  )
}

function leadTitle(overdue: boolean, count: number): string {
  if (overdue) return count === 1 ? 'Fatura vencida' : `Faturas vencidas (${count})`
  return count === 1 ? 'Próxima a vencer' : `Próximas a vencer (${count})`
}

/**
 * The cards as a lead and a queue: what has to be paid now, then the others by
 * due date, then the closed ones.
 */
export default function CardsList({
  cards,
  ref,
}: {
  cards: CreditCard[]
  ref: Ref<HTMLElement>
}) {
  const open = cards.filter((card) => !card.archived)
  const closed = cards.filter((card) => card.archived)
  const { overdue, lead, queue } = arrangeCards(open)
  const clear = lead.length === 0
  // Only one invoice may be called the first: a shared date names none.
  const single =
    lead.length === 1 ||
    (lead.length > 1 && lead[0].nextDueInvoice.dueDate < lead[1].nextDueInvoice.dueDate)
  // Side by side where there is room; several overdue invoices need the wider part.
  const split = clear || queue.length === 0 ? undefined : lead.length > 2 ? 'wide' : 'even'
  return (
    <section ref={ref} tabIndex={-1} aria-label="Cartões cadastrados" className="cl-board">
      <div className="cl-layout" data-split={split}>
        {!clear && (
          <div className="cl-lead" data-count={lead.length === 1 ? 'one' : 'several'}>
            <h2 className="cl-title">{leadTitle(overdue, lead.length)}</h2>
            <ul className="cl-lead-list">
              {lead.map((card, index) => (
                <CardEntry
                  key={card.id}
                  card={card}
                  first={index === 0 && single}
                  marked={index === 0 && single && lead.length > 1}
                />
              ))}
            </ul>
          </div>
        )}
        {queue.length > 0 && (
          <div className="cl-queue" data-clear={clear || undefined}>
            <h2 className="cl-title">{clear ? 'Nenhuma fatura em aberto' : 'Na fila'}</h2>
            <ul className="cc-queue">
              {queue.map((card) => (
                <CardEntry key={card.id} card={card} quiet={clear} />
              ))}
            </ul>
          </div>
        )}
      </div>
      {closed.length > 0 && <ClosedCards cards={closed} quiet={clear && open.length > 0} />}
    </section>
  )
}
