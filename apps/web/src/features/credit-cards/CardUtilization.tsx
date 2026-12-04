import { formatPercent } from '../../lib/format'
import { formatMoney, type CurrencyCode } from '../../lib/money'
import type { CardLimit } from './types'

/**
 * Limit usage meter. Uses the ARIA meter pattern so screen readers announce
 * the utilization; color shifts with pressure but the numbers carry the truth.
 *
 * <p>Both amounts are shown in the card's own currency, passed by the caller
 * from the card itself rather than read off `limit`: a card cached before
 * multi-currency was stamped with its currency at the top level only, and its
 * nested limit has none.
 */
export default function CardUtilization({
  limit,
  currency,
}: {
  limit: CardLimit
  currency: CurrencyCode
}) {
  const percent = Math.max(0, Math.min(limit.utilizationPercent, 100))
  const tone =
    limit.utilizationPercent >= 90
      ? 'cc-meter-danger'
      : limit.utilizationPercent >= 70
        ? 'cc-meter-warning'
        : 'cc-meter-ok'
  return (
    <div className="cc-utilization">
      <div
        role="meter"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(limit.utilizationPercent, 100)}
        aria-valuetext={`${formatPercent(limit.utilizationPercent)} do limite em uso`}
        aria-label="Utilização do limite"
        className="cc-meter"
      >
        <span className={`cc-meter-fill ${tone}`} style={{ width: `${percent}%` }} />
      </div>
      <div className="cc-utilization-legend">
        <span>
          Usado <strong>{formatMoney(limit.usedLimit, currency)}</strong>
        </span>
        <span>
          Disponível <strong>{formatMoney(limit.availableLimit, currency)}</strong>
        </span>
        <span>{formatPercent(limit.utilizationPercent)}</span>
      </div>
    </div>
  )
}
