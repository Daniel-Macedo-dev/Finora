import { currencyLabel } from '../../lib/money'
import { ACCOUNT_TYPE_LABELS, type Account } from '../shared/types'

/** Type and currency of an account: what an account option leaves out of its own text. */
export function accountKind(account: Account): string {
  return `${ACCOUNT_TYPE_LABELS[account.type]} • ${currencyLabel(account.currency)}`
}
