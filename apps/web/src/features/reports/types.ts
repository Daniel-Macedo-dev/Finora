import type { ConvertedTotal, CurrencyCode, CurrencyTotals } from '../../lib/money'

/** Which side of the ledger a category is on. */
export type FlowType = 'INCOME' | 'EXPENSE'

/**
 * What a category holds in one currency: the exact native sum and its own
 * conversion. `converted` is optional because the screen must keep working
 * with a payload that predates exchange rates.
 */
export interface CurrencyCell {
  currency: CurrencyCode
  amount: number
  converted?: ConvertedTotal | null
}

export interface CategoryReport {
  /** Null for the fixed "Sem categoria" bucket. */
  categoryId: number | null
  categoryName: string
  type: FlowType
  nativeByCurrency: CurrencyCell[]
  /** The sum of the cells' conversions: an amount only when every cell is complete. */
  converted?: ConvertedTotal | null
}

export interface ReportTotals {
  income: CurrencyTotals
  expense: CurrencyTotals
  monthResult: CurrencyTotals
}

export interface MonthReport {
  /** 1 to 12. */
  month: number
  byCategory: CategoryReport[]
  totals: ReportTotals
}

/** Mirrors the backend `AnnualReportResponse`. The screen shows it and computes nothing. */
export interface AnnualReport {
  year: number
  baseCurrency: CurrencyCode
  months: MonthReport[]
  yearTotals: ReportTotals
}
