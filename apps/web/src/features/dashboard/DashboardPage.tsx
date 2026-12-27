import { useState } from 'react'
import { Link } from 'react-router-dom'
import { cn } from 'cn'
import { Alert, AlertTitle } from '../../components/ui/alert'
import { Button, buttonVariants } from '../../components/ui/button'
import PageHeader from '../../components/PageHeader'
import MonthPicker from '../../components/MonthPicker'
import Segmented from '../../components/Segmented'
import Dialog from '../../components/Dialog'
import Money from '../../components/Money'
import { ConvertedRateNote, MissingRateNotice } from '../../components/CurrencyStat'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { currentMonth } from '../../lib/month'
import { formatPercent } from '../../lib/format'
import type { CurrencyCode, CurrencyTotals } from '../../lib/money'
import { NetworkError } from '../../lib/api'
import { useConnection } from '../../offline/connection'
import { useOptionalVault } from '../../offline/VaultProvider'
import { useAnnualReport } from '../reports/api'
import { collectRates } from '../reports/figures'
import { useDashboard, useInsights } from './api'
import InsightsPanel from './InsightsPanel'
import MonthPicture from './MonthPicture'
import SixMonthGrid, { MonthGridUnavailable } from './SixMonthGrid'
import { currenciesIn, FIRST_REPORT_YEAR, monthReport, monthWord, resultCell, sixMonths } from './monthGrid'
import RecoveryCodeNotice from './RecoveryCodeNotice'
import type { DashboardData } from './types'
import './dashboard.css'

/** A kit button keeps to one line; these grow with a label that has to wrap. */
const WRAPS = 'h-auto min-h-8 py-1 whitespace-normal'

/** Outside a connection provider there is no notion of being offline. */
function useIsOffline(): boolean {
  const vault = useOptionalVault()
  let state = 'ONLINE'
  try {
    // eslint-disable-next-line react-hooks/rules-of-hooks
    state = useConnection().state
  } catch {
    state = 'ONLINE'
  }
  return state !== 'ONLINE' || vault?.state === 'UNLOCKED_OFFLINE'
}

/**
 * A month of a year after the current one. The six months say "Ainda sem
 * comparação" for it, so nothing beside them compares it with the month before.
 */
function inLaterYear(month: string): boolean {
  return month.slice(0, 4) > currentMonth().slice(0, 4)
}

/** The month in one sentence, from the figures the API states for it. */
function Sentence({ data, month, currency }: { data: DashboardData; month: string; currency: CurrencyCode }) {
  const word = monthWord(month)
  const name = word.charAt(0).toUpperCase() + word.slice(1)
  const base = currency === data.baseCurrency
  const holds = (totals: CurrencyTotals) =>
    totals.byCurrency.some((line) => base || line.currency === currency)

  if (!holds(data.income) && !holds(data.expense)) {
    return (
      <p className="month-sentence">
        {name}: nenhum lançamento {base ? 'neste mês' : `em ${currency} neste mês`}.
      </p>
    )
  }

  const result = resultCell(data.monthResult, currency)
  const variation = base && !inLaterYear(month) ? data.expenseVariationPercent : null
  const saved = base ? data.savingsRate : null
  const converted = data.monthResult.converted
  const compared = [
    variation !== null &&
      `despesas ${variation > 0 ? '+' : ''}${formatPercent(variation)} sobre ${monthWord(sixMonths(month)[4] as string)}`,
    saved !== null && saved >= 0 && `guardou ${formatPercent(saved)}`,
  ].filter(Boolean)

  return (
    <>
      <p className="month-sentence">
        <span className="month-answer">
          {name}
          {month === currentMonth() && ' até hoje'}:{' '}
          {result.kind === 'amount' ? (
            <>
              {result.amount > 0 ? 'sobrou ' : result.amount < 0 ? 'faltaram ' : 'empatou em '}
              <Money
                value={Math.abs(result.amount)}
                currency={currency}
                variant="hero"
                tone={result.amount < 0 ? 'negative' : undefined}
              />
            </>
          ) : (
            `sem resultado em ${currency}`
          )}
        </span>
        {compared.length > 0 && (
          <span className="month-compare">
            <span className="visually-hidden"> · </span>
            {compared.join(' · ')}
          </span>
        )}
      </p>
      {result.kind === 'missing' && converted && converted.status !== 'COMPLETE' && (
        <p className="month-sentence-note">
          <MissingRateNotice converted={converted} />
        </p>
      )}
    </>
  )
}

/**
 * The quotations behind the converted figures and the two comparisons the API
 * states, folded at the foot so they never compete with the grid.
 */
function Notes({ data, month, reportTotals }: { data: DashboardData; month: string; reportTotals: CurrencyTotals[] }) {
  // A total is whole when it is in the base currency already or was converted
  // with every quotation in hand. Only then is "no ratio" about the data (no
  // income, no earlier month) and not about a missing rate.
  const whole = (totals: CurrencyTotals) =>
    totals.baseComplete || totals.converted?.status === 'COMPLETE'
  const savingsNote =
    data.savingsRate !== null
      ? `Taxa de poupança: ${formatPercent(data.savingsRate)}`
      : !whole(data.income) || !whole(data.expense)
        ? `Taxa de poupança indisponível: há valores fora de ${data.baseCurrency} neste mês.`
        : 'Sem receitas neste mês'
  const variationNote =
    data.expenseVariationPercent !== null
      ? `${data.expenseVariationPercent > 0 ? '+' : ''}${formatPercent(
          data.expenseVariationPercent,
        )} nas despesas em relação ao mês anterior`
      : !whole(data.expense) || !whole(data.previousMonthExpense)
        ? `Comparação indisponível: há valores fora de ${data.baseCurrency} em um dos meses.`
        : 'Sem base de comparação anterior'

  const conversions: { label: string; totals: CurrencyTotals }[] = [
    { label: 'Receitas do mês', totals: data.income },
    { label: 'Despesas do mês', totals: data.expense },
    { label: 'Resultado do mês', totals: data.monthResult },
  ].filter(
    ({ totals }) =>
      !totals.baseComplete &&
      totals.converted?.status === 'COMPLETE' &&
      totals.converted.appliedRates.length > 0,
  )

  const rates = collectRates(reportTotals.map((totals) => totals.converted))
  const sixMonthRates = reportTotals.find((totals) => totals.converted)?.converted

  return (
    <details className="dash-notes">
      <summary>Notas de conversão e comparação</summary>
      <div className="dash-notes-body">
        <p>{savingsNote}</p>
        {!inLaterYear(month) && <p>{variationNote}</p>}
        {conversions.map(({ label, totals }) => (
          <div key={label}>
            <p className="dash-notes-label">{label}</p>
            {totals.converted && <ConvertedRateNote converted={totals.converted} />}
          </div>
        ))}
        {rates.length > 0 && sixMonthRates && (
          <div>
            <p className="dash-notes-label">Cotações usadas nos seis meses</p>
            <ConvertedRateNote converted={{ ...sixMonthRates, appliedRates: rates }} />
          </div>
        )}
      </div>
    </details>
  )
}

export default function DashboardPage() {
  const [month, setMonth] = useState(currentMonth())
  const [chosenCurrency, setCurrency] = useState<CurrencyCode | null>(null)
  const [observationsOpen, setObservationsOpen] = useState(false)
  // The last month stays drawn while the next one loads, so the grid and the
  // control just pressed are not taken from under the keyboard.
  const dashboard = useDashboard(month, { keepPrevious: true })
  const insights = useInsights(month)
  const offline = useIsOffline()

  // Six months can cross a year: two reads then, one otherwise (same key).
  // The report refuses a year after the current one, so it is never asked for.
  const months = sixMonths(month)
  const thisYear = Number(currentMonth().slice(0, 4))
  const noneToCompare = months.every((key) => Number(key.slice(0, 4)) > thisYear)
  const yearOf = (key: string) =>
    Math.min(thisYear, Math.max(FIRST_REPORT_YEAR, Number(key.slice(0, 4))))
  const firstYear = yearOf(months[0] as string)
  const lastYear = yearOf(month)
  const earlier = useAnnualReport(firstYear)
  const later = useAnnualReport(lastYear)
  const reads = firstYear === lastYear ? [later] : [earlier, later]
  const reportFailed = reads.some((read) => read.isError)
  const reportLoading = reads.some((read) => read.isPending)
  const reports = months.map((key) => monthReport([earlier.data, later.data], key))
  const reportTotals = reports.flatMap((report) =>
    report ? [report.totals.monthResult, report.totals.income, report.totals.expense] : [],
  )

  const data = dashboard.data
  const currencies = data
    ? currenciesIn(data.baseCurrency, [data.income, data.expense, ...reportTotals])
    : []
  const currency =
    chosenCurrency && currencies.includes(chosenCurrency) ? chosenCurrency : data?.baseCurrency

  const hasAnyData =
    !data ||
    data.income.byCurrency.length > 0 ||
    data.expense.byCurrency.length > 0 ||
    data.recentTransactions.length > 0 ||
    // A card purchase is data too, even before any of it reaches a month's figures.
    (data.cards?.recentPurchases.length ?? 0) > 0 ||
    data.accountBalances.byCurrency.length > 0

  const count = insights.data?.insights.length

  // The header, and with it the month picker, stays mounted through loading and
  // failure: someone stuck on a month that errors can move to another one.
  const header = (
    <PageHeader
      title="Resumo do mês"
      actions={
        <div className="month-actions" data-reads-only>
          <MonthPicker month={month} onChange={setMonth} />
          {currency && currencies.length > 1 && (
            <Segmented
              label="Moeda"
              options={currencies.map((code) => ({ value: code, label: code }))}
              value={currency}
              onChange={setCurrency}
            />
          )}
          {data && hasAnyData && (
            <Button type="button" variant="outline" className={WRAPS} onClick={() => setObservationsOpen(true)}>
              {count === undefined ? 'Observações' : `Observações (${count})`}
            </Button>
          )}
        </div>
      }
    />
  )

  if (dashboard.isPending) {
    return (
      <>
        {header}
        <LoadingCards variant="table" count={8} />
      </>
    )
  }

  if (dashboard.isError || !data || !currency) {
    return (
      <>
        {header}
        <ErrorState
          error={dashboard.error}
          onRetry={() => dashboard.refetch()}
          hint="Tente novamente. Seus dados continuam guardados."
        />
      </>
    )
  }

  return (
    <>
      {header}
      <RecoveryCodeNotice />

      {!hasAnyData ? (
        <EmptyState
          title="Registre sua primeira transação para ver o resumo do mês"
          description="Com uma receita ou uma despesa registrada, o resultado do mês e a comparação com os meses anteriores aparecem aqui."
          action={
            <Link className={cn(buttonVariants(), WRAPS, 'no-underline')} to="/transactions">
              Registrar primeira transação
            </Link>
          }
        />
      ) : (
        <div className="month-summary">
          <section className="month-result" aria-label="Resultado do mês">
            {dashboard.isPlaceholderData ? (
              <p className="month-sentence" role="status">
                Carregando o resumo de {monthWord(month)}…
              </p>
            ) : (
              <Sentence data={data} month={month} currency={currency} />
            )}
            {noneToCompare ? (
              <p className="month-grid-none">Ainda sem comparação para estes meses.</p>
            ) : offline || reportFailed ? (
              <MonthGridUnavailable
                offline={offline || reads.some((read) => read.error instanceof NetworkError)}
                onRetry={() => {
                  for (const read of reads) void read.refetch()
                }}
              />
            ) : (
              <>
                <MonthPicture
                  months={months}
                  reports={reports}
                  currency={currency}
                  baseCurrency={data.baseCurrency}
                  loading={reportLoading}
                />
                <SixMonthGrid
                  months={months}
                  reports={reports}
                  currency={currency}
                  baseCurrency={data.baseCurrency}
                  loading={reportLoading}
                  onSelect={setMonth}
                />
              </>
            )}
          </section>

          {!dashboard.isPlaceholderData && (
            <Notes data={data} month={month} reportTotals={offline || reportFailed ? [] : reportTotals} />
          )}
        </div>
      )}

      <div data-reads-only>
        <Dialog open={observationsOpen} title="Observações" onClose={() => setObservationsOpen(false)}>
          <section aria-label="Observações">
            {insights.isPending ? (
              <p className="dash-empty">Analisando dados…</p>
            ) : insights.isError ? (
              // The panel never announced itself: it keeps no role.
              <Alert role={undefined} variant="destructive" className="gap-y-1" data-kit="">
                <AlertTitle>Não foi possível gerar as observações agora.</AlertTitle>
                <p className="text-sm text-muted-foreground">O restante da página continua valendo.</p>
                <div className="mt-1">
                  <Button
                    type="button"
                    variant="outline"
                    className={cn(WRAPS, 'text-foreground')}
                    onClick={() => insights.refetch()}
                  >
                    Tentar novamente
                  </Button>
                </div>
              </Alert>
            ) : (
              <InsightsPanel data={insights.data} />
            )}
          </section>
        </Dialog>
      </div>
    </>
  )
}
