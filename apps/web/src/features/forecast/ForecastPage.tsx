import { useId, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import Money from '../../components/Money'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { formatDate, formatMonth } from '../../lib/format'
import { formatMoney, type CurrencyCode } from '../../lib/money'
import { useAccounts } from '../shared/api'
import BalanceChart from './BalanceChart'
import CurrencyTabs from './CurrencyTabs'
import { panelId, tabId } from './currencyTabIds'
import EventTimeline from './EventTimeline'
import { useForecast } from './api'
import type { Forecast, ForecastCurrencySummary } from './types'
import './forecast.css'

const HORIZONS = [
  { days: 30, label: '30 dias' },
  { days: 90, label: '90 dias' },
  { days: 180, label: '6 meses' },
  { days: 365, label: '12 meses' },
]

/** Only a balance below zero is coloured: a page of green numbers says nothing. */
function negativeTone(value: number): string {
  return value < 0 ? 'money-negative' : ''
}

interface TabPanelProps {
  id: string
  labelledBy: string
}

/**
 * Everything that belongs to one denomination: its balance, the chart, the
 * warnings, the figures behind them and its monthly table.
 *
 * <p>One currency is on screen at a time (the tabs above choose it): a single set
 * of cards would have to show one number, and the only way to produce one across
 * currencies is to invent it.
 *
 * <p>The balance and the chart share the first screen: today's balance and what
 * explains it on one side, the line it comes from on the other. Below 1280px the
 * order is balance, chart, figures.
 */
function CurrencySection({
  summary,
  forecast,
  tabPanel,
  showCurrencyNote = false,
}: {
  summary: ForecastCurrencySummary
  forecast: Forecast
  /** Set when the section is the panel of a tab; it then replaces the region role. */
  tabPanel?: TabPanelProps
  /** One line under the chart: the projection does not convert between currencies. */
  showCurrencyNote?: boolean
}) {
  const currency = summary.currency
  // Only the sides the API reports as non-zero: "entradas R$ 0,00" says nothing.
  const unassignedParts = [
    { label: 'entradas', value: summary.unassignedInflows },
    { label: 'saídas', value: summary.unassignedOutflows },
  ].filter((part) => part.value > 0)
  const hasUnassigned = unassignedParts.length > 0
  return (
    <section
      {...(tabPanel
        ? { id: tabPanel.id, role: 'tabpanel', 'aria-labelledby': tabPanel.labelledBy, tabIndex: 0 }
        : { 'aria-label': `Previsão em ${currency}` })}
      className="forecast-currency"
    >
      <div className="forecast-hero enter">
        <div className="forecast-hero-main">
          <p className="forecast-kicker">
            Saldo hoje <span className="currency-total-code">{currency}</span>
          </p>
          <p className="forecast-balance">
            <Money
              value={summary.openingBalance}
              currency={currency}
              className={negativeTone(summary.openingBalance)}
            />
          </p>
          <p className="forecast-story">
            Em {formatDate(forecast.to)}, o saldo projetado é{' '}
            <strong>
              <Money value={summary.closingBalance} currency={currency} />
            </strong>
            .
          </p>
        </div>

        <div className="forecast-hero-side">
          <h2 className="t-title">Saldo projetado ({currency})</h2>

          {summary.firstNegativeDate && (
            <div className="forecast-warning" role="alert">
              <AlertTriangle size={16} strokeWidth={1.75} aria-hidden="true" />
              <span>
                Saldo em <strong>{currency}</strong> fica{' '}
                <strong>negativo em {formatDate(summary.firstNegativeDate)}</strong>.
              </span>
            </div>
          )}

          <BalanceChart
            summary={summary}
            events={forecast.events}
            from={forecast.from}
            to={forecast.to}
          />

          {hasUnassigned && (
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

          {showCurrencyNote && (
            <p className="forecast-multi-note" role="note">
              A previsão não converte entre moedas.
            </p>
          )}
        </div>

        <dl className="forecast-facts">
          <div>
            <dt>Menor saldo projetado</dt>
            <dd>
              <Money
                value={summary.lowestBalance}
                currency={currency}
                className={negativeTone(summary.lowestBalance)}
              />
              <span className="forecast-fact-note">em {formatDate(summary.lowestBalanceDate)}</span>
            </dd>
          </div>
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
      </div>

      {summary.months.length > 0 && (
        <section className="forecast-section">
          <h2 className="t-title">Resumo mensal ({currency})</h2>
          <div className="table-wrap">
            {/* Explicit roles: the stacked layout turns rows and cells into blocks. */}
            <table className="data forecast-months" role="table">
              <caption className="visually-hidden">Resumo mensal em {currency}</caption>
              <thead role="rowgroup">
                <tr role="row">
                  <th scope="col" role="columnheader">
                    Mês
                  </th>
                  <th scope="col" role="columnheader" className="num">
                    Entradas
                  </th>
                  <th scope="col" role="columnheader" className="num">
                    Saídas
                  </th>
                  <th scope="col" role="columnheader" className="num">
                    Saldo ao fim
                  </th>
                </tr>
              </thead>
              <tbody role="rowgroup">
                {summary.months.map((month) => (
                  <tr key={month.month} role="row">
                    <td role="rowheader" data-col="month">
                      {formatMonth(month.month)}
                    </td>
                    <td role="cell" className="num" data-col="in" data-label="Entradas">
                      <Money value={month.inflows} currency={currency} />
                    </td>
                    <td role="cell" className="num" data-col="out" data-label="Saídas">
                      <Money value={month.outflows} currency={currency} />
                    </td>
                    <td role="cell" className="num" data-col="end" data-label="Saldo ao fim">
                      <Money
                        value={month.endBalance}
                        currency={currency}
                        className={negativeTone(month.endBalance)}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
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

  const openAccounts = (accounts.data ?? []).filter((account) => !account.archived)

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
          {openAccounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name} · {account.currency}
            </option>
          ))}
        </select>
      </div>

      {forecast.isPending ? (
        <LoadingCards variant="stat" count={3} />
      ) : forecast.isError ? (
        <ErrorState error={forecast.error} onRetry={() => forecast.refetch()} />
      ) : forecast.data ? (
        <>
          {hasTabs && activeSummary && (
            <div className="forecast-currency-bar">
              <CurrencyTabs
                tabs={byCurrency.map((summary) => ({
                  currency: summary.currency,
                  negative: summary.firstNegativeDate !== null,
                }))}
                selected={activeSummary.currency}
                onSelect={setChosenCurrency}
                idPrefix={tabsPrefix}
              />
            </div>
          )}

          {activeSummary && (
            <CurrencySection
              summary={activeSummary}
              forecast={forecast.data}
              showCurrencyNote={hasTabs}
              tabPanel={
                hasTabs
                  ? {
                      id: panelId(tabsPrefix),
                      labelledBy: tabId(tabsPrefix, activeSummary.currency),
                    }
                  : undefined
              }
            />
          )}

          <section className="forecast-section forecast-events" aria-labelledby="forecast-events-heading">
            <h2 id="forecast-events-heading" className="t-title">
              Eventos projetados
            </h2>
            {forecast.data.events.length === 0 ? (
              <EmptyState
                title="Nenhum evento no horizonte"
                description="Cadastre recorrentes ou registre lançamentos futuros para projetar o caixa."
                action={
                  <Link to="/commitments" className="btn btn-primary">
                    Cadastrar recorrente
                  </Link>
                }
              />
            ) : (
              <EventTimeline events={forecast.data.events} />
            )}
          </section>
        </>
      ) : null}
    </div>
  )
}
