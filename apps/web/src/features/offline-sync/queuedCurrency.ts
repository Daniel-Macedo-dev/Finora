import { isCurrencyCode, type CurrencyCode } from '../../lib/money'
import { LEGACY_BASE_CURRENCY, type OutboxEntry } from '../../offline/outbox/types'

/**
 * The currency a queued creation is denominated in: the one it names, else the
 * base stamped on it, else `unstamped`. That last one is the legacy base, which
 * is how the server reads an entry with no stamp; today's base never is.
 */
export function queuedCurrency(
  entry: Pick<OutboxEntry, 'payload' | 'baseCurrency'>,
  unstamped: CurrencyCode = LEGACY_BASE_CURRENCY,
): CurrencyCode {
  const chosen = (entry.payload as { currency?: unknown }).currency
  if (isCurrencyCode(chosen)) return chosen
  return isCurrencyCode(entry.baseCurrency) ? entry.baseCurrency : unstamped
}
