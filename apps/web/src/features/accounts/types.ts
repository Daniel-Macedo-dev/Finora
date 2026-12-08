import type { CurrencyCode, CurrencyTotals } from '../../lib/money'
import type { Account, AccountType } from '../shared/types'

export type { Account, AccountType }

/**
 * Body of `POST /accounts` and `PUT /accounts/{id}` (AccountDtos.AccountRequest).
 *
 * `currency` is only meaningful on create: the API refuses a different one on
 * update, because changing it would reinterpret every movement already
 * recorded against the account. An update therefore leaves it out.
 */
export interface AccountRequest {
  name: string
  type: AccountType
  openingBalance: number
  currency?: CurrencyCode
  archived?: boolean
}

/**
 * `GET /accounts/overview`: every account (archived included) plus balances
 * grouped by currency. There is deliberately no scalar total: reais, dollars
 * and yen are not addable.
 */
export interface AccountsOverview {
  accounts: Account[]
  /** Active accounts only: what the dashboard treats as available cash. */
  totals: CurrencyTotals
  /** Archived accounts, kept visible without being folded into available cash. */
  archivedTotals: CurrencyTotals
}
