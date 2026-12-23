import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import Money from '../../components/Money'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { formatDate } from '../../lib/format'
import { formatMoney, type CurrencyCode } from '../../lib/money'
import { useAccounts } from '../shared/api'
import type { Account } from '../shared/types'
import BalanceChart from './BalanceChart'
import CurrencyTabs from './CurrencyTabs'
import { panelId, tabId } from './currencyTabIds'
import EventTimeline from './EventTimeline'
import { useForecast } from './api'
import { isProvisionalOn, monthHeadingId, usualAccount } from './ledger'
import type { Forecast, ForecastCurrencySummary, ForecastEvent } from './types'
import './forecast.css'

const HORIZONS = [
  { days: 30, label: '30 dias' },
  { days: 90, label: '90 dias' },
  { days: 180, label: '6 meses' },
  { days: 365, label: '12 meses' },
]

interface TabPanelProps {
  id: string
  labelledBy: string
}

/** A balance of the answer line; below zero it is said in words and coloured. */
function Balance({ value, currency }: { value: number; currency: CurrencyCode }) {
  return value < 0 ? (
    <span className="forecast-negative">
      negativo <Money value={value} currency={currency} className="money-negative" />
    </span>
  ) : (
    <Money value={value} currency={currency} />
  )
}

/** Scrolls to the month of a point picked on the chart and leaves the focus on its heading. */
function goToMonth(date: string) {
  const heading = document.getElementById(monthHeadingId(date.slice(0, 7)))
  if (!heading) return
  heading.closest('.forecast-month')?.scrollIntoView?.({ block: 'start' })
  heading.focus({ preventScroll: true })
}

function NoEvents() {
  return (
    <EmptyState
      title="Nenhum evento no horizonte"
      description="Cadastre recorrentes ou registre lançamentos futuros para projetar o caixa."
      action={
        <Link to="/commitments" className="btn btn-primary">
          Cadastrar recorrente
        </Link>
      }
    />
  )
}

/**
 * Everything that belongs to one denomination: the answer (the lowest balance
 * and its date), a short curve and the ledger of what is coming.
 *
 * <p>One currency is on screen at a time (the tabs above choose it): a single
 * ledger for two would have to show one balance, and the only way to produce one
 * across currencies is to invent it.
 */
function CurrencySection({
  summary,
  forecast,
  tabPanel,
  filteredAccountId,
  openAccounts,
}: {
  summary: ForecastCurrencySummary
  forecast: Forecast
  /** Set when the section is the panel of a tab; it then replaces the region role. */
  tabPanel?: TabPanelProps
  filteredAccountId: number | null
  /** `undefined` while the accounts list is loading or could not be loaded. */
  openAccounts?: Account[]
}) {
  const currency = summary.currency
  const events: ForecastEvent[] = forecast.events.filter((event) => event.currency === currency)
  // Rows stop naming an account only when something else on screen names it: the
  // filter, the line above the ledger, or there being no other open account.
  const usual = filteredAccountId === null && openAccounts ? usualAccount(events) : null
  const several = (openAccounts?.length ?? 0) > 1
  const unsaid = usual && (several || openAccounts?.[0]?.id === usual.id) ? usual : null
  // Only the sides the API reports as non-zero: "entradas R$ 0,00" says nothing.
  const unassignedParts = [
    { label: 'entradas', value: summary.unassignedInflows },
    { label: 'saídas', value: summary.unassignedOutflows },
  ].filter((part) => part.value > 0)
  // The word is seen once in the answer, beside the first figure it is true of;
  // a second provisional figure keeps it for a screen reader.
  const lowestProvisional = isProvisionalOn(summary.provisionalFrom, summary.lowestBalanceDate)
  const provisional = (date: string, seen: boolean) =>
    isProvisionalOn(summary.provisionalFrom, date) && (
      <>
        {' '}
        <span className={seen ? 'forecast-provisional' : 'visually-hidden'}>provisório</span>
      </>
    )
  return (
    <section
      {...(tabPanel
        ? { id: tabPanel.id, role: 'tabpanel', 'aria-labelledby': tabPanel.labelledBy, tabIndex: 0 }
        : { 'aria-label': `Previsão em ${currency}` })}
      className="forecast-currency"
    >
      <h2 className="visually-hidden">Saldo projetado ({currency})</h2>

      <div className="forecast-hero">
        {summary.firstNegativeDate && (
          <div className="forecast-warning" role="alert">
            <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" />
            <span>
              Saldo em <strong>{currency}</strong> fica{' '}
              <strong>negativo em {formatDate(summary.firstNegativeDate)}</strong>.
            </span>
          </div>
        )}

        <p className="forecast-answer">
          <span className="forecast-answer-lowest">
            Menor saldo <Balance value={summary.lowestBalance} currency={currency} /> em{' '}
            {formatDate(summary.lowestBalanceDate)}
            {provisional(summary.lowestBalanceDate, true)}
          </span>{' '}
          <span className="forecast-answer-today">
            hoje <Balance value={summary.openingBalance} currency={currency} />
          </span>{' '}
          <span className="forecast-answer-end">
            em {formatDate(forecast.to)} <Balance value={summary.closingBalance} currency={currency} />
            {provisional(forecast.to, !lowestProvisional)}
          </span>
        </p>

        <dl className="forecast-facts">
          <div>
            <dt>Entradas projetadas</dt>
            <dd>
              <Money value={summary.income} currency={currency} />
            </dd>
          </div>
          <div>
            <dt>Saídas em conta</dt>
            <dd>
              <Money value={summary.accountExpenses} currency={currency} />
            </dd>
          </div>
          <div>
            <dt>Faturas de cartão no vencimento</dt>
            <dd>
              <Money value={summary.invoiceOutflows} currency={currency} />
            </dd>
          </div>
        </dl>

        <div className="forecast-hero-side">
          <BalanceChart
            summary={summary}
            events={forecast.events}
            from={forecast.from}
            to={forecast.to}
            onPickDate={goToMonth}
            compact
          />

          {(unassignedParts.length > 0 || tabPanel) && (
            <div className="forecast-notes">
              {unassignedParts.length > 0 && (
                <p
                  className="forecast-unassigned"
                  role="status"
                  title={`Fluxos em ${currency} sem conta definida, fora do saldo: ${unassignedParts
                    .map(({ label, value }) => `${label} ${formatMoney(value, currency)}`)
                    .join(', ')}.`}
                >
                  <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" />
                  <span className="forecast-unassigned-text">
                    Sem conta, fora do saldo:{' '}
                    {unassignedParts.map(({ label, value }, index) => (
                      <span key={label}>
                        {index > 0 && ' · '}
                        {label} <Money value={value} currency={currency} />
                      </span>
                    ))}
                  </span>
                </p>
              )}
              {/* A tab panel means there is more than one currency. */}
              {tabPanel && (
                <p className="forecast-multi-note" role="note">
                  A previsão não converte entre moedas.
                </p>
              )}
            </div>
          )}
        </div>
      </div>

      {events.length === 0 ? (
        <NoEvents />
      ) : (
        <EventTimeline
          events={events}
          summary={summary}
          silentAccountId={filteredAccountId ?? unsaid?.id ?? null}
          usualAccountName={several ? unsaid?.name : undefined}
        />
      )}
    </section>
  )
}

export default function ForecastPage() {
  const [days, setDays] = useState(90)
  const [accountId, setAccountId] = useState<number | null>(null)
  const [chosenCurrency, setChosenCurrency] = useState<CurrencyCode | null>(null)
  const tabsPrefix = useId()
  const accounts = useAccounts()
  const forecast = useForecast(days, accountId)

  const openAccounts = accounts.data?.filter((account) => !account.archived)

  const byCurrency = forecast.data?.byCurrency ?? []
  // The user's own currency opens first; a choice that no longer exists (another
  // horizon or account) falls back to it.
  const baseCurrency =
    byCurrency.find((summary) => summary.currency === forecast.data?.baseCurrency)?.currency ??
    byCurrency[0]?.currency
  const activeSummary =
    byCurrency.find((summary) => summary.currency === chosenCurrency) ??
    byCurrency.find((summary) => summary.currency === baseCurrency)
  const hasTabs = byCurrency.length > 1

  return (
    <div className="forecast-page">
      <PageHeader
        title="Previsão de caixa"
        description="Movimentação futura de caixa. Uma projeção, não uma garantia de saldo."
      />

      <div className="forecast-toolbar">
        <div role="group" aria-label="Horizonte da previsão" className="forecast-horizons">
          {HORIZONS.map((horizon) => (
            <button
              key={horizon.days}
              type="button"
              aria-pressed={days === horizon.days}
              className="btn btn-ghost forecast-horizon"
              onClick={() => setDays(horizon.days)}
            >
              {horizon.label}
            </button>
          ))}
        </div>
        <select
          className="select forecast-account"
          aria-label="Filtrar por conta"
          value={accountId !== null ? String(accountId) : ''}
          onChange={(event) => setAccountId(event.target.value ? Number(event.target.value) : null)}
        >
          <option value="">Todas as contas</option>
          {openAccounts?.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name} · {account.currency}
            </option>
          ))}
        </select>
        {hasTabs && activeSummary && (
          <CurrencyTabs
            tabs={byCurrency.map((summary) => ({
              currency: summary.currency,
              negative: summary.firstNegativeDate !== null,
            }))}
            selected={activeSummary.currency}
            onSelect={setChosenCurrency}
            idPrefix={tabsPrefix}
          />
        )}
      </div>

      {forecast.isPending ? (
        <LoadingCards variant="rows" count={6} />
      ) : forecast.isError ? (
        <ErrorState error={forecast.error} onRetry={() => forecast.refetch()} />
      ) : activeSummary ? (
        <CurrencySection
          summary={activeSummary}
          forecast={forecast.data}
          filteredAccountId={accountId}
          openAccounts={openAccounts}
          tabPanel={
            hasTabs
              ? { id: panelId(tabsPrefix), labelledBy: tabId(tabsPrefix, activeSummary.currency) }
              : undefined
          }
        />
      ) : forecast.data.events.length === 0 ? (
        <NoEvents />
      ) : (
        <EventTimeline events={forecast.data.events} silentAccountId={accountId} />
      )}
    </div>
  )
}
