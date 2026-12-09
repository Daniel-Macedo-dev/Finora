import type { VaultState } from '../../offline/VaultProvider'

/**
 * Whether this device holds an offline copy that can be deleted. The danger zone
 * of the settings screen, its entry in the section index and the offline
 * controls all answer this the same way, so the answer lives in one place.
 */
export function hasLocalCopy(state: VaultState): boolean {
  return state !== 'ABSENT' && state !== 'LOADING'
}
