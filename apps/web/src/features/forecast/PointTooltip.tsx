import Money from '../../components/Money'
import { formatDate } from '../../lib/format'
import type { CurrencyCode } from '../../lib/money'
import EventAmount from './EventAmount'

export type PointKind = 'open' | 'event' | 'close'

export interface ChartPoint {
  /** Midnight UTC of the point's date: the axis is a real time axis. */
  t: number
  date: string
  balance: number
  kind: PointKind
  description?: string
  amount?: number
}

export default function PointTooltip({
  active,
  point,
  currency,
}: {
  active?: boolean
  point?: ChartPoint
  currency: CurrencyCode
}) {
  if (!active || !point) return null
  const title =
    point.kind === 'open'
      ? 'Início do horizonte'
      : point.kind === 'close'
        ? 'Fim do horizonte'
        : point.description
  return (
    <div className="balance-tooltip" data-date={point.date}>
      <p className="balance-tooltip-date">{formatDate(point.date)}</p>
      <p className="balance-tooltip-title">{title}</p>
      {point.amount !== undefined && (
        <p className="balance-tooltip-amount">
          <EventAmount amount={point.amount} currency={currency} />
        </p>
      )}
      <p className="balance-tooltip-balance">
        Saldo: <Money value={point.balance} currency={currency} />
      </p>
    </div>
  )
}
