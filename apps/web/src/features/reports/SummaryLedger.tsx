import { MissingRateNotice } from '../../components/CurrencyStat'
import Money from '../../components/Money'
import type { CurrencyTotals } from '../../lib/money'
import {
  baseFigure,
  collectRates,
  currencyName,
  foreignLines,
  incompleteConversion,
  lacksConversion,
} from './figures'
import RatesUsed from './RatesUsed'
import type { AnnualReport } from './types'

/** Shown under the figures: the cells of a category are rounded by group, the total is not. */
const DRIFT_NOTE =
  'A soma das categorias pode diferir do total em centavos por arredondamento por grupo.'

const BLOCKS: ReadonlyArray<{
  key: string
  label: string
  pick: (totals: AnnualReport['yearTotals']) => CurrencyTotals
  signed: boolean
}> = [
  { key: 'income', label: 'Receitas', pick: (totals) => totals.income, signed: false },
  { key: 'expense', label: 'Despesas', pick: (totals) => totals.expense, signed: false },
  { key: 'result', label: 'Resultado', pick: (totals) => totals.monthResult, signed: true },
]

/**
 * The year in three lines: what came in, what went out and what was left, each
 * led by its base-currency figure with the per-currency lines under it. One
 * notice for every incomplete conversion, one way out, and the quotations used.
 * The figures are the API's `yearTotals`; nothing is added up here.
 */
export default function SummaryLedger({ data }: { data: AnnualReport }) {
  const blocks = BLOCKS.map((block) => {
    const totals = block.pick(data.yearTotals)
    return { ...block, totals, base: baseFigure(totals), lines: foreignLines(totals) }
  })
  const allTotals = blocks.map((block) => block.totals)
  // The result's `converted` is the API's merged answer for income and expense.
  const { monthResult, income, expense } = data.yearTotals
  const missing = incompleteConversion([monthResult, income, expense])
  const rates = collectRates(allTotals.map((totals) => totals.converted))

  return (
    <section aria-labelledby="report-summary-title" className="report-summary-block">
      <h2 id="report-summary-title" className="report-summary-title">
        Resumo de {data.year}
      </h2>

      <table className="report-ledger">
        <caption className="visually-hidden">
          Receitas, despesas e resultado de {data.year}, em {data.baseCurrency} e por moeda
        </caption>
        <thead className="visually-hidden">
          <tr>
            <th scope="col">Total</th>
            <th scope="col">Moeda</th>
            <th scope="col">Valor</th>
          </tr>
        </thead>
        {blocks.map(({ key, label, totals, base, lines, signed }) => (
          <tbody key={key} className="report-ledger-group">
            <tr className="report-ledger-lead">
              <th scope="row">{label}</th>
              <td className="report-ledger-code">{base?.currency ?? totals.baseCurrency}</td>
              <td className="report-ledger-figure">
                {base ? (
                  <Money value={base.amount} currency={base.currency} signed={signed} />
                ) : (
                  <span className="report-unavailable">Total incompleto</span>
                )}
              </td>
            </tr>
            {lines.map((line) => (
              <tr key={line.currency} className="report-ledger-sub">
                <th scope="row">{currencyName(line.currency)}</th>
                <td className="report-ledger-code">{line.currency}</td>
                <td className="report-ledger-figure">
                  <Money value={line.amount} currency={line.currency} signed={signed} />
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>

      {missing ? (
        <div className="report-notice">
          <MissingRateNotice converted={missing} />
        </div>
      ) : (
        lacksConversion(allTotals) && (
          <p className="report-note" role="note">
            Sem total consolidado: converter as moedas estrangeiras para {data.baseCurrency} exige
            cotações, que ainda não existem no Finora.
          </p>
        )
      )}

      <RatesUsed rates={rates} label="Taxas usadas no ano" />

      <p className="report-note" role="note">
        {DRIFT_NOTE}
      </p>
    </section>
  )
}
