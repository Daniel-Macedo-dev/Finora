import { useId, useState, type Ref } from 'react'
import { ChevronDown } from 'lucide-react'
import { todayIso } from '../../../lib/month'
import type { CreditCard } from '../types'
import { arrangeCards } from './arrangeCards'
import CardEntry from './CardEntry'
import './cards-list.css'

/** The longest queue that stays whole beside the lead on the first screen. */
const BESIDE_QUEUE = 5

/** The closed cards, folded away until asked for. */
function ClosedCards({
  cards,
  today,
  quiet,
}: {
  cards: CreditCard[]
  today: string
  quiet: boolean
}) {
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
            <CardEntry key={card.id} card={card} today={today} quiet={quiet} />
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
  const today = todayIso()
  const open = cards.filter((card) => !card.archived)
  const closed = cards.filter((card) => card.archived)
  const { overdue, lead, queue } = arrangeCards(open)
  const clear = lead.length === 0
  // "Nothing to pay" is true only if no card, closed ones included, has an invoice still due.
  const nothingDue = cards.every((card) => !card.nextDueInvoice)
  // Only one invoice may be called the first: a shared date names none.
  const single =
    lead.length === 1 ||
    (lead.length > 1 && lead[0].nextDueInvoice.dueDate < lead[1].nextDueInvoice.dueDate)
  // Side by side while both parts fit the first screen; otherwise the queue goes under the lead.
  const split = !clear && lead.length <= 2 && queue.length > 0 && queue.length <= BESIDE_QUEUE
  // A lone invoice with nothing beside it keeps the shared column, title and all.
  const narrow = lead.length === 1 && queue.length === 0
  const closedDueNote = clear && !nothingDue && (
    <p className="cl-note">Há fatura em aberto em cartão encerrado: abra “Encerrados”.</p>
  )
  return (
    <section
      ref={ref}
      tabIndex={-1}
      aria-label="Cartões cadastrados"
      className="cl-board"
      data-narrow={narrow || undefined}
    >
      <div className="cl-layout" data-split={split || undefined}>
        {!clear && (
          <div className="cl-lead" data-count={lead.length === 1 ? 'one' : 'several'}>
            <h2 className="cl-title">{leadTitle(overdue, lead.length)}</h2>
            <ul className="cl-lead-list">
              {lead.map((card, index) => (
                <CardEntry
                  key={card.id}
                  card={card}
                  today={today}
                  first={index === 0 && single}
                  marked={index === 0 && single && lead.length > 1}
                />
              ))}
            </ul>
          </div>
        )}
        {queue.length > 0 && (
          <div
            className="cl-queue"
            data-clear={clear || undefined}
            data-columns={!clear && !split && queue.length > 1 ? 2 : undefined}
          >
            <h2 className="cl-title">
              {!clear
                ? 'Na fila'
                : nothingDue
                  ? 'Nenhuma fatura em aberto'
                  : 'Cartões ativos sem fatura em aberto'}
            </h2>
            {closedDueNote}
            <ul className="cc-queue">
              {queue.map((card) => (
                <CardEntry key={card.id} card={card} today={today} quiet={clear} />
              ))}
            </ul>
          </div>
        )}
        {/* Every card is closed. */}
        {open.length === 0 && (
          <div>
            <h2 className="cl-title">
              {nothingDue ? 'Nenhuma fatura em aberto' : 'Nenhum cartão ativo'}
            </h2>
            {closedDueNote}
          </div>
        )}
      </div>
      {closed.length > 0 && <ClosedCards cards={closed} today={today} quiet={clear && nothingDue} />}
    </section>
  )
}
