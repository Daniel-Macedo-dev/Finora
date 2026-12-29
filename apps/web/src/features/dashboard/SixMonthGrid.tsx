import { CircleAlert } from 'lucide-react'
import { Link } from 'react-router-dom'
import Money from '../../components/Money'
import { Alert, AlertTitle } from '../../components/ui/alert'
import { Button } from '../../components/ui/button'
import { WRAPS } from '../../components/buttonClasses'
import { Skeleton } from '../../components/ui/skeleton'
import { formatMonth } from '../../lib/format'
import type { CurrencyCode } from '../../lib/money'
import { currentMonth } from '../../lib/month'
import type { MonthReport } from '../reports/types'
import { categoryRows, monthResultCell, sideCell, type Cell, type CategoryRow } from './monthGrid'

const TOTAL_ROWS = [
  { key: 'income', label: 'Entrou' },
  { key: 'expense', label: 'Saiu' },
  { key: 'monthResult', label: 'Sobrou' },
] as const

interface SixMonthGridProps {
  /** The six months shown, oldest first; the last one is the chosen month. */
  months: string[]
  reports: Array<MonthReport | undefined>
  currency: CurrencyCode
  baseCurrency: CurrencyCode
  loading: boolean
  onSelect: (month: string) => void
}

function Figure({
  cell,
  currency,
  signed = false,
  about,
}: {
  cell: Cell
  currency: CurrencyCode
  signed?: boolean
  about: string
}) {
  if (cell.kind === 'amount') return <Money value={cell.amount} currency={currency} signed={signed} />
  if (cell.kind === 'none') {
    return (
      <>
        <span aria-hidden="true">—</span>
        <span className="visually-hidden">Sem lançamento</span>
      </>
    )
  }
  // An older payload carries no conversion at all: say so, without claiming a rate is missing.
  if (!cell.converted) return <span className="month-grid-unconverted">Sem conversão</span>
  const pairs = [...new Set(cell.converted.missing.map((gap) => `${gap.from} para ${gap.to}`))]
  return (
    <Link
      to="/exchange-rates"
      className="month-grid-missing"
      aria-label={`Sem cotação${pairs.length ? ` de ${pairs.join(', ')}` : ''}: ${about}`}
    >
      Sem cotação
    </Link>
  )
}

/**
 * Where the money went: the six months as columns, what came in, went out and
 * was left, then each category, largest first in the chosen month.
 */
export default function SixMonthGrid({
  months,
  reports,
  currency,
  baseCurrency,
  loading,
  onSelect,
}: SixMonthGridProps) {
  const chosen = months[months.length - 1] as string
  const today = currentMonth()
  const rows = categoryRows(reports, currency, baseCurrency)
  const expenses = rows.filter((row) => row.type === 'EXPENSE')
  const incomes = rows.filter((row) => row.type === 'INCOME')
  const tint = (month: string) => (month === chosen ? 'month-grid-chosen' : undefined)
  // The report stops at the current year: a later month has nothing to compare
  // yet, which is not the same as a month with no entry.
  const notYet = (month: string) => month.slice(0, 4) > today.slice(0, 4)

  function totalCell(report: MonthReport | undefined, key: (typeof TOTAL_ROWS)[number]['key']): Cell {
    // A month with no entry at all is a dash in every row, never a zero.
    if (key === 'monthResult') return monthResultCell(report, currency)
    if (!report || report.byCategory.length === 0) return { kind: 'none' }
    return sideCell(report.totals[key], currency)
  }

  const categoryRow = (row: CategoryRow) => (
    <tr key={row.key}>
      <th scope="row">{row.name}</th>
      {months.map((month, index) => (
        <td key={month} className={tint(month)}>
          {notYet(month) ? (
            // Said aloud in every cell; on screen the total rows are enough.
            <span className="visually-hidden">Ainda sem comparação</span>
          ) : (
            <Figure
              cell={row.cells[index] ?? { kind: 'none' }}
              currency={currency}
              about={`${row.name}, ${formatMonth(month)}`}
            />
          )}
        </td>
      ))}
    </tr>
  )

  return (
    <>
      {loading && (
        <p className="visually-hidden" role="status">
          Carregando a comparação entre meses…
        </p>
      )}
      <table className="month-grid" aria-busy={loading}>
        <caption className="visually-hidden">
          Entradas, saídas, sobra e categorias nos seis meses até {formatMonth(chosen)}, em {currency}
        </caption>
        <thead data-reads-only>
          <tr>
            <th scope="col">
              <span className="visually-hidden">Linha</span>
            </th>
            {months.map((month) => {
              const soFar = month === chosen && month === today
              return (
                <th key={month} scope="col" className={tint(month)}>
                  <button
                    type="button"
                    className="month-grid-month"
                    aria-pressed={month === chosen}
                    aria-label={`${formatMonth(month)}${soFar ? ', até hoje' : ''}`}
                    onClick={() => onSelect(month)}
                  >
                    <span>{formatMonth(month).slice(0, 3)}</span>
                    <span className="month-grid-sub">{soFar ? 'até hoje' : month.slice(0, 4)}</span>
                  </button>
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody className="month-grid-totals">
          {TOTAL_ROWS.map(({ key, label }) => (
            <tr key={key}>
              <th scope="row">{label}</th>
              {months.map((month, index) => (
                <td key={month} className={tint(month)}>
                  {notYet(month) ? (
                    <span className="month-grid-ahead">Ainda sem comparação</span>
                  ) : loading && !reports[index] ? (
                    // Not the kit's `bg-muted`: it is the chosen column's own tint.
                    <Skeleton className="skeleton month-grid-skeleton bg-(--bg-inset)" aria-hidden="true" />
                  ) : (
                    <Figure
                      cell={totalCell(reports[index], key)}
                      currency={currency}
                      signed={key === 'monthResult'}
                      about={`${label}, ${formatMonth(month)}`}
                    />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
        {!loading && expenses.length > 0 && <tbody>{expenses.map(categoryRow)}</tbody>}
        {!loading && incomes.length > 0 && (
          <tbody>
            <tr className="month-grid-group">
              <th scope="colgroup" colSpan={months.length}>
                Entradas por categoria
              </th>
              {/* The chosen month is the last column: its tint does not break here. */}
              <td className={tint(chosen)} />
            </tr>
            {incomes.map(categoryRow)}
          </tbody>
        )}
      </table>
    </>
  )
}

/** The grid's own failure: the sentence above it stays. */
export function MonthGridUnavailable({ offline, onRetry }: { offline: boolean; onRetry: () => void }) {
  return (
    <Alert variant="destructive" className="gap-y-1" data-kit="" data-reads-only>
      <CircleAlert aria-hidden="true" />
      <AlertTitle>Não foi possível comparar os meses.</AlertTitle>
      <p className="col-start-2 text-sm text-muted-foreground">
        {offline
          ? 'A comparação entre meses precisa do Finora respondendo.'
          : 'O resultado do mês acima continua valendo.'}
      </p>
      <div className="col-start-2 mt-1">
        <Button
          type="button"
          variant="outline"
          className={`${WRAPS} text-foreground`}
          onClick={onRetry}
        >
          Tentar novamente
        </Button>
      </div>
    </Alert>
  )
}
