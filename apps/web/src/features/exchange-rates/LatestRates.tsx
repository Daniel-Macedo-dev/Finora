import type { RefObject } from 'react'
import ListRow from '../../components/ListRow'
import Section from '../../components/Section'
import { Button } from '../../components/ui/button'
import { FieldError } from '../../components/ui/field'
import { Skeleton } from '../../components/ui/skeleton'
import { formatDate } from '../../lib/format'
import type { PairSummary } from './pairs'
import { formatRateFixed, pairLabel } from './rate'
import RateSparkline from './RateSparkline'
import { MIN_SPARKLINE_POINTS } from './sparkline'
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

const AGE_TONES: Record<ExchangeRate['freshness'], string> = {
  FRESH: 'tabular-nums',
  STALE: 'font-medium tabular-nums text-warning',
  WITHHELD: 'font-medium tabular-nums text-destructive',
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
    // The kit's summary panel.
    <div className="fx-latest rounded-xl border border-border bg-background p-4">
      <Section
        title="Cotações mais recentes"
        headingRef={headingRef}
        description={partial ? 'Pares das 100 cotações mais novas' : undefined}
      >
        {pairs.length > 0 ? (
          // The rows' own 8px of padding reaches into the panel's, so their text
          // starts where the heading does.
          <ul className="fx-latest-list -mx-2">
            {pairs.map((pair) => {
              const stale = pair.latest.freshness !== 'FRESH'
              const trend = pair.series.length >= MIN_SPARKLINE_POINTS
              return (
                <ListRow
                  key={pair.key}
                  data-freshness={pair.latest.freshness}
                  title={
                    // A long rate takes a line of its own, still against the right edge.
                    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
                      <span className="font-medium whitespace-nowrap">
                        {pairLabel(pair.from, pair.to)}
                      </span>
                      <span className="fx-latest-rate ml-auto max-w-full text-base font-semibold wrap-anywhere tabular-nums">
                        <span className="visually-hidden">Taxa </span>
                        {formatRateFixed(pair.latest.rate)}
                      </span>
                    </div>
                  }
                  detail={
                    <p className={AGE_TONES[pair.latest.freshness]}>{ageLine(pair.latest)}</p>
                  }
                  note={
                    stale || trend ? (
                      <div className="flex flex-col items-start gap-2 pt-2">
                        {stale && (
                          <Button
                            type="button"
                            variant="outline"
                            aria-label={`Atualizar ${pairLabel(pair.from, pair.to)}`}
                            onClick={() => onUpdate(pair)}
                          >
                            Atualizar
                          </Button>
                        )}
                        <RateSparkline
                          rates={pair.series}
                          from={pair.firstRateDate}
                          to={pair.latest.rateDate}
                        />
                      </div>
                    ) : null
                  }
                />
              )
            })}
          </ul>
        ) : failed ? (
          <div role="alert" className="flex flex-col items-start gap-2">
            <FieldError role="none">Não foi possível carregar as cotações mais recentes.</FieldError>
            <Button type="button" variant="outline" onClick={onRetry}>
              Tentar novamente
            </Button>
          </div>
        ) : (
          // Silent: the list beside it already announces the loading.
          <div className="flex flex-col gap-4" aria-hidden="true">
            <Skeleton className="skeleton h-14" />
            <Skeleton className="skeleton h-14" />
            <Skeleton className="skeleton h-14" />
          </div>
        )}
      </Section>
    </div>
  )
}
