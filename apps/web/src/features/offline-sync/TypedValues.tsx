import { useId } from 'react'
import { formatDate } from '../../lib/format'
import { formatMoney, isCurrencyCode, type CurrencyCode } from '../../lib/money'
import type { OutboxEntry } from '../../offline/outbox/types'
import { useEntryCurrencyState } from './ConflictComparison'
import { editableFieldsOf, type FieldKind } from './editableFields'

const plainNumber = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 20 })

function typedText(value: unknown, kind: FieldKind, currency: CurrencyCode | null): string {
  if (value == null || value === '') return '—'
  if (kind === 'money') {
    const amount = Number(value)
    if (!Number.isFinite(amount)) return String(value)
    return currency ? formatMoney(amount, currency) : plainNumber.format(amount)
  }
  return kind === 'date' ? formatDate(String(value)) : String(value)
}

/**
 * What the person typed on a queued change, as selectable text, so it can be
 * read and typed again where the queue cannot be edited.
 *
 * An amount carries a currency only when something names it. One that follows
 * the base was typed in the base stamped on the entry, not in today's, and
 * without a stamp it is a plain number.
 */
export default function TypedValues({ entry }: { entry: OutboxEntry }) {
  const titleId = useId()
  const { resolved, followsBase } = useEntryCurrencyState(entry)
  const stamped = isCurrencyCode(entry.baseCurrency) ? entry.baseCurrency : null
  const currency = followsBase ? stamped : resolved
  const fields = editableFieldsOf(entry)
  if (fields.length === 0) return null

  return (
    <div className="sync-typed" role="group" aria-labelledby={titleId}>
      <p id={titleId} className="sync-typed-title">
        O que foi digitado
      </p>
      <dl>
        {fields.map((field) => (
          <div key={field.key}>
            <dt>{field.label}</dt>
            <dd>{typedText(entry.payload[field.key], field.kind, currency)}</dd>
          </div>
        ))}
      </dl>
    </div>
  )
}
