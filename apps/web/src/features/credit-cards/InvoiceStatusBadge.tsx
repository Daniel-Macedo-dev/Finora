import { INVOICE_STATUS_LABELS, type InvoiceStatus } from './types'

const STATUS_CLASS: Record<InvoiceStatus, string> = {
  UPCOMING: 'badge-neutral',
  OPEN: 'badge-info',
  CLOSED: 'badge-warning',
  PARTIALLY_PAID: 'badge-warning',
  OVERDUE: 'badge-negative',
  PAID: 'badge-positive',
}

/** The semantic tone of the status, for the places that tint the chip by it. */
const STATUS_TONE: Record<InvoiceStatus, 'info' | 'warning' | 'negative' | 'positive' | undefined> = {
  UPCOMING: undefined,
  OPEN: 'info',
  CLOSED: 'warning',
  PARTIALLY_PAID: 'warning',
  OVERDUE: 'negative',
  PAID: 'positive',
}

/**
 * Invoice status chip: label + color, never color alone. In a table it never
 * outgrows its cell: the text clips with an ellipsis and the title and the DOM
 * keep the whole label.
 */
export default function InvoiceStatusBadge({ status }: { status: InvoiceStatus }) {
  const label = INVOICE_STATUS_LABELS[status]
  return (
    <span
      className={`badge ${STATUS_CLASS[status]} cc-badge-fit`}
      data-tone={STATUS_TONE[status]}
      title={label}
    >
      {label}
    </span>
  )
}
