import Money from '../../components/Money'
import { formatPercent } from '../../lib/format'
import type { CurrencyCode } from '../../lib/money'
import type { CardLimit, CreditCard } from './types'

/**
 * One of five identity hues, picked from the card's name so the same card is
 * always the same colour and two cards rarely share one. The hue only tints the
 * monogram's ring and wash; the letter is always full-contrast ink.
 */
function cardTone(seed: string): 1 | 2 | 3 | 4 | 5 {
  let hash = 0
  for (const char of seed.trim().toLowerCase()) {
    hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0
  }
  return ((hash % 5) + 1) as 1 | 2 | 3 | 4 | 5
}

/** First letter or digit of the issuer, else of the card's name. */
function cardInitial(card: Pick<CreditCard, 'name' | 'issuer'>): string {
  const source = card.issuer?.trim() ? card.issuer : card.name
  const match = source.match(/[\p{L}\p{N}]/u)
  return (match?.[0] ?? '•').toLocaleUpperCase('pt-BR')
}

/**
 * The card's identity: a rounded monogram of the issuer (or the name), tinted
 * with one of the five Caderno category hues. A closed card drops the hue for
 * the neutral one. Decorative: the name is always in text beside it, so it is
 * hidden from assistive technology.
 */
export function CardMark({
  card,
  muted = false,
}: {
  card: Pick<CreditCard, 'name' | 'issuer'>
  muted?: boolean
}) {
  return (
    <span className="cc-mark" data-tone={muted ? 'muted' : cardTone(card.name)} aria-hidden="true">
      {cardInitial(card)}
    </span>
  )
}

/**
 * Limit usage in one compact block: what is free, a bar for the share in use
 * and, unless the caller leaves it out, what is used of the whole limit. The bar
 * is a progressbar like the budgets' and goals': colour shifts with pressure but
 * every number is also in text.
 *
 * <p>All amounts are shown in the card's own currency, passed by the caller from
 * the card itself rather than read off `limit`: a card cached before
 * multi-currency was stamped with its currency at the top level only, and its
 * nested limit has none.
 *
 * <p>"Usado" and "Limite livre" are bare text beside their amount, in the same
 * element, so a reader (and a test) that looks the label up lands on the value.
 */
export default function CardUtilization({
  limit,
  currency,
  withUsed = true,
}: {
  limit: CardLimit
  currency: CurrencyCode
  withUsed?: boolean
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
      <div className="cc-utilization-free">
        <span className="cc-utilization-legend">
          Limite livre{' '}
          <Money value={limit.availableLimit} currency={currency} className="cc-available" />
        </span>
        <div
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          aria-valuetext={`${formatPercent(limit.utilizationPercent)} do limite em uso`}
          aria-label="Utilização do limite"
          className={`cc-bar ${tone}`}
        >
          <span className="cc-bar-fill" style={{ width: `${percent}%` }} />
        </div>
        {/* The bar shows the used share, so say it where no "Usado" line does. */}
        {!withUsed && (
          <span className="cc-utilization-legend cc-utilization-share">
            {formatPercent(limit.utilizationPercent)} usado
          </span>
        )}
      </div>
      {withUsed && (
        <p className="cc-usage">
          Usado <Money value={limit.usedLimit} currency={currency} /> de{' '}
          <Money value={limit.creditLimit} currency={currency} /> (
          {formatPercent(limit.utilizationPercent)})
        </p>
      )}
    </div>
  )
}
