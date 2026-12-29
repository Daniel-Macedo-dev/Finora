import { ChevronDown } from 'lucide-react'
import { MissingRateNotice } from '../../components/CurrencyStat'
import Money from '../../components/Money'
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '../../components/ui/table'
import { formatMonth } from '../../lib/format'
import type { ConvertedTotal, CurrencyCode, CurrencyTotals } from '../../lib/money'
import { baseFigure, collectRates } from './figures'
import { monthKey, monthName } from './months'
import RatesUsed from './RatesUsed'
import type { CategoryReport, CurrencyCell, FlowType, MonthReport } from './types'

const SIDES: ReadonlyArray<{ type: FlowType; title: string; total: string }> = [
  { type: 'INCOME', title: 'Receitas', total: 'Total de receitas' },
  { type: 'EXPENSE', title: 'Despesas', total: 'Total de despesas' },
]

// A row header and its amounts start at the top and wrap (each amount stays
// whole). Below 640px the sheet lays the row out, so the cells take no padding.
const ROW_HEAD = 'h-auto align-top font-semibold whitespace-normal max-sm:p-0'
const ROW_VALUES = 'report-values align-top whitespace-normal max-sm:p-0'
// Below 640px the sheet tints the total's row itself; the pointer leaves it so.
const TOTAL_ROW = 'max-sm:hover:bg-muted'

/**
 * The converted figure of one currency line, or the honest reason there is none.
 * The amount exists only when the API said the line converted; otherwise the
 * missing pair is named, with the way to register it. A payload without
 * `converted` says so instead of inventing a value.
 */
function ConvertedFigure({ converted }: { converted: ConvertedTotal | null | undefined }) {
  if (!converted) {
    return <span className="currency-stat-note">Sem conversão disponível</span>
  }
  if (converted.status === 'COMPLETE' && converted.amount !== null) {
    return (
      <>
        <span className="report-eq" aria-hidden="true">
          =
        </span>
        <span className="visually-hidden">Convertido: </span>
        <Money value={converted.amount} currency={converted.currency} />
      </>
    )
  }
  return <MissingRateNotice converted={converted} />
}

/**
 * One currency of a category: the amount in its own currency and, only when that
 * currency is not the base one, the API's converted figure. The comparison is on
 * currency codes, so a base-currency line is never shown twice.
 */
function CurrencyLine({ cell, baseCurrency }: { cell: CurrencyCell; baseCurrency: CurrencyCode }) {
  return (
    <li className="report-line">
      <span className="report-line-native">
        <span className="currency-total-code">{cell.currency}</span>{' '}
        <Money value={cell.amount} currency={cell.currency} />
      </span>
      {cell.currency !== baseCurrency && (
        <span className="report-line-converted">
          <ConvertedFigure converted={cell.converted} />
        </span>
      )}
    </li>
  )
}

function CategoryRow({ category, baseCurrency }: { category: CategoryReport; baseCurrency: CurrencyCode }) {
  return (
    <TableRow>
      <TableHead scope="row" className={`report-category ${ROW_HEAD}`}>
        {category.categoryName}
      </TableHead>
      <TableCell colSpan={2} className={ROW_VALUES}>
        <ul className="report-lines">
          {category.nativeByCurrency.map((cell) => (
            <CurrencyLine key={cell.currency} cell={cell} baseCurrency={baseCurrency} />
          ))}
        </ul>
      </TableCell>
    </TableRow>
  )
}

/**
 * A month-level total: one line per currency the API grouped, and, when any of
 * them is foreign, the base-currency total beside them (or "Total incompleto").
 */
function TotalLines({ totals, signed = false }: { totals: CurrencyTotals; signed?: boolean }) {
  const base = baseFigure(totals)
  const entries =
    totals.byCurrency.length > 0
      ? totals.byCurrency
      : totals.baseComplete
        ? [{ amount: totals.baseTotal ?? 0, currency: totals.baseCurrency }]
        : []
  return (
    <ul className="report-lines">
      <li className="report-line report-line-total">
        <span className="report-line-native">
          {entries.map((entry) => (
            <span key={entry.currency} className="report-line-amount">
              <span className="currency-total-code">{entry.currency}</span>{' '}
              <Money value={entry.amount} currency={entry.currency} signed={signed} />
            </span>
          ))}
        </span>
        {!totals.baseComplete && (
          <span className="report-line-converted">
            {base ? (
              <>
                <span className="report-eq" aria-hidden="true">
                  =
                </span>
                <span className="visually-hidden">Total em {base.currency}: </span>
                <Money value={base.amount} currency={base.currency} signed={signed} />
              </>
            ) : (
              <span className="report-unavailable">Total incompleto</span>
            )}
          </span>
        )}
      </li>
    </ul>
  )
}

/** Same widths for every table of a month, so the original amounts line up across them. */
function Columns() {
  return (
    <colgroup>
      <col className="report-col-name" />
      <col className="report-col-value" />
      <col className="report-col-value" />
    </colgroup>
  )
}

interface MonthSectionProps {
  year: number
  baseCurrency: CurrencyCode
  report: MonthReport
  open: boolean
  onToggle: () => void
}

/**
 * One month with movement. The heading is a button that opens and closes the
 * month and carries the month's base-currency result, so a closed list still
 * reads as a ledger; it stays on screen while its month is.
 */
export default function MonthSection({ year, baseCurrency, report, open, onToggle }: MonthSectionProps) {
  const titleId = `report-month-${report.month}`
  const buttonId = `${titleId}-toggle`
  const regionId = `${titleId}-region`
  const title = formatMonth(monthKey(year, report.month))
  const result = baseFigure(report.totals.monthResult)
  const rates = collectRates([
    report.totals.income.converted,
    report.totals.expense.converted,
    report.totals.monthResult.converted,
    ...report.byCategory.flatMap((category) => [
      category.converted,
      ...category.nativeByCurrency.map((cell) => cell.converted),
    ]),
  ])

  return (
    <section aria-labelledby={titleId} className="report-month" data-open={open}>
      <h2 id={titleId} className="report-month-title">
        <button
          type="button"
          id={buttonId}
          className="report-month-toggle"
          aria-expanded={open}
          aria-controls={regionId}
          onClick={onToggle}
        >
          <ChevronDown size={18} aria-hidden="true" className="report-month-chevron" />
          <span className="report-month-name">{title}</span>
          <span className="report-month-result">
            <span className="report-month-result-label">Resultado</span>
            {result ? (
              <Money value={result.amount} currency={result.currency} signed />
            ) : (
              <span className="report-unavailable">Total incompleto</span>
            )}
          </span>
        </button>
      </h2>

      <div id={regionId} className="report-month-body" hidden={!open}>
        {SIDES.map(({ type, title: sideTitle, total }) => {
          const rows = report.byCategory.filter((category) => category.type === type)
          if (rows.length === 0) {
            return null
          }
          const totals = type === 'INCOME' ? report.totals.income : report.totals.expense
          return (
            <div key={type} className="report-side">
              <h3 className="report-side-title">{sideTitle}</h3>
              <Table className="data report-table caption-top">
                <caption className="visually-hidden">
                  {sideTitle} de {title}, por categoria e moeda
                </caption>
                <Columns />
                <TableHeader className="[&_tr]:border-b-0">
                  <TableRow className="hover:bg-transparent">
                    <TableHead scope="col">Categoria</TableHead>
                    <TableHead scope="col" className="num text-right">
                      Valor original
                    </TableHead>
                    <TableHead scope="col" className="num text-right">
                      Convertido para {baseCurrency}
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((category) => (
                    <CategoryRow
                      key={`${category.type}-${category.categoryId ?? 'none'}`}
                      category={category}
                      baseCurrency={baseCurrency}
                    />
                  ))}
                </TableBody>
                {/* The cells draw the total's rule and ground, not the group. */}
                <TableFooter className="border-t-0 bg-transparent">
                  <TableRow className={TOTAL_ROW}>
                    <TableHead scope="row" className={ROW_HEAD}>
                      {total}
                    </TableHead>
                    <TableCell colSpan={2} className={ROW_VALUES}>
                      <TotalLines totals={totals} />
                    </TableCell>
                  </TableRow>
                </TableFooter>
              </Table>
            </div>
          )
        })}

        <Table className="data report-table caption-top" containerClassName="report-result">
          <caption className="visually-hidden">Resultado de {title}</caption>
          <Columns />
          <TableBody>
            <TableRow className={TOTAL_ROW}>
              <TableHead scope="row" className={ROW_HEAD}>
                Resultado do mês
              </TableHead>
              <TableCell colSpan={2} className={ROW_VALUES}>
                <TotalLines totals={report.totals.monthResult} signed />
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>

        <RatesUsed rates={rates} label={`Taxas usadas em ${monthName(year, report.month)}`} />
      </div>
    </section>
  )
}
