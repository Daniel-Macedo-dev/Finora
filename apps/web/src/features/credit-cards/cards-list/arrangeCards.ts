import type { CreditCard } from '../types'

/** A card with an invoice the API says is still to be paid. */
export type DueCard = CreditCard & { nextDueInvoice: NonNullable<CreditCard['nextDueInvoice']> }

const hasDue = (card: CreditCard): card is DueCard => card.nextDueInvoice !== null

/**
 * The open cards in two parts. The lead holds what has to be paid now: every
 * overdue invoice or, when none is overdue, the ones due on the earliest date
 * (more than one only on a tie, so neither of them passes as "later"). The queue
 * holds the other invoices by due date, then the cards with nothing to pay.
 * Ties keep the API's order. The status and the date are the API's own.
 */
export function arrangeCards(cards: CreditCard[]) {
  const due = cards
    .filter(hasDue)
    .sort((a, b) => a.nextDueInvoice.dueDate.localeCompare(b.nextDueInvoice.dueDate))
  const overdue = due.filter((card) => card.nextDueInvoice.status === 'OVERDUE')
  const lead =
    overdue.length > 0
      ? overdue
      : due.filter((card) => card.nextDueInvoice.dueDate === due[0].nextDueInvoice.dueDate)
  return {
    overdue: overdue.length > 0,
    lead,
    queue: [
      ...due.filter((card) => !lead.includes(card)),
      ...cards.filter((card) => !hasDue(card)),
    ],
  }
}
