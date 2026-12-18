import {
  CheckCircle2,
  AlertTriangle,
  Clock,
  Info,
  ShieldCheck,
  ShieldAlert,
} from 'lucide-react'
import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import Money from '../../components/Money'
import { formatDate, formatPercent } from '../../lib/format'
import { currencyLabel, formatMoney, type AppliedRate, type CurrencyCode } from '../../lib/money'
import type {
  AvailablePurchaseAnalysis,
  OptionAnalysis,
  PurchaseAnalysis,
  RecommendationType,
  StaleRatePurchaseAnalysis,
  UnavailablePurchaseAnalysis,
} from './types'
import './AnalysisPanel.css'

const RECOMMENDATION_META: Record<
  RecommendationType,
  { label: string; badge: string; icon: typeof CheckCircle2 }
> = {
  BUY_CASH: { label: 'Comprar à vista', badge: 'badge-positive', icon: CheckCircle2 },
  BUY_INSTALLMENT: { label: 'Comprar parcelado', badge: 'badge-positive', icon: CheckCircle2 },
  WAIT: { label: 'Aguardar', badge: 'badge-warning', icon: Clock },
  NO_OPTIONS: { label: 'Sem opções', badge: 'badge-neutral', icon: Info },
}

/**
 * The analysis needs to compare amounts that are not comparable.
 *
 * <p>Rendered instead of — never alongside — the recommendation, so no
 * conclusion, badge or figure derived from mixed currencies can appear. The
 * item, its options and its price history stay on the page around this panel;
 * only the financial verdict is withheld, and the reason is stated plainly
 * rather than left as an error.
 */
function UnavailableAnalysis({ analysis }: { analysis: UnavailablePurchaseAnalysis }) {
  return (
    <div className="analysis">
      <section className="analysis-unavailable" aria-label="Análise indisponível">
        {/* A heading, like the available panel's sections: this state is part of
            the page outline, not a stray paragraph a screen-reader user has to
            scroll past the analysis to discover. */}
        <h3 className="analysis-unavailable-title">
          <Info size={16} aria-hidden="true" /> Análise financeira indisponível
        </h3>
        <p className="analysis-explanation">
          Esta análise precisa comparar valores em moedas diferentes. O Finora ainda não possui
          cotações para fazer essa conversão sem distorcer os resultados.
        </p>
        <dl className="analysis-unavailable-currencies">
          <div>
            <dt>Moeda do item</dt>
            <dd>{currencyLabel(analysis.itemCurrency)}</dd>
          </div>
          <div>
            <dt>Sua moeda base</dt>
            <dd>{currencyLabel(analysis.baseCurrency)}</dd>
          </div>
          {analysis.missingCurrencies.length > 0 && (
            <div>
              <dt>Precisaria converter</dt>
              <dd>{analysis.missingCurrencies.join(', ')}</dd>
            </div>
          )}
        </dl>
        {analysis.unavailableReasons.length > 0 && (
          <ul className="analysis-unavailable-reasons">
            {analysis.unavailableReasons.map((reason) => (
              <li key={reason.code}>{reason.message}</li>
            ))}
          </ul>
        )}
        <p className="analysis-unavailable-note">
          As opções de compra e o histórico de preços continuam disponíveis nesta página.
        </p>
      </section>
    </div>
  )
}

export default function AnalysisPanel({ analysis }: { analysis: PurchaseAnalysis }) {
  if (analysis.availability === 'EXCHANGE_RATE_REQUIRED') {
    return <UnavailableAnalysis analysis={analysis} />
  }
  return <ConvertedAnalysis analysis={analysis} />
}

/**
 * "5.4321000000" from the API (ten decimals), "5,4321" on screen: trailing zeros
 * dropped, never fewer than two decimals. The digits are shown as the server
 * sent them, never re-rounded through a number.
 */
function formatRate(rate: string): string {
  const [whole, fraction = ''] = rate.split('.')
  const trimmed = fraction.replace(/0+$/, '').padEnd(2, '0')
  return `${whole},${trimmed}`
}

/**
 * How long after its date the quotation was used. `ageDays` is counted from the
 * moment of use, which for a history figure is the transaction's own day and not
 * today, so nothing here claims the quotation is from "today".
 */
function formatAge(days: number): string {
  if (days === 0) return 'usada no próprio dia da cotação'
  return `usada ${days} ${days === 1 ? 'dia' : 'dias'} depois da cotação`
}

/**
 * The quotations behind every converted figure: which pair, which rate, which
 * day and how old. A rate in the 8–30 day window is flagged; the one that
 * withheld the verdict is flagged louder. Nothing is shown when nothing was
 * converted.
 */
function AppliedRates({
  rates,
  children,
}: {
  rates: AppliedRate[]
  /** What the quotations mean for the figures above (which currency is which). */
  children?: ReactNode
}) {
  if (rates.length === 0) return null
  return (
    <section aria-label="Cotações aplicadas">
      <h3 className="analysis-section-title">Cotações aplicadas</h3>
      {children}
      <ul className="analysis-rates">
        {rates.map((rate) => (
          <li key={`${rate.from}-${rate.to}-${rate.rateDate}`}>
            <span className="analysis-rate-pair">
              {rate.from} → {rate.to}
            </span>{' '}
            <strong>{formatRate(rate.rate)}</strong> em {formatDate(rate.rateDate)} (
            {formatAge(rate.ageDays)})
            {rate.actionableBlocked ? (
              <span className="badge badge-negative">Desatualizada</span>
            ) : rate.stale ? (
              <span className="badge badge-warning">Confira</span>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  )
}

/**
 * The analysis with every figure converted. Two kinds of amount live here and
 * are never added together: the option's own figures, in the item's currency,
 * and what is compared with the owner's cash, in the base currency. When the
 * two currencies differ, each option's nominal cost shows both, apart.
 *
 * `RATE_STALE` renders the same figures but, in place of the recommendation,
 * states which rate is too old: the type of that variant has no recommendation
 * to render.
 */
function ConvertedAnalysis({
  analysis,
}: {
  analysis: AvailablePurchaseAnalysis | StaleRatePurchaseAnalysis
}) {
  const base: CurrencyCode = analysis.baseCurrency
  const itemCurrency: CurrencyCode = analysis.itemCurrency
  const foreign = itemCurrency !== base
  const assumptions = analysis.assumptions
  const recommendation = analysis.availability === 'AVAILABLE' ? analysis.recommendation : null
  const recommendedId = recommendation?.recommendedOptionId ?? null
  const recommendedOption =
    recommendedId === null
      ? null
      : (analysis.options.find((option) => option.optionId === recommendedId) ?? null)

  // Which currency is which: said once. With rates to cite it sits in their block;
  // a converted item that somehow cites none keeps it above its table. An item in
  // the base currency converted nothing and has no such sentence at all.
  const currencyNote = foreign ? (
    <p className="analysis-currency-note">
      Valores das opções em <strong>{currencyLabel(itemCurrency)}</strong>; caixa após a compra e
      conversões em <strong>{currencyLabel(base)}</strong>.
    </p>
  ) : null
  const ratesCited = analysis.appliedRates.length > 0

  return (
    <div className="analysis">
      {recommendation ? (
        <RecommendationBlock
          recommendation={recommendation}
          recommendedOption={recommendedOption}
          base={base}
        />
      ) : analysis.availability === 'RATE_STALE' ? (
        <section className="analysis-stale" aria-label="Recomendação indisponível">
          <h3 className="analysis-unavailable-title">
            <Clock size={16} aria-hidden="true" /> Recomendação indisponível: cotação desatualizada
          </h3>
          {analysis.unavailableReasons.map((reason) => (
            <p key={reason.code} className="analysis-explanation" role="status">
              {reason.message}
            </p>
          ))}
          <p className="analysis-unavailable-note">
            Os valores abaixo seguem a última cotação cadastrada.{' '}
            <Link to="/exchange-rates">Atualizar o câmbio</Link> libera a recomendação.
          </p>
        </section>
      ) : null}

      {analysis.options.length > 0 && (
        <section aria-label="Comparação de opções">
          <h3 className="analysis-section-title">Comparação das opções</h3>
          {!ratesCited && currencyNote}
          {/* A real table on a wide column; below that every row is a ledger
              entry (name and cost on top, the other figures as label and value
              lines). The cost column is never hidden and the header row is only
              clipped, never display:none. The CSS turns the table parts into
              blocks and grids, so the table roles are spelled out here to keep
              them in the accessibility tree. See AnalysisPanel.css. */}
          <table className="analysis-table" role="table">
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">
                  Opção
                </th>
                <th scope="col" role="columnheader" className="num">
                  Custo nominal
                </th>
                <th scope="col" role="columnheader" className="num">
                  Valor presente
                </th>
                <th scope="col" role="columnheader" className="num">
                  Peso mensal
                </th>
                <th scope="col" role="columnheader" className="num">
                  Caixa após compra
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {analysis.options.map((option) => {
                const recommended = recommendedId !== null && option.optionId === recommendedId
                const optionCurrency: CurrencyCode = option.currency
                return (
                  <tr
                    key={option.optionId}
                    role="row"
                    className={
                      recommended ? 'analysis-row analysis-row-recommended' : 'analysis-row'
                    }
                  >
                    <td role="cell" className="analysis-cell-option">
                      <span className="analysis-merchant">
                        {option.merchant}
                        {recommended && <span className="badge badge-positive">Recomendada</span>}
                      </span>
                      <span className="analysis-kind">
                        <span className="analysis-kind-text">
                          {option.kind === 'CASH'
                            ? 'À vista'
                            : `${option.installmentCount}× de ${formatMoney(option.monthlyBurden, optionCurrency)}`}
                        </span>
                        {option.safe ? (
                          <span className="badge badge-positive">
                            <ShieldCheck size={13} aria-hidden="true" />
                            Segura
                          </span>
                        ) : (
                          <span className="badge badge-negative">
                            <ShieldAlert size={13} aria-hidden="true" />
                            Arriscada
                          </span>
                        )}
                      </span>
                    </td>
                    <td role="cell" className="num analysis-cell-nominal" data-label="Custo nominal">
                      <Money currency={optionCurrency} value={option.nominalCost} />
                      {foreign && (
                        <span className="stat-footnote analysis-base-figure">
                          <span className="analysis-base-amount">
                            {formatMoney(option.nominalCostBase, base)}
                          </span>{' '}
                          na moeda base
                        </span>
                      )}
                    </td>
                    <td role="cell" className="num analysis-cell-metric" data-label="Valor presente">
                      <Money currency={optionCurrency} value={option.presentValue} />
                    </td>
                    <td role="cell" className="num analysis-cell-metric" data-label="Peso mensal">
                      {option.monthlyBurden !== null ? (
                        <Money currency={optionCurrency} value={option.monthlyBurden} />
                      ) : (
                        <span className="stat-footnote">—</span>
                      )}
                    </td>
                    <td role="cell" className="num analysis-cell-metric" data-label="Caixa após compra">
                      <Money currency={base} value={option.cashAfterPurchase} signed />
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>

          {analysis.options.some((option) => option.issues.length > 0) && (
            <ul className="analysis-issues" aria-label="Alertas por opção">
              {analysis.options.flatMap((option) =>
                option.issues.map((issue, index) => (
                  <li
                    key={`${option.optionId}-${index}`}
                    className={issue.blocking ? 'issue-blocking' : 'issue-warning'}
                  >
                    {issue.blocking ? (
                      <ShieldAlert size={14} aria-hidden="true" />
                    ) : (
                      <Info size={14} aria-hidden="true" />
                    )}
                    <span>
                      <strong>{option.merchant}:</strong> {issue.message}
                    </span>
                  </li>
                )),
              )}
            </ul>
          )}
        </section>
      )}

      <section aria-label="Premissas da análise">
        <h3 className="analysis-section-title">Premissas usadas</h3>
        <dl className="analysis-assumptions">
          <div>
            <dt>Caixa disponível</dt>
            <dd>{formatMoney(assumptions.availableCash, base)}</dd>
          </div>
          <div>
            <dt>Reserva mínima</dt>
            <dd>{formatMoney(assumptions.minimumCashBuffer, base)}</dd>
          </div>
          <div>
            <dt>Taxa de oportunidade</dt>
            <dd>{formatPercent(assumptions.monthlyOpportunityRate * 100)} ao mês</dd>
          </div>
          <div>
            <dt>Comprometimento máx. da renda</dt>
            <dd>{formatPercent(assumptions.maxInstallmentCommitmentRatio * 100)}</dd>
          </div>
          <div>
            <dt>Renda média mensal</dt>
            <dd>
              {assumptions.avgMonthlyIncome !== null
                ? formatMoney(assumptions.avgMonthlyIncome, base)
                : 'Sem histórico'}
            </dd>
          </div>
          <div>
            <dt>Sobra média mensal</dt>
            <dd>
              {assumptions.avgMonthlySurplus !== null
                ? formatMoney(assumptions.avgMonthlySurplus, base)
                : 'Sem histórico'}
            </dd>
          </div>
          <div>
            <dt>Recorrentes do próximo mês</dt>
            <dd>{formatMoney(assumptions.monthlyCommitments, base)}</dd>
          </div>
          <div>
            <dt>Meses de histórico usados</dt>
            <dd>{assumptions.historyMonthsUsed} de 3</dd>
          </div>
        </dl>
        <p className="analysis-disclaimer">
          Análise baseada nos seus dados no Finora e nas premissas configuráveis — é uma projeção,
          não aconselhamento financeiro.
        </p>
      </section>

      <AppliedRates rates={analysis.appliedRates}>{currencyNote}</AppliedRates>
    </div>
  )
}

/**
 * The verdict, short and figure first: the number the answer rests on, then the
 * badge, then the server's explanation as the smaller line under them.
 *
 * <p>A purchase leads with the recommended option's cost, in the item's currency
 * and next to its merchant; a wait leads with the cash that is missing, in the
 * base currency. Nothing is computed here: both figures are the server's.
 */
function RecommendationBlock({
  recommendation,
  recommendedOption,
  base,
}: {
  recommendation: AvailablePurchaseAnalysis['recommendation']
  recommendedOption: OptionAnalysis | null
  base: CurrencyCode
}) {
  const meta = RECOMMENDATION_META[recommendation.type]
  const RecommendationIcon = meta.icon
  const waiting = recommendation.type === 'WAIT' && recommendation.requiredAdditionalCash !== null
  return (
    <section className="analysis-recommendation" aria-label="Recomendação">
      <div className="analysis-verdict-line">
        {waiting ? (
          <p className="analysis-verdict-figure">
            Faltam aproximadamente{' '}
            <strong>{formatMoney(recommendation.requiredAdditionalCash, base)}</strong>
          </p>
        ) : recommendedOption ? (
          <p className="analysis-verdict-figure">
            <strong>{formatMoney(recommendedOption.nominalCost, recommendedOption.currency)}</strong>{' '}
            <span className="analysis-verdict-where">
              de custo nominal em {recommendedOption.merchant}
            </span>
          </p>
        ) : null}
        <span className={`badge ${meta.badge} analysis-recommendation-badge`}>
          <RecommendationIcon size={14} aria-hidden="true" />
          {meta.label}
        </span>
      </div>
      <p className="analysis-explanation">{recommendation.explanation}</p>
      {waiting && recommendation.estimatedMonthsToAfford !== null && (
        <p className="analysis-wait-detail">
          Cerca de{' '}
          <strong>
            {recommendation.estimatedMonthsToAfford}{' '}
            {recommendation.estimatedMonthsToAfford === 1 ? 'mês' : 'meses'}
          </strong>{' '}
          guardando a sobra média mensal.
        </p>
      )}
      {recommendation.warnings.length > 0 && (
        <ul className="analysis-warnings">
          {recommendation.warnings.map((warning, index) => (
            <li key={index}>
              <AlertTriangle size={14} aria-hidden="true" />
              {warning}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
