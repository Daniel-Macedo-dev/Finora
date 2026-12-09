import type { CurrencyCode, CurrencyTotals } from '../../lib/money'
import type { TransactionType } from '../shared/types'

/**
 * `INCOMPLETE` is not a fourth severity — it is the absence of an answer.
 *
 * A category holding spending in a currency the budget is not denominated in
 * cannot be scored without a rate for every day of spending: treating that
 * spending as zero would let a genuinely blown budget report as HEALTHY.
 *
 * `RATE_STALE` is the other absence: every value is known and shown, but the
 * rate that converted foreign spending is older than 30 days, so the server
 * gives no verdict. The web never derives one itself.
 */
export type BudgetStatus = 'HEALTHY' | 'WARNING' | 'EXCEEDED' | 'INCOMPLETE' | 'RATE_STALE'

export interface Budget {
  id: number
  month: string
  category: { id: number; name: string; type: TransactionType }
  limitAmount: number
  /** Base currency; `limitAmount` and `consumedAmount` are denominated in it. */
  currency: CurrencyCode
  /**
   * Foreign spending converted into the base currency by the server; a floor
   * rather than a total when `status` is INCOMPLETE.
   */
  consumedAmount: number
  /**
   * Every expense in this category and month, grouped by its own currency.
   * `consumedTotals.converted` is optional: an offline cache written before
   * exchange rates has no such key and renders as native-only.
   */
  consumedTotals: CurrencyTotals
  /** Null when consumption is incomplete; filled when `status` is RATE_STALE. */
  remainingAmount: number | null
  /** Null when consumption is incomplete; filled when `status` is RATE_STALE. */
  percentUsed: number | null
  status: BudgetStatus
  /** Optimistic version; an offline edit sends the one the user actually saw. */
  version: number
}

export interface BudgetSummary {
  month: string
  baseCurrency: CurrencyCode
  totalLimit: number
  totalConsumed: number
  consumedTotals: CurrencyTotals
  /** Null when any budget's consumption is incomplete or its rate is stale. */
  totalRemaining: number | null
  /** Null when any budget's consumption is incomplete or its rate is stale. */
  percentUsed: number | null
  exceededCount: number
  warningCount: number
  incompleteCount: number
  /**
   * Budgets converted with a rate older than 30 days. Optional because a
   * summary cached offline before exchange rates does not carry it.
   */
  staleCount?: number
  budgets: Budget[]
}

export interface BudgetRequest {
  month: string
  categoryId: number
  limitAmount: number
}
