import { Clock } from 'lucide-react'
import { Badge } from '../../components/ui/badge'
import type { AppliedRate } from '../../lib/money'
import { formatIsoDate, formatRate, staleSummaryText, staleText } from './figures'

/** The amber chip of a stale quotation: an icon and words, never colour alone. */
export function StaleChip({ text }: { text: string }) {
  return (
    // The words can be long: the badge grows and wraps instead of cutting them.
    <Badge className="h-auto min-h-5 shrink py-px whitespace-normal bg-warning-soft text-warning" data-kit="self">
      <Clock size={12} strokeWidth={2} aria-hidden="true" />
      {text}
    </Badge>
  )
}

interface RatesUsedProps {
  rates: AppliedRate[]
  /** "Taxas usadas em março", the disclosure's label. */
  label: string
}

/**
 * The quotations behind a block's converted figures, each listed once, in a
 * native disclosure so the long lines do not crowd the block. Staleness is the
 * API's (`stale`, `ageDays`); a stale quotation is flagged in the closed
 * summary as well, so it is never hidden behind a click.
 */
export default function RatesUsed({ rates, label }: RatesUsedProps) {
  if (rates.length === 0) {
    return null
  }
  const stale = rates.filter((rate) => rate.stale)
  return (
    <details className="report-rates">
      <summary className="report-rates-summary">
        <span className="report-rates-label">
          {label} ({rates.length})
        </span>
        {stale.length > 0 && <StaleChip text={staleSummaryText(stale)} />}
      </summary>
      <ul className="report-rates-list">
        {rates.map((rate) => (
          <li key={`${rate.from}-${rate.to}-${rate.rateDate}-${rate.rate}`}>
            <span>
              {rate.from} para {rate.to}: convertido à taxa {formatRate(rate.rate)} de{' '}
              {formatIsoDate(rate.rateDate)}
            </span>
            {rate.stale && <StaleChip text={staleText(rate)} />}
          </li>
        ))}
      </ul>
    </details>
  )
}
