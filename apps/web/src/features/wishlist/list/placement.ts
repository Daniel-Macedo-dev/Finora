import { formatDate } from '../../../lib/format'
import type { WishlistItemSummary } from '../types'

/*
 * Where each wish goes on the comparison chart. The only arithmetic here is the
 * price as a share of the item's own target, used to place a mark and to order
 * the rows: it is drawn, never printed, and it never decides whether a target was
 * reached. That verdict is the API's `targetReached`.
 */

export interface CurrentPrice {
  label: string
  value: number
  observed: boolean
}

/**
 * The one price a row leads with, by a fixed rule over fields the list already
 * has: the last observed price; when nothing was observed yet, the best purchase
 * option's nominal cost. The label says which one it is, so the two never pass
 * for each other. `observed` tells the row whether the API's `targetReached`
 * flag may sit beside the figure: the API computes that flag from the last
 * observed price, so it describes the observed figure and nothing else.
 */
export function currentPrice(item: WishlistItemSummary): CurrentPrice | null {
  if (item.latestObservedPrice !== null) {
    return {
      label: item.latestObservedOn
        ? `Observado em ${formatDate(item.latestObservedOn)}`
        : 'Preço observado',
      value: item.latestObservedPrice,
      observed: true,
    }
  }
  if (item.bestNominalCost !== null) {
    return { label: 'Melhor opção atual', value: item.bestNominalCost, observed: false }
  }
  return null
}

/** The API's verdict, only beside the observed price it was computed on. */
export function targetVerdict(item: WishlistItemSummary): boolean | null {
  return currentPrice(item)?.observed ? item.targetReached : null
}

/**
 * `reached` and `above` are the API's verdict on an observed price. `option` is a
 * purchase option's price and `pending` an observed price whose verdict is not
 * known yet (a queued edit moved the target): neither says anything.
 */
export type MarkKind = 'reached' | 'above' | 'option' | 'pending'

export interface PriceMark {
  kind: MarkKind
  /** Price divided by the item's target: 1 is the target line. */
  share: number
}

/** The mark of an item, or null when there is no price or no target to compare. */
export function priceMark(item: WishlistItemSummary): PriceMark | null {
  const current = currentPrice(item)
  if (current === null || item.targetPrice === null || item.targetPrice <= 0) return null
  const verdict = targetVerdict(item)
  let kind: MarkKind = 'pending'
  if (!current.observed) kind = 'option'
  else if (verdict === true) kind = 'reached'
  else if (verdict === false) kind = 'above'
  return { kind, share: current.value / item.targetPrice }
}

/** The scale runs from nothing to twice the target, so the line sits in the middle. */
export const SCALE_END = 2

/** Past the far end of the scale: the mark rests there and the row says so. */
export function isBeyond(mark: PriceMark): boolean {
  return mark.share > SCALE_END
}

/** What a row says in words about its place on the scale. */
export function scaleNotes(item: WishlistItemSummary): string[] {
  const current = currentPrice(item)
  const mark = priceMark(item)
  const notes: string[] = []
  if (mark && isBeyond(mark)) notes.push('Mais que o dobro do alvo')
  if (current && !current.observed) {
    notes.push(
      item.targetPrice === null ? 'Sem preço observado' : 'Sem preço observado: ainda sem veredito',
    )
  }
  return notes
}

export type GroupId = 'reached' | 'others' | 'unplaced' | 'done'

/**
 * The groups in the order they are read, each with its heading. A bought item
 * whose target was reached is counted above the list but sits in `done`, so the
 * first heading takes the count's words and says its items are still to buy.
 */
const GROUPS: { id: GroupId; title: string }[] = [
  { id: 'reached', title: 'Alvo atingido, falta comprar' },
  { id: 'others', title: 'Do mais perto ao mais longe do alvo' },
  { id: 'unplaced', title: 'Sem preço ou sem alvo' },
  { id: 'done', title: 'Comprados e arquivados' },
]

function groupOf(item: WishlistItemSummary): GroupId {
  if (item.status === 'PURCHASED' || item.status === 'ARCHIVED') return 'done'
  if (targetVerdict(item) === true) return 'reached'
  return priceMark(item) ? 'others' : 'unplaced'
}

/** How far the mark is from the line, on either side; no mark sorts last. */
function distance(item: WishlistItemSummary): number {
  const mark = priceMark(item)
  return mark ? Math.abs(mark.share - 1) : Number.MAX_VALUE
}

/** The rows in their groups, the nearest to the line first; empty groups are left out. */
export function groupRows<Row extends { item: WishlistItemSummary }>(rows: Row[]) {
  return GROUPS.map((group) => ({
    ...group,
    rows: rows
      .filter((row) => groupOf(row.item) === group.id)
      .sort((a, b) => distance(a.item) - distance(b.item)),
  })).filter((group) => group.rows.length > 0)
}
