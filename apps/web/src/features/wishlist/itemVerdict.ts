import { formatMoney, type CurrencyCode } from '../../lib/money'
import type { PriceHistorySummary, PurchaseOption } from './types'

/**
 * The option the API calls the best one: the one whose cost is the summary's
 * `bestCurrentOptionCost`. Nothing is compared here; the page only finds the row
 * that carries the figure the server already chose. Queued options (negative id)
 * are never marked: their cost is a local projection, not the server's figure.
 */
export function findBestOption(
  options: readonly PurchaseOption[],
  summary: PriceHistorySummary | undefined,
): PurchaseOption | null {
  const best = summary?.bestCurrentOptionCost
  if (typeof best !== 'number') return null
  return options.find((option) => option.id > 0 && option.nominalCost === best) ?? null
}

/** How the item stands against its target, as the API states it; null when there is nothing to say. */
export interface TargetState {
  reached: boolean
  text: string
}

/**
 * The target half of the verdict. An item without a target says nothing: no
 * "no target set" line, no empty placeholder.
 *
 * The API computes `targetReached` and `distanceToTarget` from the LATEST OBSERVED
 * price, not from the best current option. So the sentence names that price beside
 * them. With no observation the server falls back to the best current option, and
 * the sentence says so in the words of the history summary (PriceSummary).
 */
export function targetState(
  summary: PriceHistorySummary | undefined,
  currency: CurrencyCode,
): TargetState | null {
  if (!summary || summary.targetPrice == null || typeof summary.targetReached !== 'boolean') {
    return null
  }
  const distance = summary.distanceToTarget
  const missing = typeof distance === 'number' && distance > 0 ? distance : null
  const observed = summary.latestObservedBestCost

  if (typeof observed === 'number') {
    const lead = `Último preço observado ${formatMoney(observed, currency)}`
    if (summary.targetReached) return { reached: true, text: `${lead}. Preço alvo atingido.` }
    return {
      reached: false,
      text:
        missing !== null
          ? `${lead} · faltam ${formatMoney(missing, currency)} para o alvo.`
          : `${lead} · preço alvo ainda não atingido.`,
    }
  }

  const basis = ' · com base na melhor opção atual.'
  if (summary.targetReached) return { reached: true, text: `Preço alvo atingido${basis}` }
  return {
    reached: false,
    text:
      missing !== null
        ? `Faltam ${formatMoney(missing, currency)} para o alvo${basis}`
        : `Preço alvo ainda não atingido${basis}`,
  }
}
