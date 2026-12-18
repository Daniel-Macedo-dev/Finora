import { useId, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import CurrencyStat, { MissingRateNotice } from '../../components/CurrencyStat'
import Money from '../../components/Money'
import { sharedMissingRate } from '../../components/missingRates'
import { ArcoFechado, HorizonteEmBranco } from '../../components/signature'
import { formatPercent } from '../../lib/format'
import type { CurrencyCode, CurrencyTotals } from '../../lib/money'
import { CurrencySwitcher, SeriesPlot } from './TrendChart'
import { pickSeries } from './trendSeries'
import type { DashboardData } from './types'

interface HeroFigure {
  value: number
  currency: CurrencyCode
  /** True when the figure is in the base currency (as it is or converted whole). */
  consolidated: boolean
}

/**
 * The one number a total can honestly be shown as, taken from the API's own
 * grouping: the base-currency total, the converted total when every quotation
 * exists, or the single foreign currency it is made of. A mixed total that
 * cannot be converted has no single figure (null), so the caller lists it.
 */
function heroFigure(totals: CurrencyTotals): HeroFigure | null {
  if (totals.baseComplete) {
    return { value: totals.baseTotal ?? 0, currency: totals.baseCurrency, consolidated: true }
  }
  const converted = totals.converted ?? null
  if (converted?.status === 'COMPLETE' && converted.amount !== null) {
    return { value: converted.amount, currency: converted.currency, consolidated: true }
  }
  if (totals.homogeneous && totals.homogeneousCurrency) {
    return {
      value: totals.nativeTotal ?? 0,
      currency: totals.homogeneousCurrency,
      consolidated: false,
    }
  }
  return null
}

/** What the headline figure covers, said in words so it is never mistaken. */
function scopeText(figure: HeroFigure | null, base: CurrencyCode): string {
  if (figure === null) return `Sem total consolidado em ${base}`
  if (figure.consolidated) return `Consolidado em ${figure.currency}`
  return `Valor em ${figure.currency}, não em ${base}`
}

/** The savings rate as the API states it: a closed-arc pill when it is positive. */
function SavingsRate({ rate }: { rate: number | null }) {
  if (rate === null) {
    return <span className="hero-rate-plain">Taxa de poupança indisponível</span>
  }
  if (rate > 0) {
    return (
      <span className="hero-rate" data-tone="positive" title="Taxa de poupança">
        <ArcoFechado size={14} />
        <span>Poupou {formatPercent(rate)}</span>
      </span>
    )
  }
  return <span className="hero-rate-plain">Taxa de poupança: {formatPercent(rate)}</span>
}

/** Tracks a min-width media query, so a control can live in one place or another. */
function useMinWidth(px: number): boolean {
  const query = `(min-width: ${px}px)`
  return useSyncExternalStore(
    (notify) => {
      if (typeof window.matchMedia !== 'function') return () => {}
      const list = window.matchMedia(query)
      list.addEventListener('change', notify)
      return () => list.removeEventListener('change', notify)
    },
    () => (typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : true),
    () => true,
  )
}

/**
 * The top of the page: the month's result as a sculpted figure, the savings rate
 * beside it, a calibrated rule, the quieter income and expense, and under them
 * the line. The figures are the API's own totals; the chart is its monthly
 * series, one currency at a time.
 *
 * Two material planes: a parchment tray under a brass crest with the figures,
 * and an alabaster canvas with the line.
 */
export default function TrendPanel({ data }: { data: DashboardData }) {
  const headingId = useId()
  const [chosen, setChosen] = useState<CurrencyCode | null>(null)
  const wide = useMinWidth(640)
  const { withData, current } = pickSeries(data.trend, data.baseCurrency, chosen)

  const result = heroFigure(data.monthResult)
  // The compact figures say which currency they are in but not what is missing:
  // a foreign-only month owes the way out to the quotations once, for the block.
  const missingRate = sharedMissingRate(data.monthResult, data.income, data.expense)
  const tone =
    result === null ? undefined : result.value > 0 ? 'positive' : result.value < 0 ? 'negative' : undefined

  const switcher =
    withData.length > 1 && current ? (
      <CurrencySwitcher
        currencies={withData.map((entry) => entry.currency)}
        current={current.currency}
        onChange={setChosen}
      />
    ) : null

  return (
    <section className="dash-section dash-trend" aria-labelledby={headingId}>
      <div className="hero-tray" data-moment="">
        <span className="hero-crest" aria-hidden="true" />
        <header className="hero-head">
          <div className="hero-title">
            <h2 id={headingId}>Resultado do mês</h2>
            <p className="hero-scope">{scopeText(result, data.baseCurrency)}</p>
          </div>
          {wide && switcher}
        </header>
        <div className="tray-body">
          <div className="tray-result">
            <p className="hero-figure">
              {result ? (
                <Money variant="hero" value={result.value} currency={result.currency} tone={tone} />
              ) : (
                <CurrencyStat totals={data.monthResult} signed compact />
              )}
            </p>
            <SavingsRate rate={data.savingsRate} />
          </div>
          <dl className="hero-strip tray-strip">
            <div className="hero-strip-item">
              <dt>Receitas</dt>
              <dd>
                <CurrencyStat totals={data.income} compact />
              </dd>
            </div>
            <div className="hero-strip-item">
              <dt>Despesas</dt>
              <dd>
                <CurrencyStat totals={data.expense} compact />
              </dd>
            </div>
          </dl>
        </div>
        {missingRate && (
          <p className="tray-missing">
            <MissingRateNotice converted={missingRate} />
          </p>
        )}
      </div>

      <div className="trend-canvas">
        {!wide && switcher}
        {current ? (
          <SeriesPlot key={current.currency} series={current} />
        ) : (
          <div className="trend-empty">
            <HorizonteEmBranco />
            <p className="dash-empty">Ainda não há dados suficientes para o gráfico.</p>
          </div>
        )}
        <div className="trend-foot">
          <Link className="dash-link" to="/forecast">
            Ver previsão
          </Link>
        </div>
      </div>
    </section>
  )
}
