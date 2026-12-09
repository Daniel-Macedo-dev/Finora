import { useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import Money from '../../components/Money'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { formatDate, formatMonth } from '../../lib/format'
import { currencyLabel, formatMoney, type CurrencyCode } from '../../lib/money'
import { useAccounts } from '../shared/api'
import BalanceChart from './BalanceChart'
import { useForecast } from './api'
import {
  FORECAST_SOURCE_LABELS,
  type Forecast,
  type ForecastCurrencySummary,
  type ForecastEvent,
} from './types'
import './forecast.css'

const HORIZONS = [
  { days: 30, label: '30 dias' },
  { days: 90, label: '90 dias' },
  { days: 180, label: '6 meses' },
  { days: 365, label: '12 meses' },
]

function eventRoute(event: ForecastEvent): string | null {
  if (event.invoiceId !== null && event.creditCardId !== null) {
    return `/credit-cards/${event.creditCardId}/invoices/${event.invoiceId}`
  }
  if (event.creditCardId !== null) {
    return `/credit-cards/${event.creditCardId}`
  }
  if (event.commitmentId !== null) {
    return '/commitments'
  }
  if (event.transactionId !== null) {
    return '/transactions'
  }
  return null
}

/** Only a balance below zero is coloured: a page of green numbers says nothing. */
function negativeTone(value: number): string {
  return value < 0 ? 'money-negative' : ''
}

/**
 * Everything that belongs to one denomination: its balances, its warning, its
 * chart and its monthly table.
 *
 * <p>Rendering these per currency is the whole point. A single set of cards
 * would have to show one number, and the only way to produce one across
 * currencies is to invent it.
 *
 * <p>Exactly one currency per screen gets the display-size balance (the user's
 * own); the others are set in the smaller figure size, so size never ranks one
 * currency above another by accident.
 */
function CurrencySection({
  summary,
  forecast,
  showHeading,
  primary,
}: {
  summary: ForecastCurrencySummary
  forecast: Forecast
  showHeading: boolean
  primary: boolean
}) {
  const currency = summary.currency
  // With a currency heading the section titles are one level deeper.
  const SectionTitle = showHeading ? 'h3' : 'h2'
  return (
    <section
      aria-label={`Previsão em ${currency}`}
      className={`forecast-currency${primary ? '' : ' forecast-currency-secondary'}`}
    >
      {showHeading && <h2 className="forecast-currency-heading t-title">{currencyLabel(currency)}</h2>}

      <div className={`forecast-hero${primary ? ' enter' : ''}`}>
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
            <strong>{formatMoney(summary.closingBalance, currency)}</strong>.
          </p>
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

      {summary.firstNegativeDate && (
        <div className="forecast-warning" role="alert">
          <AlertTriangle size={20} strokeWidth={1.75} aria-hidden="true" />
          <span>
            O saldo projetado em <strong>{currency}</strong> fica{' '}
            <strong>negativo em {formatDate(summary.firstNegativeDate)}</strong>. Considere
            antecipar receitas ou adiar despesas.
          </span>
        </div>
      )}

      {(summary.unassignedInflows > 0 || summary.unassignedOutflows > 0) && (
        <div className="forecast-warning forecast-warning-neutral" role="status">
          <AlertTriangle size={20} strokeWidth={1.75} aria-hidden="true" />
          <span>
            Fluxos em {currency} sem conta definida — não afetam o saldo projetado: entradas de{' '}
            {formatMoney(summary.unassignedInflows, currency)} e saídas de{' '}
            {formatMoney(summary.unassignedOutflows, currency)}. Defina contas de destino nos
            recorrentes ou uma conta padrão de pagamento nos cartões.
          </span>
        </div>
      )}

      <section className="forecast-section">
        <SectionTitle className="t-title">Saldo projetado ({currency})</SectionTitle>
        <p className="forecast-section-note">
          A linha considera apenas valores em {currency} com conta definida e fontes
          determinísticas — projeções não são garantia de saldo.
        </p>
        <BalanceChart
          summary={summary}
          events={forecast.events}
          from={forecast.from}
          to={forecast.to}
        />
      </section>

      {summary.months.length > 0 && (
        <section className="forecast-section">
          <SectionTitle className="t-title">Resumo mensal ({currency})</SectionTitle>
          <div className="table-wrap">
            <table className="data forecast-months">
              <caption className="visually-hidden">Resumo mensal em {currency}</caption>
              <thead>
                <tr>
                  <th scope="col">Mês</th>
                  <th scope="col" className="num">
                    Entradas
                  </th>
                  <th scope="col" className="num">
                    Saídas
                  </th>
                  <th scope="col" className="num">
                    Saldo ao fim
                  </th>
                </tr>
              </thead>
              <tbody>
                {summary.months.map((month) => (
                  <tr key={month.month}>
                    <td data-col="month">{formatMonth(month.month)}</td>
                    <td className="num" data-col="in" data-label="Entradas">
                      <Money value={month.inflows} currency={currency} />
                    </td>
                    <td className="num" data-col="out" data-label="Saídas">
                      <Money value={month.outflows} currency={currency} />
                    </td>
                    <td className="num" data-col="end" data-label="Saldo ao fim">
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

function EventAmount({ amount, currency }: { amount: number; currency: CurrencyCode }) {
  return (
    <>
      {amount > 0 && <span className="forecast-sign">+</span>}
      <Money value={amount} currency={currency} signed />
    </>
  )
}

export default function ForecastPage() {
  const [days, setDays] = useState(90)
  const [accountId, setAccountId] = useState<number | null>(null)
  const accounts = useAccounts()
  const forecast = useForecast(days, accountId)

  const openAccounts = (accounts.data ?? []).filter((account) => !account.archived)

  const byCurrency = forecast.data?.byCurrency ?? []
  const primaryCurrency =
    byCurrency.find((summary) => summary.currency === forecast.data?.baseCurrency)?.currency ??
    byCurrency[0]?.currency

  return (
    <div className="forecast-page">
      <PageHeader
        title="Previsão de caixa"
        description="Movimentação futura de dinheiro: lançamentos registrados, recorrentes projetados e faturas de cartão no vencimento."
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
          {byCurrency.length > 1 && (
            <p className="forecast-multi-note" role="note">
              Esta previsão envolve {byCurrency.length} moedas. Cada uma tem seu próprio saldo,
              gráfico e resumo — os valores não são somados entre moedas, porque isso exigiria
              cotações, que ainda não existem no Finora.
            </p>
          )}

          {byCurrency.map((summary) => (
            <CurrencySection
              key={summary.currency}
              summary={summary}
              forecast={forecast.data}
              showHeading={byCurrency.length > 1}
              primary={summary.currency === primaryCurrency}
            />
          ))}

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
              <ul className="forecast-timeline">
                {forecast.data.events.map((event, index) => {
                  const route = eventRoute(event)
                  return (
                    <li key={`${event.date}-${event.description}-${index}`} className="forecast-event">
                      <span className="forecast-event-title">
                        {route ? (
                          <Link to={route} className="forecast-event-link">
                            {event.description}
                          </Link>
                        ) : (
                          event.description
                        )}
                      </span>
                      <span className="forecast-event-meta">
                        <time className="forecast-event-date" dateTime={event.date}>
                          {formatDate(event.date)}
                        </time>
                        <span className="forecast-event-source">
                          {FORECAST_SOURCE_LABELS[event.source]}
                          {event.accountName && ` · ${event.accountName}`}
                          {event.unassigned && ' · sem conta definida'}
                        </span>
                      </span>
                      <span className="forecast-event-amount">
                        <EventAmount amount={event.amount} currency={event.currency} />
                      </span>
                      {event.balanceAfter !== null && (
                        <span className="forecast-event-balance">
                          saldo {formatMoney(event.balanceAfter, event.currency)}
                        </span>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        </>
      ) : null}
    </div>
  )
}
