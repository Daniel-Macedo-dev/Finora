import { formatMoney } from '../../lib/money'
import type { Transaction } from '../transactions/types'
import { dayMonth } from './model'

/** Recorded entries, one line each. */
export default function Entries({ entries, dated = false }: { entries: Transaction[]; dated?: boolean }) {
  if (entries.length === 0) return null
  return (
    <ul className="home-entries" tabIndex={-1}>
      {entries.map((entry) => (
        <li key={entry.id} data-dated={dated || undefined}>
          {dated && <span className="home-entry-date">{dayMonth(entry.date)}</span>}
          <span className="home-entry-name">{entry.description}</span>
          <span className="home-entry-amount">
            {entry.type === 'INCOME' ? '+ ' : ''}{formatMoney(entry.amount, entry.currency)}
          </span>
        </li>
      ))}
    </ul>
  )
}
