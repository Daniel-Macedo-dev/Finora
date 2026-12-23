import { useCallback, useEffect, useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { useQuery, useQueryClient, type QueryKey, type UseQueryResult } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ConvertedRateNote } from '../../components/CurrencyStat'
import { api, queryString, type PageResponse } from '../../lib/api'
import { isDesktopApp } from '../../lib/desktop'
import { formatMoney, type CurrencyCode } from '../../lib/money'
import { currentMonth, todayIso } from '../../lib/month'
import { useConnection } from '../../offline/connection'
import { useOptionalVault } from '../../offline/VaultProvider'
import { useCurrentUser } from '../auth/api'
import { useCommitments } from '../commitments/api'
import { useDashboard } from '../dashboard/api'
import RecoveryCodeNotice from '../dashboard/RecoveryCodeNotice'
import { useForecast } from '../forecast/api'
import type { ForecastEvent } from '../forecast/types'
import { useAccounts } from '../shared/api'
import type { Transaction } from '../transactions/types'
import Entries from './Entries'
import WaitingRow, { type RowState } from './WaitingRow'
import WriteLine from './WriteLine'
import {
  addDays, balanceOn, billKey, CURRENCY_OF, dayMonth, IN_CURRENCY, isProvisionalOn, monthShort, SPAN_DAYS,
  waitingBills, weekday,
} from './model'
import './home.css'

/** How many entries of one month the statement asks for while connected. */
const ENTRIES_PER_MONTH = 100

/** A read that failed after the data on screen: that data is no longer current. */
function outdated(query: UseQueryResult<unknown>): boolean {
  return query.data !== undefined && query.errorUpdatedAt > query.dataUpdatedAt
}

/**
 * The entries of one month. Connected, a long page of its own; with the offline
 * copy, the first page the copy holds.
 */
function useMonthEntries(month: string, offline: boolean) {
  const size = offline ? undefined : ENTRIES_PER_MONTH
  return useQuery({
    queryKey: offline ? ['transactions', { month, page: 0 }] : ['transactions', 'statement', month],
    queryFn: () =>
      api.get<PageResponse<Transaction>>(`/transactions${queryString({ month, page: 0, size: size ?? 20 })}`),
  })
}

const signed = (value: number, currency: CurrencyCode) => `${value > 0 ? '+ ' : ''}${formatMoney(Math.abs(value), currency)}`

/** Answered bills, open rows and typed text are one account's: another one starts clean. */
export default function HomePage() {
  const signedIn = useCurrentUser().data?.id
  const vault = useOptionalVault()
  // Opened from the offline copy, the account is the copy's owner.
  return <Statement key={signedIn ?? vault?.owner?.id} />
}

function Statement() {
  const today = todayIso()
  const vault = useOptionalVault()
  const connection = useConnection()
  const fromCopy = vault?.state === 'UNLOCKED_OFFLINE'
  const offline = fromCopy || connection.state === 'OFFLINE'
  const whyId = useId()

  const client = useQueryClient()
  const dashboard = useDashboard(currentMonth())
  // The offline copy holds the 90-day forecast, not this screen's 30.
  const days30or90 = fromCopy ? 90 : SPAN_DAYS
  const forecast = useForecast(days30or90, null)
  /**
   * A write made this figure old and the new one has not arrived. Nothing is
   * written from the offline copy: its figures stand, with their date on top,
   * whatever becomes of the reads in the background.
   */
  const updating = (query: UseQueryResult<unknown>, key: QueryKey) =>
    !fromCopy && query.data !== undefined && query.isFetching && !!client.getQueryState(key)?.isInvalidated
  const newBalance = updating(dashboard, ['dashboard', currentMonth()])
  const newForecast = updating(forecast, ['forecast', days30or90, null])
  const commitments = useCommitments()
  // Nothing is recorded from figures that a read in flight, or a failed one, may
  // change. The offline copy records nothing and keeps its figures.
  const forecastCurrent = fromCopy
    || (!forecast.isFetching && !client.getQueryState(['forecast', days30or90, null])?.isInvalidated && !outdated(forecast))
  // A card purchase's total and card come from its definition.
  const definitionsCurrent = fromCopy || (!commitments.isFetching && !outdated(commitments))
  const accounts = useAccounts()
  const thisMonth = useMonthEntries(today.slice(0, 7), fromCopy)
  const lastMonth = useMonthEntries(addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7), fromCopy)

  const [rows, setRows] = useState<Record<string, RowState>>({})
  const setRow = useCallback((state: RowState) => {
    setRows((current) => ({ ...current, [billKey(state.event)]: state }))
  }, [])
  /** One bill is open at a time; the closed ones keep what was typed in them. */
  const [openBill, setOpenBill] = useState<string | null>(null)
  const [why, setWhy] = useState(false)
  const [older, setOlder] = useState(false)
  /** The bill the reason of "provisório" sends the person to. */
  const [goTo, setGoTo] = useState<string | null>(null)

  const end = addDays(today, SPAN_DAYS)
  const events = useMemo(() => forecast.data?.events ?? [], [forecast.data])
  const waiting = useMemo(() => waitingBills(events), [events])

  // A bill being answered keeps its row after the API stops listing it.
  const bills = new Map<string, ForecastEvent>(waiting)
  for (const [key, state] of Object.entries(rows)) {
    if (!bills.has(key)) bills.set(key, state.event)
  }
  const ordered = [...bills].sort(([, a], [, b]) => (a.dueDate ?? a.date).localeCompare(b.dueDate ?? b.date))

  // Only the line that waits leaves: a later installment shares its key and stays.
  const asked = new Set(waiting.values())
  const ahead = events.filter((event) => event.date <= end && !asked.has(event))
  const days = [...new Set(ahead.map((event) => event.date))]

  const read = [...(thisMonth.data?.content ?? []), ...(lastMonth.data?.content ?? [])]
    .filter((entry) => entry.date <= today)
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
  const entries = read.filter((entry) => entry.date >= addDays(today, -SPAN_DAYS))
  const todays = entries.filter((entry) => entry.date === today)
  const before = entries.filter((entry) => entry.date < today)

  // ---------- what is said ----------

  const base = dashboard.data?.baseCurrency ?? forecast.data?.baseCurrency ?? 'BRL'
  const balances = dashboard.data?.accountBalances.byCurrency ?? []
  const main = balances.find((entry) => entry.currency === base) ?? balances[0]
  const currency = main?.currency ?? base
  const others = balances.filter((entry) => entry.currency !== currency)
  const converted = dashboard.data?.accountBalances.converted ?? null
  const missing = converted && converted.status !== 'COMPLETE'
    ? [...new Set(converted.missing.map((gap) => (gap.from === base ? gap.to : gap.from)))]
    : []

  const oldForecast = !fromCopy && !newForecast && outdated(forecast)
  const oldBalance = !fromCopy && !newBalance && outdated(dashboard)
  const summary = oldForecast || newForecast
    ? undefined
    : forecast.data?.byCurrency.find((entry) => entry.currency === currency)
  // The offline copy holds a longer forecast; the screen speaks of its own span.
  const until = forecast.data && forecast.data.to < end ? forecast.data.to : end
  // Waiting bills that move this balance; one with no account moves none.
  const inCurrency = [...waiting.values()].filter((event) => event.currency === currency)
  const open = inCurrency.filter((event) => !event.unassigned)
  const loose = inCurrency.length - open.length

  // By the accounts, not the balances alone: the API lists no group for a zero
  // one. A balance still wins over a list that may be older than it.
  const empty =
    !!dashboard.data && !!forecast.data && accounts.data?.length === 0 && balances.length === 0 && events.length === 0
    && entries.length === 0 && ordered.length === 0
  // Nothing on screen says an account exists and the list has never answered: it
  // is not known yet whether there is anything to write into.
  const accountUnknown =
    accounts.data === undefined && balances.length === 0 && events.length === 0 && entries.length === 0
    && ordered.length === 0

  let headline: ReactNode
  if (dashboard.isPending) {
    headline = <>Carregando o seu saldo…</>
  } else if (newBalance) {
    // The same box as the figure, so nothing below moves while it is read.
    headline = (
      <>
        <span className="home-have">Você tem </span>
        <strong><span className="home-updating">atualizando…</span></strong>
      </>
    )
  } else if (!dashboard.data || oldBalance || (accountUnknown && accounts.isError)) {
    headline = <>O seu saldo não carregou.</>
  } else if (accountUnknown) {
    headline = <>Carregando o seu saldo…</>
  } else if (empty) {
    headline = <>Seu extrato começa com uma conta.</>
  } else if (!main) {
    headline = <>Você ainda não tem uma conta com saldo.</>
  } else {
    const figure = `${formatMoney(main.amount, currency)}${others.length > 0 ? '' : '.'}`
    headline = (
      <>
        <span className="home-have">Você tem </span>
        {/* The length lets the size follow the room: nine digits still fit a phone. */}
        <strong style={{ '--chars': figure.length } as CSSProperties}>{figure}</strong>
        {others.length > 0 && <span className="home-in"> {IN_CURRENCY[currency]}.</span>}
        {summary && (
          <span className="home-cover">
            {summary.firstNegativeDate && summary.firstNegativeDate <= until
              ? ` Falta dinheiro a partir de ${dayMonth(summary.firstNegativeDate)}.`
              : ` Cobre o previsto até ${dayMonth(until)}.`}
          </span>
        )}
      </>
    )
  }

  // Today's closing balance as the API has it: what is left after the open bills.
  const left = summary ? balanceOn(summary, events, today) : undefined
  const provisionalToday = !!summary && isProvisionalOn(summary, today)
  const likely = [...waiting].filter(([key, event]) => event.likelyRecorded && !rows[key]?.outcome)
  const whyButton = (
    <button
      type="button"
      className="home-prov"
      data-offline-allowed="true"
      aria-expanded={why}
      aria-controls={whyId}
      onClick={() => setWhy(!why)}
    >
      provisório
    </button>
  )

  let after: ReactNode = null
  if (forecast.isError && !forecast.data) {
    after = 'A previsão não carregou, então não dá para dizer até quando o dinheiro dura.'
  } else if (newForecast) {
    after = 'Atualizando os saldos previstos…'
  } else if (oldForecast) {
    after = 'A previsão não atualizou depois da última mudança, então os saldos previstos não aparecem.'
  } else if (summary && left !== undefined && open.length > 0) {
    const paysAll = open.every((event) => event.amount < 0 && event.date <= today)
    after = (
      <>
        {paysAll ? 'Pagando as contas em aberto' : 'Com o que está previsto para hoje'}
        {left < 0 ? ', o saldo vai a ' : ', ficam '}
        <span className="home-figure">
          <b>{formatMoney(left, currency)}</b>
          {provisionalToday && <> {whyButton}</>}
        </span>
        {loose > 0 ? ', sem contar as que não têm conta' : ''}
      </>
    )
  } else if (provisionalToday) {
    after = <>Saldo previsto de hoje {whyButton}</>
  }

  // How many are late and how much: the API's two figures, or neither.
  // A late income is not a late bill. "listadas": the API leaves out recurring
  // bills older than 30 days, so the figures are not the whole debt.
  const late = [...waiting.values()].some((event) => event.dueStatus === 'LATE' && event.amount < 0)
  const lateFigures = oldForecast || newForecast ? [] : (forecast.data?.byCurrency ?? []).flatMap((entry) =>
    entry.lateCount && entry.lateTotal !== undefined
      ? [`${entry.lateCount} ${entry.lateCount === 1 ? 'atrasada listada' : 'atrasadas listadas'} · ${formatMoney(Math.abs(entry.lateTotal), entry.currency)}`]
      : [])

  const lowest = !empty && summary && summary.lowestBalanceDate <= until ? summary : null
  const provisionalAhead = !!summary
    && ahead.some((event) => event.currency === currency && isProvisionalOn(summary, event.date))

  const retry = () => {
    void dashboard.refetch()
    void forecast.refetch()
    void accounts.refetch()
  }
  // What is ahead could not be read: its own panel says so and reads again.
  const forecastFailed = !newForecast && (oldForecast || (forecast.isError && !forecast.data))
  const retryButton = (
    <button type="button" className="home-link" data-offline-allowed="true" onClick={retry}>Tentar novamente</button>
  )

  const see = (key: string) => {
    setWhy(false)
    setOpenBill(key)
    setGoTo(key)
  }
  useEffect(() => {
    if (!goTo) return
    document.querySelector<HTMLElement>(`[data-bill="${goTo}"]`)?.focus()
    setGoTo(null)
  }, [goTo])

  useEffect(() => {
    if (!why) return
    const close = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // The focus may be inside what closes: the mark that opened it takes it back.
      document.querySelector<HTMLElement>('.home-prov')?.focus()
      setWhy(false)
    }
    document.addEventListener('keydown', close)
    return () => document.removeEventListener('keydown', close)
  }, [why])

  // While the entry line is on screen, the header need not offer a second one.
  // Offline the line cannot send, so the header's one (which queues) stays.
  const [writeLine, setWriteLine] = useState<HTMLElement | null>(null)
  useEffect(() => {
    if (!writeLine || offline || empty || typeof IntersectionObserver !== 'function') return
    const root = document.documentElement
    const observer = new IntersectionObserver(
      // Several changes can arrive together: the last one is where it is now.
      (changes) => root.toggleAttribute('data-entry-in-view', changes[changes.length - 1].isIntersecting),
      { rootMargin: '-64px 0px 0px 0px' },
    )
    observer.observe(writeLine)
    return () => {
      observer.disconnect()
      root.removeAttribute('data-entry-in-view')
    }
  }, [writeLine, offline, empty])

  return (
    <div className="home">
      <header className="home-head">
        <h1 data-empty={empty || undefined}>{headline}</h1>
        <div data-testid="lead">
          {after && <p className="home-lead">{after}</p>}
          {lowest && (
            <p className="home-lowest">
              Menor saldo:{' '}
              <b style={{ '--chars': formatMoney(lowest.lowestBalance, currency).length } as CSSProperties}>
                {formatMoney(lowest.lowestBalance, currency)}
              </b>{' '}
              em {dayMonth(lowest.lowestBalanceDate)}
              {isProvisionalOn(lowest, lowest.lowestBalanceDate) && <span className="home-lowest-prov">, provisório</span>}
            </p>
          )}
          {why && (
            <div className="home-why" id={whyId}>
              <p>
                {likely.length === 0 && 'Uma conta talvez já esteja lançada.'}
                {likely.length === 1
                  && `A conta ${likely[0][1].description}, de ${formatMoney(Math.abs(likely[0][1].amount), likely[0][1].currency)}, talvez já esteja lançada.`}
                {likely.length > 1
                  && `Talvez já estejam lançadas: ${likely.map(([, event]) => `${event.description}, de ${formatMoney(Math.abs(event.amount), event.currency)}`).join('; ')}.`}
              </p>
              {likely.map(([key, event]) => (
                <button key={key} type="button" className="home-link" data-offline-allowed="true" onClick={() => see(key)}>
                  {likely.length === 1 ? 'Ver a conta' : `Ver ${event.description}`}
                </button>
              ))}
            </div>
          )}
          {forecast.data && !newForecast && !empty && waiting.size === 0 && <p className="home-lead">Nenhuma conta esperando.</p>}
          {/* Once for the page: the rows and the entry line do not repeat it. */}
          {offline && !empty && (
            <p className="home-needs">
              {/* The banner says "Anotar gasto" queues: name it, since the line below does not. */}
              {fromCopy && !isDesktopApp()
                ? 'Responder aqui só funciona quando o Finora está respondendo. Para anotar, use “Anotar gasto” no topo: entra na fila.'
                : 'Responder e anotar aqui só funcionam quando o Finora está respondendo.'}
            </p>
          )}
        </div>
        {others.length > 0 && !oldBalance && !newBalance && (
          <>
            <p className="home-others">
              Fora {currency === 'BRL' ? 'dos reais' : 'da moeda principal'}:{' '}
              {others.map((entry) => formatMoney(entry.amount, entry.currency)).join('; ')}.{' '}
              {missing.length > 0 ? (
                <>
                  Sem total geral, falta a cotação {missing.map((code) => CURRENCY_OF[code]).join(' e ')}.{' '}
                  <Link to="/exchange-rates">Informar cotação</Link>
                </>
              ) : converted?.status === 'COMPLETE' && converted.amount != null ? (
                `Somando tudo, ${formatMoney(converted.amount, base)}.`
              ) : null}
            </p>
            {/* A converted total only with its quotation in sight. */}
            {converted?.status === 'COMPLETE' && <ConvertedRateNote converted={converted} />}
          </>
        )}
        {/* With the account unknown the forecast's own panel is not there to offer the retry. */}
        {(accountUnknown
          ? accounts.isError || dashboard.isError || forecastFailed
          : !forecastFailed && (dashboard.isError || oldBalance)) && (
          <p className="home-error" role="alert">
            Parte do extrato não carregou.{' '}
            {retryButton}
          </p>
        )}
      </header>

      {/* Under the head, so the balance stays the first thing on the page. */}
      <RecoveryCodeNotice />

      {empty && (
        <>
          <p className="home-first">
            <Link className="btn btn-primary" to="/accounts">Cadastrar a primeira conta</Link>
          </p>
          {/* The shape of what will be here; nothing to fill in yet. */}
          <ul className="home-ghosts" aria-label="O que vai aparecer aqui">
            <li>Contas que esperam resposta</li>
            <li>Gastos de hoje</li>
            <li>O que vem pela frente</li>
          </ul>
        </>
      )}

      {!empty && !accountUnknown && <div className="home-cols">
        <div>
          {ordered.length > 0 && (
            <section aria-label="Esperando a sua resposta" className="home-bills">
              <h2 className="visually-hidden">Esperando a sua resposta</h2>
              {late && <p className="home-late-line">{lateFigures.length > 0 ? lateFigures.join('; ') : 'Contas atrasadas'}</p>}
              {ordered.map(([key, event]) => (
                <WaitingRow
                  key={key}
                  billId={key}
                  event={event}
                  state={rows[key]}
                  stillWaiting={waiting.has(key)}
                  current={forecastCurrent && (event.source !== 'PROJECTED_RECURRING_CARD_PURCHASE' || definitionsCurrent)}
                  forecastAt={forecast.dataUpdatedAt}
                  commitment={commitments.data?.find((entry) => entry.id === event.commitmentId)}
                  offline={offline}
                  open={openBill === key}
                  onToggle={() => setOpenBill(openBill === key ? null : key)}
                  onState={setRow}
                  entries={read}
                />
              ))}
            </section>
          )}

          <section className="home-today-section" aria-labelledby="home-today">
            <h2 id="home-today">
              Hoje, {weekday(today)} {dayMonth(today)}
            </h2>
            <div ref={setWriteLine}>
              <WriteLine baseCurrency={base} offline={offline} />
            </div>
            {todays.length > 0 && <h3 className="home-logged">Anotado hoje</h3>}
            <Entries entries={todays} />
          </section>
        </div>

        <div className="home-ahead-side">
          {forecastFailed && (
            <section aria-labelledby="home-ahead">
              <div className="home-ahead-head">
                <h2 id="home-ahead">O que vem pela frente</h2>
              </div>
              <p className="home-error" role="alert">
                Os saldos previstos não carregaram.{' '}
                {retryButton}
              </p>
            </section>
          )}
          {ahead.length > 0 && !forecastFailed && (
            <section aria-labelledby="home-ahead">
              <div className="home-ahead-head">
                <h2 id="home-ahead">O que vem pela frente</h2>
                {/* The name of the column of balances. */}
                {newForecast
                  ? <span role="status">atualizando…</span>
                  : <span>{provisionalAhead ? 'saldos provisórios' : 'saldos'}</span>}
              </div>
              <ol className="home-days">
                {days.map((day) => (
                  <li key={day} className="home-day">
                    <p className="home-day-date" aria-hidden="true">
                      <b>{day.slice(8, 10)}</b> <span>{monthShort(day)}</span>
                    </p>
                    <ul>
                      {ahead.filter((event) => event.date === day).map((event, index) => {
                        const income = event.amount > 0
                        const provisional = !!summary && event.currency === currency && isProvisionalOn(summary, event.date)
                        const isLowest = !!summary && event.currency === currency
                          && event.date === summary.lowestBalanceDate && event.balanceAfter === summary.lowestBalance
                        // Said on the lowest row; the others are quieter and keep it for a screen reader.
                        const fica = <span className={isLowest ? undefined : 'visually-hidden'}>fica </span>
                        return (
                          <li
                            key={`${billKey(event)}-${event.transactionId ?? ''}-${index}`}
                            data-income={income || undefined}
                            data-lowest={isLowest || undefined}
                          >
                            <p className="home-what">
                              <span>
                                <span className="visually-hidden">{dayMonth(event.date)}: {income ? 'entrada, ' : ''}</span>
                                {event.source === 'CARD_INVOICE' && event.creditCardId != null ? (
                                  <Link to={`/credit-cards/${event.creditCardId}/invoices/${event.invoiceId}`}>{event.description}</Link>
                                ) : event.description}
                              </span>
                              <span className="home-what-amount">{signed(event.amount, event.currency)}</span>
                            </p>
                            <p className="home-ends">
                              {isLowest && <span className="home-low">menor saldo</span>}
                              {event.balanceAfter == null ? 'sem conta definida' : newForecast ? (
                                <span>{fica}<b aria-label="atualizando">…</b></span>
                              ) : (
                                <span>
                                  {fica}<b>{formatMoney(event.balanceAfter, event.currency)}</b>
                                  {provisional && <span className="visually-hidden">, provisório</span>}
                                </span>
                              )}
                            </p>
                          </li>
                        )
                      })}
                    </ul>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <div className="home-older">
            <button
              type="button"
              className="home-link"
              data-offline-allowed="true"
              aria-expanded={older}
              onClick={() => setOlder(!older)}
            >
              Lançamentos antigos
            </button>
            {older && (
              <>
                {before.length > 0 ? <Entries entries={before} dated /> : <p>Nada nos últimos {SPAN_DAYS} dias.</p>}
                <Link to="/transactions">Ver todos em Transações</Link>
              </>
            )}
          </div>
        </div>
      </div>}
    </div>
  )
}
