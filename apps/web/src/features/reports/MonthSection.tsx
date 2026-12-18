import CurrencyTotal from '../../components/CurrencyTotal'
import { ConvertedRateNote, MissingRateNotice } from '../../components/CurrencyStat'
import Money from '../../components/Money'
import { formatMonth } from '../../lib/format'
import type { ConvertedTotal } from '../../lib/money'
import { monthKey } from './months'
import type { CategoryReport, FlowType, MonthReport } from './types'

const SIDES: ReadonlyArray<{ type: FlowType; title: string }> = [
  { type: 'INCOME', title: 'Receitas' },
  { type: 'EXPENSE', title: 'Despesas' },
]

/**
 * The converted figure of a category, or the honest reason there is none. The
 * amount exists only when the API said every currency of the category converted;
 * otherwise the missing pairs are named, with the way to register them. A
 * payload without `converted` falls back to saying so, never to a made-up value.
 */
function ConvertedCell({ converted }: { converted: ConvertedTotal | null | undefined }) {
  if (!converted) {
    return <span className="currency-stat-note">Sem conversão disponível</span>
  }
  if (converted.status === 'COMPLETE' && converted.amount !== null) {
    return (
      <span className="currency-stat-native">
        <Money value={converted.amount} currency={converted.currency} />
        <ConvertedRateNote converted={converted} />
      </span>
    )
  }
  return <MissingRateNotice converted={converted} />
}

function CategoryRows({ categories }: { categories: CategoryReport[] }) {
  return (
    <>
      {categories.map((category) => (
        <tr key={`${category.type}-${category.categoryId ?? 'none'}`}>
          <td data-label="Categoria" className="report-category">
            {category.categoryName}
          </td>
          <td data-label="Valor original" data-show-label className="num report-native">
            <ul className="report-native-list">
              {category.nativeByCurrency.map((cell) => (
                <li key={cell.currency}>
                  <span className="currency-total-code">{cell.currency}</span>{' '}
                  <Money value={cell.amount} currency={cell.currency} />
                </li>
              ))}
            </ul>
          </td>
          <td data-label="Convertido" data-show-label className="num report-converted">
            <ConvertedCell converted={category.converted} />
          </td>
        </tr>
      ))}
    </>
  )
}

interface MonthSectionProps {
  year: number
  report: MonthReport
}

/** One month with movement: its categories on each side, then its totals. */
export default function MonthSection({ year, report }: MonthSectionProps) {
  const titleId = `report-month-${report.month}`
  const title = formatMonth(monthKey(year, report.month))
  return (
    <section aria-labelledby={titleId} className="report-month">
      <h2 id={titleId} className="report-month-title">
        {title}
      </h2>

      {SIDES.map(({ type, title: sideTitle }) => {
        const rows = report.byCategory.filter((category) => category.type === type)
        if (rows.length === 0) {
          return null
        }
        return (
          <div key={type} className="report-side">
            <h3 className="report-side-title">{sideTitle}</h3>
            <div className="table-wrap">
              <table className="data reflow report-table">
                <caption className="visually-hidden">
                  {sideTitle} de {title}, por categoria e moeda
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Categoria</th>
                    <th scope="col" className="num">
                      Valor original
                    </th>
                    <th scope="col" className="num">
                      Convertido
                    </th>
                  </tr>
                </thead>
                <tbody>
                  <CategoryRows categories={rows} />
                </tbody>
              </table>
            </div>
          </div>
        )
      })}

      <div className="report-month-totals">
        <CurrencyTotal label="Receitas do mês" totals={report.totals.income} />
        <CurrencyTotal label="Despesas do mês" totals={report.totals.expense} />
        <CurrencyTotal label="Resultado do mês" totals={report.totals.monthResult} />
      </div>
    </section>
  )
}
