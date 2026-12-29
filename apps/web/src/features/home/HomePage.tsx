import { useCallback, useEffect, useId, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query'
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
import { followChanges } from './changes'
import Entries from './Entries'
import WaitingRow, { type RowState } from './WaitingRow'
import WriteLine from './WriteLine'
import { useFocusAfter } from './useFocusAfter'
import {
  addDays, balanceOn, billKey, CURRENCY_OF, dayMonth, IN_CURRENCY, isProvisionalOn, monthShort, SPAN_DAYS,
  waitingBills, weekday,
} from './model'
import './home.css'

/** The longest page the API answers. */
const ENTRIES_PER_PAGE = 100
/** A bill shows entries from a few days before its due day, so the read goes further back. */
const ENTRIES_BEFORE_SPAN = 5

/** A read that failed after the data on screen: that data is no longer current. */
function outdated(query: UseQueryResult<unknown>): boolean {
  return query.data !== undefined && query.errorUpdatedAt > query.dataUpdatedAt
}

/**
 * The entries of one month. Connected, page after page until the day `since` is
 * passed; with the offline copy, the first page the copy holds.
 */
function useMonthEntries(month: string, since: string, offline: boolean, enabled = true) {
  return useQuery({
    queryKey: offline ? ['transactions', { month, page: 0 }] : ['transactions', 'statement', month, since],
    enabled,
    queryFn: async () => {
      const read = (page: number, size: number) =>
        api.get<PageResponse<Transaction>>(`/transactions${queryString({ month, page, size })}`)
      if (offline) return read(0, 20)
      // By id: an entry saved between two pages pushes one into the next.
      const found = new Map<number, Transaction>()
      for (let page = 0; ; page++) {
        const answer = await read(page, ENTRIES_PER_PAGE)
        for (const entry of answer.content) found.set(entry.id, entry)
        // Newest first: once one is older than `since`, the rest are too.
        const oldest = answer.content.at(-1)
        if (!oldest || oldest.date < since || !(page + 1 < answer.totalPages)) {
          return { ...answer, content: [...found.values()] }
        }
      }
    },
  })
}

/**
 * Where a "Tentar novamente" hands the focus once its read has answered: the
 * first of these on screen. The button itself leads, for a read that failed again.
 */
const AFTER_RETRY = {
  page: ['[data-retry="page"]', '[data-retry="ahead"]', '.home-head h1'],
  ahead: ['[data-retry="ahead"]', '#home-ahead', '.home-head h1'],
  today: ['[data-retry="today"]', '.home-today-section .home-entries', '#home-today'],
  older: ['[data-retry="older"]', '.home-older .home-entries', '.home-older p'],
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
  const changed = followChanges(client)
  const balanceChanged = changed(['dashboard', currentMonth()])
  const forecastChanged = changed(['forecast', days30or90, null])
  const newBalance = !fromCopy && dashboard.data !== undefined && dashboard.isFetching && balanceChanged
  const newForecast = !fromCopy && forecast.data !== undefined && forecast.isFetching && forecastChanged
  const commitments = useCommitments()
  // Nothing is recorded from figures that a read in flight, or a failed one, may
  // change. The offline copy records nothing and keeps its figures.
  const forecastCurrent = fromCopy
    || (!forecast.isFetching && !client.getQueryState(['forecast', days30or90, null])?.isInvalidated && !outdated(forecast))
  // A card purchase's total and card come from its definition.
  const definitionsCurrent = fromCopy || (!commitments.isFetching && !outdated(commitments))
  const accounts = useAccounts()
  // The 30 days can reach into a third month (1 March starts in January).
  const since = addDays(today, -SPAN_DAYS - ENTRIES_BEFORE_SPAN)
  const previous = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7)
  const thirdMonth = since.slice(0, 7) < previous
  const thisMonth = useMonthEntries(today.slice(0, 7), since, fromCopy)
  const lastMonth = useMonthEntries(previous, since, fromCopy)
  const earliest = useMonthEntries(since.slice(0, 7), since, fromCopy, thirdMonth)
  const months = thirdMonth ? [thisMonth, lastMonth, earliest] : [thisMonth, lastMonth]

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

  const read = months.flatMap((month) => month.data?.content ?? [])
    .filter((entry) => entry.date <= today)
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
  const entries = read.filter((entry) => entry.date >= addDays(today, -SPAN_DAYS))
  const todays = entries.filter((entry) => entry.date === today)
  const before = entries.filter((entry) => entry.date < today)

  // ---------- what is said ----------

  const base = dashboard.data?.baseCurrency ?? forecast.data?.baseCurrency ?? 'BRL'
  const balances = dashboard.data?.accountBalances.byCurrency ?? []
  // The API lists no group for a zero balance: the accounts say which one is zero.
  const active = accounts.data?.filter((account) => !account.archived)
  const inBase = balances.find((entry) => entry.currency === base)
  const zero = (code: CurrencyCode) => ({ currency: code, amount: 0 })
  const main = inBase ?? (active
    ? active.some((account) => account.currency === base)
      ? zero(base)
      : balances[0] ?? (active[0] && zero(active[0].currency))
    : accounts.isError ? balances[0] : undefined)
  // Unread accounts may hold the main currency at zero: then nothing is "covered".
  const knowsMain = !!inBase || !!active
  // An older list says nothing about which accounts there are now.
  const accountsUnread = accounts.isError || outdated(accounts)
  /** The headline has its answer: without it, no line says nothing waits. */
  const answered = !!main || (!!active && !accountsUnread)
  const currency = main?.currency ?? base
  const others = balances.filter((entry) => entry.currency !== currency)
  const converted = dashboard.data?.accountBalances.converted ?? null
  const missing = converted && converted.status !== 'COMPLETE'
    ? [...new Set(converted.missing.map((gap) => (gap.from === base ? gap.to : gap.from)))]
    : []

  // A failed read hides the figures only when a change may have altered them.
  const oldForecast = !fromCopy && !newForecast && outdated(forecast) && forecastChanged
  const oldBalance = !fromCopy && !newBalance && outdated(dashboard) && balanceChanged
  const keptForecast = !fromCopy && outdated(forecast) && !forecastChanged
  const keptBalance = !fromCopy && outdated(dashboard) && !balanceChanged
  const summaryOf = (code: CurrencyCode) => oldForecast || newForecast
    ? undefined
    : forecast.data?.byCurrency.find((entry) => entry.currency === code)
  const summary = summaryOf(currency)
  const provisionalFor = (event: ForecastEvent) => {
    const own = summaryOf(event.currency)
    return !!own && isProvisionalOn(own, event.date)
  }
  // The offline copy holds a longer forecast; the screen speaks of its own span.
  const until = forecast.data && forecast.data.to < end ? forecast.data.to : end
  // Waiting bills that move this balance; one with no account moves none.
  const inCurrency = [...waiting.values()].filter((event) => event.currency === currency)
  const open = inCurrency.filter((event) => !event.unassigned)
  const loose = inCurrency.length - open.length

  // What has no account moves no balance, so the home says what was left out.
  // The totals are the whole forecast's: a longer one speaks by its events, with
  // no amounts.
  const longer = !!forecast.data && forecast.data.to > end
  const unassigned = events.filter((event) => event.unassigned && event.currency === currency && event.date <= end)
  const outLeftOut = !!summary && (longer ? unassigned.some((event) => event.amount < 0) : summary.unassignedOutflows > 0)
  let leftOut: string | null = null
  if (summary && longer) {
    if (unassigned.length > 0) leftOut = 'Há contas sem conta definida, fora deste cálculo.'
  } else if (summary) {
    const amounts = [
      summary.unassignedOutflows > 0 && `${formatMoney(summary.unassignedOutflows, currency)} a pagar`,
      summary.unassignedInflows > 0 && `${formatMoney(summary.unassignedInflows, currency)} a receber`,
    ].filter(Boolean)
    if (amounts.length > 0) leftOut = `Sem conta definida, fora deste cálculo: ${amounts.join(' e ')}.`
  }

  // Nothing on screen says an account exists and the list has not answered: never,
  // or with an empty list kept from before a reread that failed. It is not known
  // whether there is anything to write into. The offline copy's list stands.
  const accountUnknown =
    (accounts.data === undefined || (!fromCopy && accounts.data.length === 0 && accountsUnread))
    && balances.length === 0 && events.length === 0 && entries.length === 0 && ordered.length === 0
  // By the accounts, not the balances alone: the API lists no group for a zero
  // one. A balance still wins over a list that may be older than it.
  const empty =
    !accountUnknown && !!dashboard.data && !!forecast.data && accounts.data?.length === 0 && balances.length === 0
    && events.length === 0 && entries.length === 0 && ordered.length === 0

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
  } else if (!dashboard.data || oldBalance || (accountUnknown && accountsUnread)) {
    headline = <>O seu saldo não carregou.</>
  } else if (accountUnknown) {
    headline = <>Carregando o seu saldo…</>
  } else if (empty) {
    headline = <>Seu extrato começa com uma conta.</>
  } else if (!main) {
    headline = accountsUnread
      ? <>O seu saldo não carregou.</>
      : active ? <>Você não tem nenhuma conta ativa.</> : <>Carregando o seu saldo…</>
  } else {
    const negative = main.amount < 0
    const figure = `${formatMoney(Math.abs(main.amount), currency)}${others.length > 0 || negative ? '' : '.'}`
    headline = (
      <>
        <span className="home-have">{negative ? 'Você está ' : 'Você tem '}</span>
        {/* The length lets the size follow the room: nine digits still fit a phone. */}
        <strong style={{ '--chars': figure.length } as CSSProperties}>{figure}</strong>
        {negative && <span> no negativo{others.length > 0 ? '' : '.'}</span>}
        {others.length > 0 && <span className="home-in"> {IN_CURRENCY[currency]}.</span>}
        {!negative && knowsMain && summary && (
          <span className="home-cover">
            {summary.firstNegativeDate && summary.firstNegativeDate <= until
              ? ` Falta dinheiro a partir de ${dayMonth(summary.firstNegativeDate)}.`
              : outLeftOut
                ? ` Cobre até ${dayMonth(until)} o que tem conta definida.`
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
  const provisionalAhead = ahead.some(provisionalFor)

  const focusAfter = useFocusAfter()
  const retry = () => Promise.all([dashboard, forecast, accounts, commitments, ...months].map((query) => query.refetch()))
  // A card purchase, and a bill with no account that the list never brought,
  // wait on their definition: without it, posting stays held.
  const definitionsFailed = !fromCopy && commitments.errorUpdatedAt > commitments.dataUpdatedAt
    && [...waiting.values()].some((event) => event.source === 'PROJECTED_RECURRING_CARD_PURCHASE'
      || (event.source !== 'CARD_INVOICE' && event.unassigned
        && !commitments.data?.some((entry) => entry.id === event.commitmentId)))
  // What is ahead could not be read: its own panel says so and reads again.
  const forecastFailed = !newForecast && (oldForecast || (forecast.isError && !forecast.data))
  const retryButton = (place: keyof typeof AFTER_RETRY) => (
    <button
      type="button"
      className="home-link"
      data-retry={place}
      data-offline-allowed="true"
      onClick={() => focusAfter(retry(), () => AFTER_RETRY[place]
        .map((selector) => document.querySelector<HTMLElement>(selector))
        .find((found) => !!found))}
    >
      Tentar novamente
    </button>
  )

  // A list that was not all read never says there is nothing in it.
  const entriesMissing = months.some((month) => month.data === undefined)
  const entriesShort = fromCopy
    && (entriesMissing || months.some((month) => (month.data?.totalPages ?? 1) > 1))
  const entriesFailed = months.some((month) => month.data === undefined && month.isError)
  // The same note stands under today and under the older entries.
  const entriesNote = (place: 'today' | 'older'): ReactNode => {
    if (fromCopy) {
      return entriesShort ? <p className="home-note">A cópia offline não tem todos os lançamentos.</p> : null
    }
    if (entriesFailed) {
      return <p className="home-error" role="alert">Os lançamentos não carregaram. {retryButton(place)}</p>
    }
    if (entriesMissing) return <p className="home-note">Carregando os lançamentos…</p>
    if (months.some(outdated)) {
      return <p className="home-note">A lista pode estar desatualizada. {retryButton(place)}</p>
    }
    return null
  }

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
      {/* On first use above the title, which stays with its button. */}
      {empty && <RecoveryCodeNotice />}
      <header className="home-head">
        <h1 data-empty={empty || undefined} tabIndex={-1}>{headline}</h1>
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
          {leftOut && <p className="home-others">{leftOut}</p>}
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
          {forecast.data && !newForecast && !oldForecast && !empty && waiting.size === 0 && !!dashboard.data
            && !newBalance && !oldBalance && answered && <p className="home-lead">Nenhuma conta esperando.</p>}
          {(keptForecast || keptBalance) && !empty && (
            <p className="home-needs" role="status">
              Não deu para atualizar agora. Os números são da última leitura. {retryButton('page')}
            </p>
          )}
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
          ? accountsUnread || dashboard.isError || forecastFailed
          : !forecastFailed && ((dashboard.isError && !keptBalance) || oldBalance || definitionsFailed)) && (
          <p className="home-error" role="alert">
            Parte do extrato não carregou.{' '}
            {retryButton('page')}
          </p>
        )}
      </header>

      {/* Under the head, so the balance stays the first thing on the page. */}
      {!empty && <RecoveryCodeNotice />}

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
            <h2 id="home-today" tabIndex={-1}>
              Hoje, {weekday(today)} {dayMonth(today)}
            </h2>
            <div ref={setWriteLine}>
              <WriteLine baseCurrency={base} offline={offline} />
            </div>
            {todays.length > 0 && <h3 className="home-logged">Anotado hoje</h3>}
            <Entries entries={todays} />
            {entriesNote('today')}
          </section>
        </div>

        <div className="home-ahead-side">
          {forecastFailed && (
            <section aria-labelledby="home-ahead">
              <div className="home-ahead-head">
                <h2 id="home-ahead" tabIndex={-1}>O que vem pela frente</h2>
              </div>
              <p className="home-error" role="alert">
                Os saldos previstos não carregaram.{' '}
                {retryButton('ahead')}
              </p>
            </section>
          )}
          {ahead.length > 0 && !forecastFailed && (
            <section aria-labelledby="home-ahead">
              <div className="home-ahead-head">
                <h2 id="home-ahead" tabIndex={-1}>O que vem pela frente</h2>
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
                        const provisional = provisionalFor(event)
                        const isLowest = !!summary && event.currency === currency
                          && event.date === summary.lowestBalanceDate && event.balanceAfter === summary.lowestBalance
                        const fica = <span>fica </span>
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
                <Entries entries={before} dated />
                {entriesNote('older') ?? (before.length === 0 && <p tabIndex={-1}>Nada nos últimos {SPAN_DAYS} dias.</p>)}
                <Link to="/transactions">Ver todos em Transações</Link>
              </>
            )}
          </div>
        </div>
      </div>}
    </div>
  )
}
