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
 */
export function targetState(
  summary: PriceHistorySummary | undefined,
  currency: CurrencyCode,
): TargetState | null {
  if (!summary || summary.targetPrice == null || typeof summary.targetReached !== 'boolean') {
    return null
  }
  if (summary.targetReached) {
    return { reached: true, text: 'Preço alvo atingido.' }
  }
  const distance = summary.distanceToTarget
  return {
    reached: false,
    text:
      typeof distance === 'number' && distance > 0
        ? `Faltam ${formatMoney(distance, currency)} para o preço alvo.`
        : 'Preço alvo ainda não atingido.',
  }
}
