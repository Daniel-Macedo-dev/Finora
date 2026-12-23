import type { RefObject } from 'react'
import { formatDate } from '../../lib/format'
import type { PairSummary } from './pairs'
import { formatRateFixed, pairLabel } from './rate'
import RateSparkline from './RateSparkline'
import type { ExchangeRate } from './types'

function ageText(days: number): string {
  if (days === 0) return 'hoje'
  return days === 1 ? 'há 1 dia' : `há ${days} dias`
}

/** The age line of a pair, in words. The age and the state are the API's. */
function ageLine({ freshness, ageDays, rateDate }: ExchangeRate): string {
  if (freshness === 'STALE') {
    return `Cotação antiga · ${ageText(ageDays)}`
  }
  if (freshness === 'WITHHELD') {
    return `${ageText(ageDays)} · ainda converte, mas análises e orçamentos ficam sem veredito`
  }
  // "dd/mm": a fresh quote is days old, so the year says nothing.
  return `de ${formatDate(rateDate).slice(0, 5)} · ${ageText(ageDays)}`
}

interface LatestRatesProps {
  /** Empty while the answer is on the way, or after it failed. */
  pairs: PairSummary[]
  /** The ledger is longer than what was read, so an older pair may be missing. */
  partial: boolean
  failed: boolean
  headingRef: RefObject<HTMLHeadingElement | null>
  onRetry: () => void
  onUpdate: (pair: PairSummary) => void
}

/** "Cotações mais recentes": one item per pair, with how old its newest rate is. */
export default function LatestRates({
  pairs,
  partial,
  failed,
  headingRef,
  onRetry,
  onUpdate,
}: LatestRatesProps) {
  return (
    <section className="fx-latest" aria-labelledby="fx-latest-heading">
      <div className="fx-section-head">
        <h2 id="fx-latest-heading" ref={headingRef} tabIndex={-1} className="fx-section-title">
          Cotações mais recentes
        </h2>
        {partial && <p className="fx-latest-note">Pares das 100 cotações mais novas</p>}
      </div>
      {pairs.length > 0 ? (
        <ul className="fx-latest-list">
          {pairs.map((pair) => (
            <li
              key={pair.key}
              className="fx-latest-item"
              data-freshness={pair.latest.freshness}
            >
              <div className="fx-latest-top">
                <span className="fx-latest-pair">{pairLabel(pair.from, pair.to)}</span>
                <span className="fx-latest-rate">
                  <span className="visually-hidden">Taxa </span>
                  {formatRateFixed(pair.latest.rate)}
                </span>
              </div>
              <p className="fx-latest-age">{ageLine(pair.latest)}</p>
              {pair.latest.freshness !== 'FRESH' && (
                <button
                  type="button"
                  className="btn btn-secondary fx-latest-action"
                  aria-label={`Atualizar ${pairLabel(pair.from, pair.to)}`}
                  onClick={() => onUpdate(pair)}
                >
                  Atualizar
                </button>
              )}
              <span className="fx-latest-trend">
                <RateSparkline rates={pair.series} />
              </span>
            </li>
          ))}
        </ul>
      ) : failed ? (
        <div role="alert" className="fx-latest-error">
          <p className="field-error">Não foi possível carregar as cotações mais recentes.</p>
          <button type="button" className="btn btn-secondary" onClick={onRetry}>
            Tentar novamente
          </button>
        </div>
      ) : (
        // Silent: the list beside it already announces the loading.
        <div className="fx-latest-skeleton" aria-hidden="true">
          <span className="skeleton" />
          <span className="skeleton" />
          <span className="skeleton" />
        </div>
      )}
    </section>
  )
}
