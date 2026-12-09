import type { StatementItem } from './types'

/**
 * What one statement row says about itself, in words the person can act on.
 *
 * Everything here is read from fields the API already decided (`status`,
 * `included`, `selectedCategoryId`, `duplicateStatus`, `duplicateOverride`,
 * `importable`). Nothing is recomputed: the rules mirror how the backend counts
 * its totals, so a row pill and a summary count cannot disagree.
 *
 * - `unmappedCategoryCount` is "pending, included, no category" -> UNCATEGORIZED.
 * - `includedPendingCount` is "importable" -> READY.
 * - `excludedCount` is "pending, left out" -> EXCLUDED.
 */
export type ItemStateKey =
  | 'READY'
  | 'UNCATEGORIZED'
  | 'EXCLUDED'
  | 'BLOCKED_DUPLICATE'
  | 'NEEDS_DECISION'
  | 'INVALID'
  | 'IMPORTED'
  | 'FAILED'
  | 'SKIPPED'
  | 'UNDONE'

export interface ItemDisplayState {
  key: ItemStateKey
  label: string
  /** A `.badge-*` modifier from the shared stylesheet. */
  badge: string
}

/** Statuses the backend still treats as waiting to be imported. */
function isPending(item: StatementItem): boolean {
  return item.status === 'READY' || item.status === 'FAILED' || item.status === 'SKIPPED'
}

export function itemDisplayState(item: StatementItem): ItemDisplayState {
  switch (item.status) {
    case 'IMPORTED':
      return { key: 'IMPORTED', label: 'Importado', badge: 'badge-positive' }
    case 'UNDONE':
      return { key: 'UNDONE', label: 'Desfeito', badge: 'badge-neutral' }
    case 'INVALID':
      return { key: 'INVALID', label: 'Inválido', badge: 'badge-negative' }
    default:
      break
  }

  if (isPending(item)) {
    if (!item.included) {
      return { key: 'EXCLUDED', label: 'Excluído', badge: 'badge-neutral' }
    }
    if (item.selectedCategoryId === null) {
      return { key: 'UNCATEGORIZED', label: 'Sem categoria', badge: 'badge-warning' }
    }
    if (item.duplicateStatus === 'EXACT_DUPLICATE') {
      return { key: 'BLOCKED_DUPLICATE', label: 'Duplicata bloqueada', badge: 'badge-negative' }
    }
    if (item.duplicateStatus === 'POSSIBLE_DUPLICATE' && !item.duplicateOverride) {
      return { key: 'NEEDS_DECISION', label: 'Requer decisão', badge: 'badge-warning' }
    }
  }

  if (item.status === 'FAILED') {
    return { key: 'FAILED', label: 'Falhou', badge: 'badge-negative' }
  }
  if (item.status === 'SKIPPED') {
    return { key: 'SKIPPED', label: 'Pulado', badge: 'badge-neutral' }
  }
  return { key: 'READY', label: 'Pronto', badge: 'badge-positive' }
}

/** True for a row that is waiting on a category (the backend's "unmapped"). */
export function isUncategorized(item: StatementItem): boolean {
  return isPending(item) && item.included && item.selectedCategoryId === null
}
