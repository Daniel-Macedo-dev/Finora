import type { Account } from '../shared/types'
import { accountKind } from './account-kind'

/**
 * Options of a destination-account select. A closed select shows one line and
 * never wraps, so an option is the account's name alone. Type and currency head
 * the group in the open list, which also tells two accounts of one name apart;
 * the field repeats them under the select once an account is chosen.
 */
export default function AccountOptions({ accounts }: { accounts: Account[] }) {
  const groups = new Map<string, Account[]>()
  for (const account of accounts) {
    const kind = accountKind(account)
    groups.set(kind, [...(groups.get(kind) ?? []), account])
  }
  return [...groups].map(([kind, members]) => (
    <optgroup key={kind} label={kind}>
      {members.map((account) => (
        <option key={account.id} value={account.id}>
          {account.name}
        </option>
      ))}
    </optgroup>
  ))
}
