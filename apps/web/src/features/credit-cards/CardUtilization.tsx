import Money from '../../components/Money'
import { formatPercent } from '../../lib/format'
import type { CurrencyCode } from '../../lib/money'
import type { CardLimit } from './types'

/**
 * Limit usage, written as a sentence of numbers: what is used (the serif figure
 * tier), "de" the limit, a bar that says the same in length, then the share and
 * what is left. The bar is a progressbar like the budgets' and goals': colour
 * shifts with pressure but every number is also in text.
 *
 * <p>All amounts are shown in the card's own currency, passed by the caller from
 * the card itself rather than read off `limit`: a card cached before
 * multi-currency was stamped with its currency at the top level only, and its
 * nested limit has none.
 *
 * <p>"Usado" and "Disponível" are bare text beside their amount, in the same
 * element, so a reader (and a test) that looks the label up lands on the value.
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
      ? 'cc-bar-danger'
      : limit.utilizationPercent >= 70
        ? 'cc-bar-warning'
        : 'cc-bar-ok'
  return (
    <div className="cc-utilization">
      <div className="cc-usage-row">
        <p className="cc-usage">
          Usado
          <Money value={limit.usedLimit} currency={currency} className="t-figure" />
        </p>
        <p className="cc-usage-of">
          de <Money value={limit.creditLimit} currency={currency} />
        </p>
      </div>
      <div
        role="progressbar"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(limit.utilizationPercent, 100)}
        aria-valuetext={`${formatPercent(limit.utilizationPercent)} do limite em uso`}
        aria-label="Utilização do limite"
        className={`cc-bar ${tone}`}
      >
        <span className="cc-bar-fill" style={{ width: `${percent}%` }} />
      </div>
      <div className="cc-utilization-legend">
        <span>{formatPercent(limit.utilizationPercent)} do limite</span>
        <span>
          Disponível <Money value={limit.availableLimit} currency={currency} className="cc-available" />
        </span>
      </div>
    </div>
  )
}
