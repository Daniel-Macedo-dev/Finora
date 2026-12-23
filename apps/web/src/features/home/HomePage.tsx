import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { api, queryString, type PageResponse } from '../../lib/api'
import { formatMoney, type CurrencyCode } from '../../lib/money'
import { currentMonth, todayIso } from '../../lib/month'
import { useConnection } from '../../offline/connection'
import { useOptionalVault } from '../../offline/VaultProvider'
import { useCommitments } from '../commitments/api'
import { useDashboard } from '../dashboard/api'
import { useForecast } from '../forecast/api'
import type { ForecastEvent } from '../forecast/types'
import type { Transaction } from '../transactions/types'
import DayRuler, { type DayMarks } from './DayRuler'
import WaitingRow, { type RowState } from './WaitingRow'
import WriteLine from './WriteLine'
import {
  addDays, balanceOn, balanceStretches, billKey, CURRENCY_OF, dayMonth, IN_CURRENCY, isProvisionalOn, monthShort, SPAN_DAYS,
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

function Entries({ entries, chosen }: { entries: Transaction[]; chosen: string }) {
  return (
    <ul className="home-entries">
      {entries.map((entry) => (
        <li key={entry.id} data-row data-chosen={entry.date === chosen || undefined}>
          <span className="home-entry-date">{dayMonth(entry.date)}</span>
          <span className="home-entry-name">
            <span className="home-mark" data-mark="entry" aria-hidden="true" />
            {entry.description}
          </span>
          <span className="home-entry-amount">
            {signed(entry.type === 'INCOME' ? entry.amount : -entry.amount, entry.currency)}
          </span>
          <span className="home-entry-meta">
            {entry.category.name}{entry.account ? `, ${entry.account.name}` : ''}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** Past entries of one stretch, folded until asked or until its day is chosen. */
function Stretch({ entries, chosen, first }: { entries: Transaction[]; chosen: string; first: boolean }) {
  const [opened, setOpened] = useState(false)
  if (entries.length === 0) return null
  const from = entries[entries.length - 1].date
  const to = entries[0].date
  const holds = chosen >= from && chosen <= to
  return (
    <div className="home-stretch" data-first={first || undefined} data-row>
      <button
        type="button"
        className="home-link"
        data-offline-allowed="true"
        aria-expanded={opened || holds}
        onClick={() => setOpened(!(opened || holds))}
      >
        {opened || holds ? 'Recolher' : 'Ver'} o que você lançou {from === to ? `em ${dayMonth(from)}` : `de ${dayMonth(from)} a ${dayMonth(to)}`}
      </button>
      {(opened || holds) && <Entries entries={entries} chosen={chosen} />}
    </div>
  )
}

export default function HomePage() {
  const today = todayIso()
  const vault = useOptionalVault()
  const connection = useConnection()
  const fromCopy = vault?.state === 'UNLOCKED_OFFLINE'
  const offline = fromCopy || connection.state === 'OFFLINE'

  const dashboard = useDashboard(currentMonth())
  // The offline copy holds the 90-day forecast, not this screen's 30.
  const forecast = useForecast(fromCopy ? 90 : SPAN_DAYS, null)
  const commitments = useCommitments()
  const thisMonth = useMonthEntries(today.slice(0, 7), fromCopy)
  const lastMonth = useMonthEntries(addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7), fromCopy)

  const [day, setDay] = useState(today)
  const [rows, setRows] = useState<Record<string, RowState>>({})
  const setRow = useCallback((state: RowState) => {
    setRows((current) => ({ ...current, [billKey(state.event)]: state }))
  }, [])

  const end = addDays(today, SPAN_DAYS)
  const events = useMemo(() => forecast.data?.events ?? [], [forecast.data])
  const waiting = useMemo(() => waitingBills(events), [events])

  // A bill being answered keeps its row after the API stops listing it.
  const bills = new Map<string, ForecastEvent>(waiting)
  for (const [key, state] of Object.entries(rows)) {
    if (!bills.has(key)) bills.set(key, state.event)
  }
  const ordered = [...bills].sort(([, a], [, b]) => (a.dueDate ?? a.date).localeCompare(b.dueDate ?? b.date))

  const ahead = events.filter((event) => event.date <= end && !waiting.has(billKey(event)))

  const entries = [...(thisMonth.data?.content ?? []), ...(lastMonth.data?.content ?? [])]
    .filter((entry) => entry.date >= addDays(today, -SPAN_DAYS) && entry.date <= today)
    .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
  const todays = entries.filter((entry) => entry.date === today)
  // Past entries are folded into the stretches between the waiting bills.
  const before = entries.filter((entry) => entry.date < today)
  const cuts = ordered.map(([, event]) => event.dueDate ?? event.date)
  const stretch = (index: number) =>
    before.filter(
      (entry) =>
        (index === 0 || entry.date > cuts[index - 1]) && (index === cuts.length || entry.date <= cuts[index]),
    )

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

  const oldForecast = outdated(forecast)
  const oldBalance = outdated(dashboard)
  const summary = oldForecast ? undefined : forecast.data?.byCurrency.find((entry) => entry.currency === currency)
  const future = day > today
  const past = day < today
  const chosenBalance = summary ? balanceOn(summary, events, day) : undefined
  const provisional = summary ? isProvisionalOn(summary, day) : false
  // The offline copy holds a longer forecast; the screen speaks of its own span.
  const until = forecast.data && forecast.data.to < end ? forecast.data.to : end
  // Waiting bills that move this balance; one with no account moves none.
  const inCurrency = [...waiting.values()].filter((event) => event.currency === currency)
  const open = inCurrency.filter((event) => !event.unassigned)
  const loose = inCurrency.length - open.length

  const empty =
    !!dashboard.data && !!forecast.data && balances.length === 0 && events.length === 0 && entries.length === 0
    && ordered.length === 0

  let headline: ReactNode
  if (past) {
    headline = <>Em {dayMonth(day)} não há saldo guardado, só o que você lançou.</>
  } else if (future) {
    headline = summary && chosenBalance !== undefined ? (
      <>
        Em {dayMonth(day)}, a previsão é de <strong>{formatMoney(chosenBalance, currency)}</strong> {IN_CURRENCY[currency]}
        {provisional ? ', ainda provisória' : ''}.
      </>
    ) : (
      <>Em {dayMonth(day)} não dá para dizer o saldo: a previsão não está em dia.</>
    )
  } else if (dashboard.isPending) {
    headline = <>Carregando o seu saldo…</>
  } else if (!dashboard.data || oldBalance) {
    headline = <>O seu saldo não carregou.</>
  } else if (empty) {
    headline = <>Seu extrato começa com uma conta.</>
  } else if (!main) {
    headline = <>Você ainda não tem uma conta com saldo.</>
  } else {
    headline = (
      <>
        Você tem <strong>{formatMoney(main.amount, currency)}</strong> nas contas
        {others.length > 0 ? ` ${IN_CURRENCY[currency]}` : ''}
        {summary
          ? summary.firstNegativeDate && summary.firstNegativeDate <= until
            ? `; falta dinheiro a partir de ${dayMonth(summary.firstNegativeDate)}.`
            : `; cobre o previsto até ${dayMonth(until)}.`
          : '.'}
      </>
    )
  }

  const lead: string[] = []
  if (forecast.isError && !forecast.data) {
    lead.push('A previsão não carregou, então não dá para dizer até quando o dinheiro dura.')
  } else if (oldForecast) {
    lead.push('A previsão não atualizou depois da última mudança, então os saldos previstos não aparecem.')
  } else if (summary && !past) {
    if (!future) {
      // The second balance, named: today's closing as the API has it.
      const left = chosenBalance!
      if (open.length > 0) {
        const paysAll = open.every((event) => event.amount < 0 && event.date <= today)
        lead.push(
          `${paysAll ? 'Pagando as contas em aberto' : 'Com o que está previsto para hoje'}, ${left < 0 ? 'o saldo vai a' : 'ficam'} ${formatMoney(left, currency)}${loose > 0 ? ', sem contar as que não têm conta' : ''}.`,
        )
      }
      if (isProvisionalOn(summary, today)) {
        lead.push(`${open.length > 0 ? 'Valor' : 'Hoje é'} provisório: uma conta talvez já esteja lançada.`)
      }
      if (!empty && summary.lowestBalanceDate <= until) {
        lead.push(
          open.length > 0 && summary.lowestBalance === left
            ? 'É o menor saldo previsto.'
            : `Menor saldo previsto: ${formatMoney(summary.lowestBalance, currency)} em ${dayMonth(summary.lowestBalanceDate)}.`,
        )
      }
    } else if (provisional) {
      lead.push('É provisório: uma conta talvez já esteja lançada.')
    }
  }
  const count = !forecast.data || empty
    ? ''
    : waiting.size === 0
      ? 'Nenhuma conta esperando a sua resposta.'
      : waiting.size === 1
        ? '1 conta espera a sua resposta.'
        : `${waiting.size} contas esperam a sua resposta.`

  // ---------- the ruler ----------

  const marks = new Map<string, DayMarks>()
  const mark = (iso: string, kind: keyof DayMarks) => {
    const found = marks.get(iso) ?? { late: false, waiting: false, ahead: false, entry: false }
    found[kind] = true
    marks.set(iso, found)
  }
  for (const event of waiting.values()) mark(event.dueDate ?? event.date, event.dueStatus === 'LATE' ? 'late' : 'waiting')
  for (const event of ahead) mark(event.date, 'ahead')
  for (const entry of entries) mark(entry.date, 'entry')

  // Short on purpose: the ruler at rest is one line, on a phone too.
  const dayName = day === today ? `Hoje ${dayMonth(day)}` : `${weekday(day).slice(0, 3)} ${dayMonth(day)}`
  const stretches = summary ? balanceStretches(summary, events, today, end) : []
  const shownBalance = past ? (
    'sem saldo guardado'
  ) : empty ? (
    'sem saldo ainda'
  ) : chosenBalance === undefined ? (
    'saldo indisponível'
  ) : (
    <>
      {day === today && open.length > 0 && chosenBalance >= 0 ? 'sobram ' : ''}
      {formatMoney(chosenBalance, currency)}
      <span className="visually-hidden"> no fim do dia</span>
      {provisional ? ' provisório' : ''}
    </>
  )
  const spoken = past
    ? 'sem saldo guardado'
    : empty
      ? 'sem saldo ainda'
      : chosenBalance === undefined
      ? 'saldo previsto indisponível'
      : `${formatMoney(chosenBalance, currency)} no fim do dia${provisional ? ', provisório' : ''}`

  // ---------- at rest, no row sits half under the ruler ----------

  const page = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = page.current
    if (!root) return
    function settle() {
      const ruler = root!.querySelector<HTMLElement>('.home-ruler:not([data-open])')
      // Only at rest: a scrolled page or an open ruler is left as it is.
      if (!ruler || window.scrollY > 0) return
      const rowsOnPage = [...root!.querySelectorAll<HTMLElement>('[data-row]')]
      rowsOnPage.forEach((row) => row.style.removeProperty('margin-top'))
      const fold = window.innerHeight - ruler.offsetHeight
      const cut = rowsOnPage.find((row) => {
        const box = row.getBoundingClientRect()
        return box.top < fold && box.bottom > fold + 1 && box.height < fold / 2
      })
      // Pushed whole under the ruler; the next scroll brings it in full.
      if (cut) cut.style.marginTop = `${Math.ceil(fold - cut.getBoundingClientRect().top) + 1}px`
    }
    settle()
    // Rows also change on their own (an answer, a form, a late read) and with the window.
    let frame = 0
    const later = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(settle)
    }
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(later) : null
    observer?.observe(root)
    window.addEventListener('resize', later)
    return () => {
      cancelAnimationFrame(frame)
      observer?.disconnect()
      window.removeEventListener('resize', later)
    }
  })

  // A chosen day moves the statement to it.
  const shown = useRef(day)
  useEffect(() => {
    if (shown.current === day) return
    shown.current = day
    // Back to today is back to the sentence.
    if (day === today) return window.scrollTo({ top: 0 })
    const target = page.current?.querySelector('[data-chosen-mark], li[data-chosen]')
    target?.scrollIntoView?.({ block: 'center' })
  }, [day, today])

  const lastUpTo = ahead.reduce((found, event, index) => (event.date <= day ? index : found), -1)
  const retry = () => {
    void dashboard.refetch()
    void forecast.refetch()
  }

  return (
    <div className="home" ref={page}>
      <header className="home-head">
        <h1 data-empty={empty || undefined}>{headline}</h1>
        <p className="home-lead" data-testid="lead">
          {lead.join(' ')}{' '}
          {/* On a phone the rows right below already say how many. */}
          <span className="home-count" data-some={waiting.size > 0 || undefined}>{count}</span>
        </p>
        {others.length > 0 && !oldBalance && (
          <p className="home-others">
            Fora {currency === 'BRL' ? 'dos reais' : 'da moeda principal'}:{' '}
            {others.map((entry) => formatMoney(entry.amount, entry.currency)).join('; ')}.{' '}
            {missing.length > 0 ? (
              <>
                Sem total geral, porque falta a cotação {missing.map((code) => CURRENCY_OF[code]).join(' e ')}.{' '}
                <Link to="/exchange-rates">Informar cotação</Link>
              </>
            ) : converted?.status === 'COMPLETE' && converted.amount != null ? (
              `Somando tudo, ${formatMoney(converted.amount, base)}.`
            ) : null}
          </p>
        )}
        {(forecast.isError || dashboard.isError || oldForecast || oldBalance) && (
          <p className="home-error" role="alert">
            Parte do extrato não carregou.{' '}
            <button type="button" className="home-link" data-offline-allowed="true" onClick={retry}>Tentar novamente</button>
          </p>
        )}
      </header>

      {empty && (
        <p className="home-first">
          <Link className="btn btn-primary" to="/accounts">Cadastrar a primeira conta</Link>
          <span>Depois dela, o saldo, as contas a pagar e o que vem pela frente aparecem aqui.</span>
        </p>
      )}

      <div className="home-thread">
        {ordered.length > 0 && (
          <section aria-label="Esperando a sua resposta">
            <h2 className="visually-hidden">Esperando a sua resposta</h2>
            {ordered.map(([key, event], index) => (
              <div key={key}>
                <Stretch entries={stretch(index)} chosen={day} first={index === 0} />
                <WaitingRow
                  event={event}
                  state={rows[key]}
                  stillWaiting={waiting.has(key)}
                  commitment={commitments.data?.find((entry) => entry.id === event.commitmentId)}
                  offline={offline}
                  onState={setRow}
                />
              </div>
            ))}
          </section>
        )}
        <Stretch entries={stretch(cuts.length)} chosen={day} first={cuts.length === 0} />

        <section className="home-today-section" aria-labelledby="home-today">
          {/* Neither is pushed under the fold: the writing line starts where its heading is. */}
          <h2 id="home-today">
            Hoje, {weekday(today)} {dayMonth(today)}
          </h2>
          <WriteLine baseCurrency={base} offline={offline} />
          <Entries entries={todays} chosen={day === today ? '' : day} />
        </section>

        {ahead.length > 0 && !oldForecast && (
          <section aria-labelledby="home-ahead">
            <h2 id="home-ahead" data-row>O que vem pela frente</h2>
            <ol className="home-ahead">
              {ahead.map((event, index) => (
                <li
                  key={`${billKey(event)}-${event.transactionId ?? ''}-${event.date}-${index}`}
                  data-row
                  data-after={(future && event.date > day) || undefined}
                  data-chosen-mark={(future && index === lastUpTo) || undefined}
                >
                  <p className="home-date" aria-hidden="true"><b>{event.date.slice(8, 10)}</b> {monthShort(event.date)}</p>
                  <span className="home-mark" data-mark="ahead" aria-hidden="true" />
                  <p className="home-title">
                    <span className="visually-hidden">{dayMonth(event.date)}: </span>
                    {event.source === 'CARD_INVOICE' && event.creditCardId != null ? (
                      <Link to={`/credit-cards/${event.creditCardId}/invoices/${event.invoiceId}`}>{event.description}</Link>
                    ) : event.description}
                  </p>
                  <p className="home-amount">{signed(event.amount, event.currency)}</p>
                  <p className="home-after">
                    {event.balanceAfter == null
                      ? 'sem conta definida'
                      : <>fica {formatMoney(event.balanceAfter, event.currency)}
                          {summary && event.currency === currency && isProvisionalOn(summary, event.date) ? ', provisório' : ''}
                          {summary && event.currency === currency && event.date === summary.lowestBalanceDate
                            && event.balanceAfter === summary.lowestBalance ? ', o menor saldo' : ''}
                        </>}
                  </p>
                </li>
              ))}
            </ol>
          </section>
        )}
        {!empty && (
          <p className="home-older">
            <Link to="/transactions">Lançamentos mais antigos em Transações</Link>
          </p>
        )}
      </div>

      <DayRuler
        today={today}
        day={day}
        onDay={setDay}
        marks={marks}
        spoken={spoken}
        stretches={stretches.map((stretch) => ({
          from: stretch.from,
          to: stretch.to,
          balance: formatMoney(stretch.balance, currency),
          provisional: !!summary && isProvisionalOn(summary, stretch.from),
        }))}
        line={
          <>
            <span className="home-day-name">{dayName}</span>
            <span className="home-day-balance">{shownBalance}</span>
          </>
        }
      />
    </div>
  )
}
