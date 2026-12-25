import type { ConvertedTotal, CurrencyCode, CurrencyTotals } from '../../lib/money'
import { addMonths } from '../../lib/month'
import { formatMonth } from '../../lib/format'
import { baseFigure } from '../reports/figures'
import type { AnnualReport, CategoryReport, FlowType, MonthReport } from '../reports/types'

/**
 * Display helpers for the six-month grid. They pick which of the API's figures a
 * cell shows; nothing is added, subtracted or converted here.
 */

/** The oldest year the report answers for. */
export const FIRST_REPORT_YEAR = 2000

export type Cell =
  | { kind: 'amount'; amount: number }
  /** Nothing to show: shown as a dash, never as zero. */
  | { kind: 'none' }
  /** The API could not convert it: said in place, with no partial sum. */
  | { kind: 'missing'; converted: ConvertedTotal | null | undefined }

export interface CategoryRow {
  key: string
  name: string
  type: FlowType
  cells: Cell[]
}

const NONE: Cell = { kind: 'none' }

/** The six months ending at `month`, oldest first. */
export function sixMonths(month: string): string[] {
  return [-5, -4, -3, -2, -1, 0].map((delta) => addMonths(month, delta))
}

/** "dezembro", without the year. */
export function monthWord(month: string): string {
  return formatMonth(month).replace(/ de \d{4}$/, '')
}

export function monthReport(
  reports: ReadonlyArray<AnnualReport | undefined>,
  month: string,
): MonthReport | undefined {
  const [year, number] = month.split('-').map(Number)
  return reports.find((report) => report?.year === year)?.months.find((entry) => entry.month === number)
}

/** Income or expense of a month. A side with no entry is a dash. */
export function sideCell(totals: CurrencyTotals, currency: CurrencyCode): Cell {
  if (totals.byCurrency.length === 0) return NONE
  return resultCell(totals, currency)
}

/** The result of a month that has entries. */
export function resultCell(totals: CurrencyTotals, currency: CurrencyCode): Cell {
  if (currency === totals.baseCurrency) {
    const figure = baseFigure(totals)
    return figure ? { kind: 'amount', amount: figure.amount } : { kind: 'missing', converted: totals.converted }
  }
  const entry = totals.byCurrency.find((line) => line.currency === currency)
  return entry ? { kind: 'amount', amount: entry.amount } : NONE
}

/** A month with no entry at all is a dash wherever it is shown, never a zero. */
export function monthResultCell(report: MonthReport | undefined, currency: CurrencyCode): Cell {
  if (!report || report.byCategory.length === 0) return NONE
  return resultCell(report.totals.monthResult, currency)
}

function categoryCell(
  category: CategoryReport | undefined,
  currency: CurrencyCode,
  base: CurrencyCode,
): Cell {
  if (!category) return NONE
  const own = category.nativeByCurrency.find((cell) => cell.currency === currency)
  if (currency !== base) return own ? { kind: 'amount', amount: own.amount } : NONE
  if (own && category.nativeByCurrency.length === 1) return { kind: 'amount', amount: own.amount }
  const converted = category.converted
  return converted && converted.status === 'COMPLETE' && converted.amount !== null
    ? { kind: 'amount', amount: converted.amount }
    : { kind: 'missing', converted }
}

const RANK: Record<Cell['kind'], number> = { amount: 0, missing: 1, none: 2 }

/** Largest first in the chosen (last) month; a display order only. */
function byChosenMonth(a: CategoryRow, b: CategoryRow): number {
  const left = a.cells[a.cells.length - 1] ?? NONE
  const right = b.cells[b.cells.length - 1] ?? NONE
  if (left.kind === 'amount' && right.kind === 'amount' && left.amount !== right.amount) {
    return right.amount - left.amount
  }
  return RANK[left.kind] - RANK[right.kind] || a.name.localeCompare(b.name, 'pt-BR')
}

/** Every category with a figure in the selected currency in any of the months. */
export function categoryRows(
  months: ReadonlyArray<MonthReport | undefined>,
  currency: CurrencyCode,
  base: CurrencyCode,
): CategoryRow[] {
  const found = new Map<string, { name: string; type: FlowType; byMonth: Array<CategoryReport | undefined> }>()
  months.forEach((month, index) => {
    for (const category of month?.byCategory ?? []) {
      const key = `${category.type}-${category.categoryId ?? 'none'}`
      const row = found.get(key) ?? { name: category.categoryName, type: category.type, byMonth: [] }
      row.name = category.categoryName
      row.byMonth[index] = category
      found.set(key, row)
    }
  })
  return [...found.entries()]
    .map(([key, row]) => ({
      key,
      name: row.name,
      type: row.type,
      cells: months.map((_, index) => categoryCell(row.byMonth[index], currency, base)),
    }))
    .filter((row) => row.cells.some((cell) => cell.kind !== 'none'))
    .sort(byChosenMonth)
}

/** The base currency first, then every other currency the figures hold. */
export function currenciesIn(base: CurrencyCode, totals: ReadonlyArray<CurrencyTotals>): CurrencyCode[] {
  const others = new Set<CurrencyCode>()
  for (const entry of totals) {
    for (const line of entry.byCurrency) {
      if (line.currency !== base) others.add(line.currency)
    }
  }
  return [base, ...[...others].sort()]
}
