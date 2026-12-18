import { Info } from 'lucide-react'
import { useId } from 'react'
import { Link } from 'react-router-dom'
import Money from '../../components/Money'
import { Marco } from '../../components/signature'
import { currencyName } from '../../lib/money'
import type { AggregateCoverage, Insight, InsightSeverity, InsightsData } from './types'

/** The alerts shown on the overview; the rest are one link away. */
const VISIBLE_INSIGHTS = 3

/** One calm word per severity: it says how much it needs you, not how loud it is. */
const SEVERITY_LABELS: Record<InsightSeverity, string> = {
  POSITIVE: 'Oportunidade',
  INFO: 'Informação',
  WARNING: 'Atenção',
  CRITICAL: 'Precisa de ação',
}

/** The semantic tone of the 2px rule and the status word; calm severities stay neutral. */
const SEVERITY_TONES: Record<InsightSeverity, 'negative' | 'warning' | 'positive' | 'info'> = {
  POSITIVE: 'positive',
  INFO: 'info',
  WARNING: 'warning',
  CRITICAL: 'negative',
}

/**
 * What the figure under an alert is, named in words so a bare amount never
 * stands alone, in static words around the API's own figure. Only for the alert
 * types whose amount has one clear meaning; any other alert says "Valor".
 */
function amountFrame(insight: Insight): { before: string; after: string } {
  // BUDGET_EXCEEDED carries the overshoot and BUDGET_NEAR_LIMIT what is left, both
  // as the API states them: the sentence only frames the figure.
  if (insight.type === 'BUDGET_EXCEEDED') return { before: 'Passou ', after: ' do limite' }
  if (insight.type === 'BUDGET_NEAR_LIMIT') return { before: 'Ainda restam ', after: ' no limite' }
  if (insight.type === 'INVOICE_OVERDUE') return { before: 'Fatura vencida, ', after: ' em aberto' }
  if (insight.type === 'INVOICE_DUE_SOON') return { before: 'Fatura a vencer, ', after: ' em aberto' }
  return { before: 'Valor: ', after: '' }
}

/**
 * What a withheld rule meant to the reader.
 *
 * The backend identifiers are a stable contract, not copy — several of them
 * describe one thing a person would recognise, and none of them belongs on
 * screen. Rules sharing a phrase collapse into it, in the order they arrived.
 */
const COVERAGE_GROUPS: Record<string, string> = {
  EXPENSE_INCREASE: 'a comparação de gastos do mês',
  CATEGORY_DOMINANT: 'a comparação de gastos do mês',
  BUDGET_STATUS: 'o acompanhamento de orçamentos',
  COMMITMENT_SHARE_HIGH: 'o peso dos compromissos e parcelas na renda',
  CARD_INSTALLMENT_BURDEN_HIGH: 'o peso dos compromissos e parcelas na renda',
  GOAL_OFF_PACE: 'o ritmo das metas',
  WISHLIST_AFFORDABLE: 'a viabilidade das compras planejadas',
}

function coverageGroups(rules: string[]): string[] {
  const groups: string[] = []
  for (const rule of rules) {
    const label = COVERAGE_GROUPS[rule]
    if (label && !groups.includes(label)) {
      groups.push(label)
    }
  }
  return groups
}

function InsightCard({ insight }: { insight: Insight }) {
  const tone = SEVERITY_TONES[insight.severity]
  const frame = amountFrame(insight)
  return (
    <li className="insight-item" data-tone={tone}>
      {/* The Marco sits on the rule: a filled datum for what needs action, an open
          one for the rest. The word beside it carries the meaning, not the shape. */}
      <Marco size="sm" solid={insight.severity === 'CRITICAL'} className="insight-marco" />
      <p className="insight-status" data-tone={tone}>
        {SEVERITY_LABELS[insight.severity]}
      </p>
      <p className="insight-title">{insight.title}</p>
      <p className="insight-message">{insight.message}</p>
      {/* An amount only ever renders with the currency the server sent for
          it; there is no fallback, because a wrong denomination is a wrong
          figure. An absent amount renders nothing at all, never a zero. */}
      {insight.amount !== null && insight.currency !== null && (
        <p className="insight-amount">
          {frame.before}
          <Money value={insight.amount} currency={insight.currency} />
          {frame.after}
        </p>
      )}
    </li>
  )
}

/**
 * One bounded explanation for everything the month's currencies withheld.
 *
 * Deliberately not an alert and not a live region: nothing failed, the state is
 * stable for as long as the data is, and interrupting a screen reader to
 * announce a standing limitation is noise. It appears once however many rules
 * were withheld, and the insights that could be produced stay listed beside it.
 */
function CoverageNotice({ coverage }: { coverage: AggregateCoverage }) {
  const titleId = useId()
  // `staleRules` is absent from a payload kept before the field existed.
  const staleRules = coverage.staleRules ?? []
  const hasStale = staleRules.length > 0
  // A rule is explained once: held back for an old rate, or for a missing one.
  const missingRules = coverage.unavailableRules.filter((rule) => !staleRules.includes(rule))
  const missingGroups = coverageGroups(missingRules)
  const staleGroups = coverageGroups(staleRules)
  const showMissing = missingRules.length > 0 || !hasStale
  return (
    <div className="insight-coverage" role="group" aria-labelledby={titleId}>
      <p className="insight-coverage-title" id={titleId}>
        <Info size={15} aria-hidden="true" /> Algumas análises consolidadas ficaram de fora
      </p>
      {/* Two sentences rather than one: the list of groups can hold one item or
          four, and a single clause would have to agree with both. */}
      {showMissing && (
        <p className="insight-coverage-message">
          Existem valores em moedas que o Finora ainda não pode converter com segurança. Ficaram de
          fora: {missingGroups.length > 0 ? missingGroups.join(', ') : 'parte das análises consolidadas'}.
        </p>
      )}
      {hasStale && (
        <p className="insight-coverage-message">
          Cotação com mais de 30 dias:{' '}
          {staleGroups.length > 0 ? staleGroups.join(', ') : 'parte das análises consolidadas'}.
          Atualize o câmbio para ver essas análises.
        </p>
      )}
      {coverage.missingCurrencies.length > 0 && (
        <p className="insight-coverage-currencies">
          Precisaria converter: {coverage.missingCurrencies.map(currencyName).join(', ')}
        </p>
      )}
      {/* The way out is always offered with the notice: both a missing rate and
          an old one are fixed on the exchange-rate page. */}
      <p className="insight-coverage-currencies">
        <Link
          to="/exchange-rates"
          className="currency-missing-link"
          aria-label="Câmbio: atualizar as cotações"
        >
          Câmbio
        </Link>
      </p>
    </div>
  )
}

/** Most urgent first. A display order only: the API's own order breaks ties. */
const SEVERITY_ORDER: Record<InsightSeverity, number> = {
  CRITICAL: 0,
  WARNING: 1,
  INFO: 2,
  POSITIVE: 3,
}

/**
 * The month's findings, most urgent first, then an honest note about the ones
 * that could not be produced. A withheld aggregate never becomes an empty card:
 * it is absent from the list entirely and explained once, after the alerts, so
 * the limitation never stands between the reader and what needs attention.
 */
export default function InsightsPanel({ data }: { data: InsightsData }) {
  const ordered = data.insights
    .map((insight, index) => ({ insight, index }))
    .sort(
      (a, b) =>
        SEVERITY_ORDER[a.insight.severity] - SEVERITY_ORDER[b.insight.severity] || a.index - b.index,
    )
  return (
    <>
      {ordered.length === 0 ? (
        <p className="dash-empty">
          Nada digno de nota por enquanto. As observações aparecem conforme os dados evoluem.
        </p>
      ) : (
        <>
          <ul className="insight-list">
            {ordered.slice(0, VISIBLE_INSIGHTS).map(({ insight, index }) => (
              <InsightCard key={`${insight.type}-${index}`} insight={insight} />
            ))}
          </ul>
          {ordered.length > VISIBLE_INSIGHTS && (
            <Link className="dash-link insight-more" to="/notifications">
              Ver todos os alertas ({ordered.length})
            </Link>
          )}
        </>
      )}
      {!data.aggregateCoverage.complete && <CoverageNotice coverage={data.aggregateCoverage} />}
    </>
  )
}
