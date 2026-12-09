import { INVOICE_STATUS_LABELS, type InvoiceStatus } from './types'

const STATUS_CLASS: Record<InvoiceStatus, string> = {
  UPCOMING: 'badge-neutral',
  OPEN: 'badge-info',
  CLOSED: 'badge-warning',
  PARTIALLY_PAID: 'badge-warning',
  OVERDUE: 'badge-negative',
  PAID: 'badge-positive',
}

/**
 * Invoice status chip: label + color, never color alone. In a table it never
 * outgrows its cell: the text clips with an ellipsis and the title and the DOM
 * keep the whole label.
 */
export default function InvoiceStatusBadge({ status }: { status: InvoiceStatus }) {
  const label = INVOICE_STATUS_LABELS[status]
  return (
    <span className={`badge ${STATUS_CLASS[status]} cc-badge-fit`} title={label}>
      {label}
    </span>
  )
}
