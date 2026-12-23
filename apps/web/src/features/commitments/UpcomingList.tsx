import { useId } from 'react'
import { ChevronRight } from 'lucide-react'
import Money from '../../components/Money'
import { formatDate, formatMonth } from '../../lib/format'
import type { UpcomingCommitments } from './types'

type UpcomingItem = UpcomingCommitments['items'][number]

interface CommitmentGroup {
  commitmentId: number
  description: string
  items: UpcomingItem[]
}

interface MonthGroup {
  key: string
  commitments: CommitmentGroup[]
  count: number
}

/**
 * Groups what the API returned for display: month first, then one entry per
 * commitment inside the month, in the order the API sent them. Only counts and
 * labels are derived here; amounts are shown as sent and never added up.
 */
function groupByMonth(items: UpcomingItem[]): MonthGroup[] {
  const months: MonthGroup[] = []
  for (const item of items) {
    const key = item.dueDate.slice(0, 7)
    let month = months.find((candidate) => candidate.key === key)
    if (!month) {
      month = { key, commitments: [], count: 0 }
      months.push(month)
    }
    let group = month.commitments.find((candidate) => candidate.commitmentId === item.commitmentId)
    if (!group) {
      group = { commitmentId: item.commitmentId, description: item.description, items: [] }
      month.commitments.push(group)
    }
    group.items.push(item)
    month.count += 1
  }
  return months
}

function datesLabel(count: number): string {
  return `${count} ${count === 1 ? 'data' : 'datas'}`
}

function dueLabel(count: number): string {
  return `${count} ${count === 1 ? 'vencimento' : 'vencimentos'}`
}

/** True when every date of a repeated item carries the same amount and currency. */
function sameAmount(items: UpcomingItem[]): boolean {
  return items.every(
    (item) => item.amount === items[0].amount && item.currency === items[0].currency,
  )
}

/** A bill carries a minus and an income a plus, so the two never read alike. */
function ItemAmount({ item }: { item: UpcomingItem }) {
  const income = item.category.type === 'INCOME'
  return (
    <Money value={income ? item.amount : -item.amount} currency={item.currency} plus={income} />
  )
}

function CommitmentEntry({ group }: { group: CommitmentGroup }) {
  const [first] = group.items
  if (group.items.length === 1) {
    return (
      <li className="upcoming-line">
        <span className="upcoming-name">{group.description}</span>
        <span className="upcoming-date">{formatDate(first.dueDate)}</span>
        <ItemAmount item={first} />
      </li>
    )
  }
  const uniform = sameAmount(group.items)
  return (
    <li>
      <details className="upcoming-repeat">
        <summary className="upcoming-summary">
          <ChevronRight size={16} aria-hidden="true" className="upcoming-chevron" />
          <span className="upcoming-summary-text">
            <span className="upcoming-name">{group.description}</span>
            <span className="upcoming-date">
              {datesLabel(group.items.length)} · próxima {formatDate(first.dueDate)}
            </span>
          </span>
          {uniform && (
            <span className="upcoming-each">
              <ItemAmount item={first} />
              <span className="upcoming-each-note">por data</span>
            </span>
          )}
        </summary>
        <ul className="upcoming-dates">
          {group.items.map((item) => (
            <li
              key={`${item.commitmentId}-${item.scheduledDate ?? item.dueDate}`}
              className="upcoming-date-line"
            >
              <span className="upcoming-date">{formatDate(item.dueDate)}</span>
              {!uniform && <ItemAmount item={item} />}
            </li>
          ))}
        </ul>
      </details>
    </li>
  )
}

/** The upcoming window as month headings with one entry per commitment. */
export default function UpcomingList({ items }: { items: UpcomingItem[] }) {
  const prefix = useId()
  const months = groupByMonth(items)
  return (
    <div className="upcoming-months">
      {months.map((month, index) => {
        const headingId = `${prefix}-${month.key}`
        return (
          <details
            key={month.key}
            className="upcoming-month"
            open={index === 0}
            aria-labelledby={headingId}
          >
            <summary className="upcoming-month-summary">
              <ChevronRight size={16} aria-hidden="true" className="upcoming-chevron" />
              <h3 id={headingId} className="upcoming-month-title">
                {formatMonth(month.key)}
              </h3>
              <span className="upcoming-month-count">{dueLabel(month.count)}</span>
            </summary>
            <ul className="upcoming-list">
              {month.commitments.map((group) => (
                <CommitmentEntry key={group.commitmentId} group={group} />
              ))}
            </ul>
          </details>
        )
      })}
    </div>
  )
}
