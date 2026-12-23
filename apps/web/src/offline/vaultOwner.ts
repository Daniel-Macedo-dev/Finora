import type { AuthUser } from '../features/auth/types'
import type { VaultPayload } from './vaultCrypto'

export const OTHER_ACCOUNT_MESSAGE =
  'A sessão aberta no Finora pertence a outra conta. A cópia offline permaneceu bloqueada e não foi mesclada.'

/**
 * Whether someone else than the copy owner is signed in. An account that is not
 * known (never read, failed read) or nobody signed in is not another account.
 */
export function isOtherAccount(
  account: AuthUser | null | undefined,
  owner: VaultPayload['owner'],
): boolean {
  return account != null && account.id !== owner.id
}
