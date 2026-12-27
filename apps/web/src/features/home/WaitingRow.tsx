import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { UnconfirmedNote } from '../../components/FormActions'
import { errorMessage } from '../../components/states'
import { api, ApiError } from '../../lib/api'
import { invalidateFinancialData } from '../../lib/financialData'
import { formatMoney, parseMoneyInput } from '../../lib/money'
import { todayIso } from '../../lib/month'
import { useConnection } from '../../offline/connection'
import { useOccurrenceAction, useOccurrenceLink, useRescheduleOccurrence } from '../commitments/api'
import type { Commitment, LinkCandidate, Occurrence, OccurrencePreview } from '../commitments/types'
import { usePayInvoice, useReversePayment } from '../credit-cards/api'
import type { InvoiceDetail, PaymentRequest } from '../credit-cards/types'
import type { ForecastEvent } from '../forecast/types'
import { useAccounts } from '../shared/api'
import type { Transaction } from '../transactions/types'
import Entries from './Entries'
import { addDays, dayMonth, monthShort, refused } from './model'
import { useFocusAfter } from './useFocusAfter'
import { useKeptOnScreen } from './useKeptOnScreen'

export type Outcome = 'recorded' | 'linked' | 'skipped' | 'moved' | 'paid' | 'reversed' | 'later'

/** What this screen knows about a bill it has been asked to answer. */
export interface RowState {
  event: ForecastEvent
  outcome?: Outcome
  /** The day of what was recorded, as the API or the sent payment has it. */
  on?: string
  movedTo?: string
  /** The day the bill was on before it was moved, to move it back. */
  movedFrom?: string
  paymentId?: number
  /** What the invoice still owes as last answered by the API, and when. */
  owed?: number
  owedAt?: number
}

interface Props {
  billId: string
  event: ForecastEvent
  state: RowState | undefined
  /** False once the API no longer lists the bill among those that wait. */
  stillWaiting: boolean
  /** False while the forecast is being read again, or after that read failed. */
  current: boolean
  /** When the forecast on screen arrived. */
  forecastAt: number
  commitment: Commitment | undefined
  offline: boolean
  /** Closed, the row is one line; what was typed inside stays. */
  open: boolean
  onToggle: () => void
  onState: (state: RowState) => void
  /** Every entry the statement has read, up to today. */
  entries: Transaction[]
}

/** The word a settled bill carries on its closed line. */
const SETTLED_WORD: Record<Exclude<Outcome, 'later'>, string> = {
  recorded: 'lançada',
  linked: 'lançada',
  skipped: 'fora da previsão',
  moved: 'adiada',
  paid: 'paga',
  reversed: 'estornada',
}

/**
 * The entries that may already record a bill, read again for every forecast: an
 * entry saved since, here or elsewhere, shows only in the figures changing. The
 * forecast's arrival is part of the key, so a read asked for before it never
 * answers for it. The list on screen stays while the new one is on its way.
 */
function useCandidates(commitmentId: number | null, date: string, forecastAt: number, enabled: boolean) {
  return useQuery({
    queryKey: ['commitments', commitmentId, 'link-candidates', date, forecastAt],
    queryFn: () => api.get<LinkCandidate[]>(`/commitments/${commitmentId}/occurrences/${date}/link-candidates`),
    enabled,
    staleTime: 0,
    refetchOnMount: 'always',
    placeholderData: keepPreviousData,
  })
}

export default function WaitingRow({ billId, event, state, stillWaiting, current, forecastAt, commitment, offline, open, onToggle, onState, entries }: Props) {
  const id = useId()
  const [showSeen, setShowSeen] = useState(false)
  const queryClient = useQueryClient()
  const connection = useConnection()
  const invoice = event.source === 'CARD_INVOICE'
  // A recurring card purchase: one line per installment, one whole purchase to record.
  const purchase = event.source === 'PROJECTED_RECURRING_CARD_PURCHASE'
  const income = event.amount > 0
  const date = event.scheduledDate ?? ''
  const due = event.dueDate ?? event.date
  const outcome = state?.outcome
  const invoicePath = `/credit-cards/${event.creditCardId}/invoices/${event.invoiceId}`

  const occurrence = useOccurrenceAction(event.commitmentId)
  const link = useOccurrenceLink(event.commitmentId)
  const reschedule = useRescheduleOccurrence(event.commitmentId)
  const pay = usePayInvoice(event.creditCardId ?? 0, event.invoiceId ?? 0)
  const reversePayment = useReversePayment(event.creditCardId ?? 0, event.invoiceId ?? 0)

  const asksLink = !invoice && !!event.likelyRecorded && !outcome
  const read = useCandidates(event.commitmentId, date, forecastAt, asksLink)
  // Each likely entry is asked about until the person has rejected all of them.
  const [rejected, setRejected] = useState<string[]>([])
  const match = asksLink
    ? read.data?.find((entry) => entry.likely && !rejected.includes(`${entry.source}-${entry.id}`))
    : undefined
  // Until the matching entries have answered, recording could count the bill twice.
  // A list read before a newer forecast, a link or its undo is not an answer: the
  // read in flight, or the failed one, holds the button too.
  const unchecked = asksLink && (read.data === undefined || read.isPlaceholderData || read.isFetching || read.isError)
  const checkFailed = unchecked && read.isError && !read.isFetching

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  /** The invoice is being read before its payment: nothing is sent yet. */
  const [reading, setReading] = useState(false)
  const unconfirmed = useKeptOnScreen(busy, error != null && !refused(error), busy && !reading)
  /** A payment was sent and the server has not yet said whether it has it. */
  const [checking, setChecking] = useState(false)
  const [recheck, setRecheck] = useState(0)
  /** Counts finished payments and undos: the payment form starts over on each. */
  const [round, setRound] = useState(0)
  const sending = useRef(false)
  /** The payment in the last send, with the payments the invoice had before it. */
  const attempted = useRef<{ request: PaymentRequest; before: Set<number> } | null>(null)
  const uncertain = useRef(false)
  const focusNext = useRef(false)
  const primary = useRef<HTMLButtonElement>(null)
  const said = useRef<HTMLParagraphElement>(null)
  const line = useRef<HTMLButtonElement>(null)
  /** The amount of the payment form, while it is open. */
  const amountField = useRef<HTMLInputElement>(null)
  const row = useRef<HTMLElement>(null)
  /** The two "Conferir de novo": of a payment sent, and of the matching entries. */
  const askAgain = useRef<HTMLButtonElement>(null)
  const readAgain = useRef<HTMLButtonElement>(null)
  const focusAfter = useFocusAfter()

  const plannedOnly = commitment?.targetKind === 'PROJECTION_ONLY'
  // A bill that posts to an account and has none in the forecast: the account is
  // archived, and posting would only fail.
  const archivedAccount = event.unassigned && commitment?.targetKind === 'ACCOUNT_TRANSACTION'
  const canPost = !plannedOnly && !archivedAccount
  // With no account in the forecast, only the definition says whether posting
  // can happen at all: until the list brings it, nothing is posted.
  const unknownTarget = event.unassigned && !commitment
  // The API no longer lists it and nothing here answered it: there is nothing
  // left to post, skip or move. Only a current forecast can say so.
  // Not while this row's own answer is on its way: that is what dropped it.
  const gone = !busy && !stillWaiting && current && (!outcome || outcome === 'later')
  // The posting button waits for the forecast, and for that definition.
  const held = (!current || unknownTarget) && !invoice && !outcome && !match && canPost
  const parked = useRef(false)

  // After a person's action the row changes; focus goes to what took its place.
  useEffect(() => {
    if (parked.current && !held && !busy) {
      parked.current = false
      // Given back only if the person has not moved on.
      if (document.activeElement === line.current) focusNext.current = true
    }
    // A payment that failed because nothing is owed any more takes the form with it.
    if (gone && error != null && document.activeElement === document.body) focusNext.current = true
    if (!focusNext.current || busy) return
    focusNext.current = false
    // A row closed meanwhile keeps the focus where the person put it. While the
    // answer is disabled by a read in flight, the row's line holds it.
    if (!open) return
    // Nor is it taken from someone who has moved on to another part of the page.
    if (document.activeElement !== document.body && !row.current?.contains(document.activeElement)) return
    parked.current = held
    // A failed payment leaves its form open: back to the amount that was sent.
    const retype = error != null && !outcome ? amountField.current : null
    ;(unchecked || held ? line.current : retype ?? primary.current ?? said.current)?.focus()
  }, [busy, outcome, rejected.length, held, gone, checking]) // eslint-disable-line react-hooks/exhaustive-deps

  /** The bell and the row are the same fact. */
  function refreshBell() {
    // The count on screen is from before this answer: none until the new one.
    queryClient.getQueryCache().find({ queryKey: ['notifications', 'unread-count'] })?.reset()
    void api
      .post('/notifications/sync')
      .catch(() => undefined)
      .then(() => queryClient.invalidateQueries({ queryKey: ['notifications'] }))
  }

  /** `fresh` drops what was said before: "Desfazer" only ever undoes the last press. */
  async function send(work: () => Promise<Omit<RowState, 'event'>>, fresh = false) {
    if (sending.current) return
    sending.current = true
    attempted.current = null
    setBusy(true)
    setError(null)
    onState(fresh ? { event, owed: state?.owed, owedAt: state?.owedAt } : { ...state, event })
    try {
      const next = await work()
      uncertain.current = false
      setRound((value) => value + 1)
      onState({ event, ...next })
      refreshBell()
      invalidateFinancialData(queryClient)
      // The shared list leaves the link candidates out; an answer here reads them too.
      void queryClient.invalidateQueries({ queryKey: ['commitments'] })
    } catch (failure) {
      // A refusal saved nothing: recovering from it could offer to undo a record
      // somebody else made. A refused retry of a lost undo keeps that recovery.
      const lost = !refused(failure)
      uncertain.current = lost || (uncertain.current && !!state?.outcome && state.outcome !== 'later')
      // Set by the payment itself, so only when one really went out.
      setChecking(lost && attempted.current !== null)
      setError(failure)
      invalidateFinancialData(queryClient)
    } finally {
      sending.current = false
      focusNext.current = true
      setBusy(false)
    }
  }

  // An answer that failed may still have been saved: once the server answers
  // again, the row shows what it has.
  const latest = useRef({ state, onState })
  latest.current = { state, onState }
  useEffect(() => {
    if (!uncertain.current || connection.state !== 'ONLINE' || busy) return
    let cancelled = false
    async function ask() {
      const known = latest.current.state
      let next: Omit<RowState, 'event'> | null = null
      if (invoice) {
        const detail = await api.get<InvoiceDetail>(invoicePath)
        const sent = attempted.current
        const balance = () => ({ owed: detail.invoice.outstandingAmount, owedAt: Date.now() })
        if (sent) {
          // Only a payment that was not there before can be the one just sent.
          const payment = detail.payments.find(
            (line) =>
              !sent.before.has(line.id) && line.status === 'COMPLETED'
              && line.amount === sent.request.amount && line.paidOn === sent.request.paidOn,
          )
          if (payment) next = { outcome: 'paid', paymentId: payment.id, on: payment.paidOn, ...balance() }
        } else if (detail.payments.find((line) => line.id === known?.paymentId)?.status === 'REVERSED') {
          next = balance()
        }
      } else {
        const preview = await api.get<OccurrencePreview>(
          `/commitments/${event.commitmentId}/occurrences?from=${date}&to=${date}`,
        )
        const found = preview.occurrences.find((entry) => entry.scheduledDate === date)
        if (found) next = settledAs(found, known, due, purchase)
      }
      if (cancelled) return
      // "Conferir de novo" leaves with the answer: its focus goes on to the row.
      if (askAgain.current && document.activeElement === askAgain.current) focusNext.current = true
      setChecking(false)
      // Nothing changed on the server: the refusal stays said.
      if (!next || (known?.outcome && next.outcome === known.outcome)) return
      uncertain.current = false
      focusNext.current = true
      setError(null)
      setRound((value) => value + 1)
      latest.current.onState({ event, ...next })
      refreshBell()
      invalidateFinancialData(queryClient)
    }
    void ask().catch(() => undefined)
    return () => {
      cancelled = true
    }
    // Asked again only when the connection or the request in flight changes.
  }, [connection.state, busy, recheck]) // eslint-disable-line react-hooks/exhaustive-deps

  const act = (action: 'materialize' | 'skip' | 'unskip' | 'reverse', next?: Outcome) =>
    send(async () => {
      const result = await occurrence.mutateAsync({ date, action })
      if (result.status === 'FAILED') {
        throw new ApiError(422, 'Não lançado', result.failureMessage ?? 'Não foi possível lançar.')
      }
      return { outcome: next, on: result.effectiveDate }
    })

  function undo() {
    if (outcome === 'recorded') return act('reverse', 'reversed')
    if (outcome === 'skipped') return act('unskip')
    if (outcome === 'linked') {
      return send(async () => {
        await link.mutateAsync({ date, entry: null })
        return {}
      })
    }
    if (outcome === 'moved') {
      return send(async () => {
        await reschedule.mutateAsync({ date, newDate: state!.movedFrom! })
        return {}
      })
    }
    if (outcome === 'paid') {
      return send(async () => {
        const reversed = await reversePayment.mutateAsync(state!.paymentId!)
        return { owed: reversed.invoiceOutstandingAmount, owedAt: Date.now() }
      })
    }
  }

  function payInvoice(request: PaymentRequest) {
    void send(async () => {
      setReading(true)
      const detail = await api.get<InvoiceDetail>(invoicePath).finally(() => setReading(false))
      attempted.current = { request, before: new Set(detail.payments.map((line) => line.id)) }
      const payment = await pay.mutateAsync(request)
      return {
        outcome: 'paid', paymentId: payment.id, on: request.paidOn,
        owed: payment.invoiceOutstandingAmount, owedAt: Date.now(),
      }
    }, true)
  }

  // A payment's answer says what is still owed until a newer forecast does.
  const answered = invoice && state?.owedAt !== undefined && forecastAt <= state.owedAt ? state.owed : undefined
  const owed = answered ?? Math.abs(event.amount)
  const amount = formatMoney(owed > 0 ? owed : Math.abs(event.amount), event.currency)
  const late = event.dueStatus === 'LATE'
  // A part paid invoice still owes: it keeps its lateness.
  const settled = !!outcome && outcome !== 'later' && !(outcome === 'paid' && stillWaiting && owed > 0)
  const shownDate = (settled && state?.on) || due
  const where = invoice || purchase ? null : (event.accountName ?? commitment?.accountName)
  // The whole purchase as the definition has it; the line only carries one installment.
  const bought = purchase && commitment
    ? {
        total: formatMoney(commitment.amount, commitment.currency),
        parts: commitment.installmentCount === 1 ? '1 parcela' : `${commitment.installmentCount} parcelas`,
        card: commitment.creditCardName,
      }
    : null
  const disabled = busy || offline
  const describedBy = (what: string) => `${id}-title ${id}-${what}`
  // A moved bill is on its new day further down, with its amount there.
  const showAmount = outcome !== 'moved'
  const recordedOn = state?.on ? ` com data de ${dayMonth(state.on)}` : ''
  // The closed line names the card; which month is said once it is open.
  const [name, month] = invoice ? event.description.split(' · ') : [event.description]
  const paid = income ? 'Recebi' : 'Paguei'
  // What was recorded around this bill's own due day, never past today.
  const from = addDays(due, -5)
  const to = [addDays(due, 10), todayIso()].sort()[0]
  const seen = settled ? [] : entries.filter((entry) => entry.date >= from && entry.date <= to)

  const ask = !!event.likelyRecorded && !settled && !gone

  // "já lançado?" opens the row where the question is.
  const toQuestion = useRef(false)
  const panel = useRef<HTMLDivElement>(null)
  const askQuestion = () => {
    toQuestion.current = true
    if (!open) onToggle()
    else focusQuestion()
  }
  function focusQuestion() {
    toQuestion.current = false
    const found = panel.current?.querySelector<HTMLElement>('[data-question]')
    ;(found ?? panel.current)?.focus()
  }
  useEffect(() => {
    if (open && toQuestion.current) focusQuestion()
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <article ref={row} className="home-row" data-outcome={outcome} data-ask={ask || undefined} data-late={(late && !settled && !gone) || undefined} aria-labelledby={`${id}-title`}>
      <h3>
        <button
          ref={line}
          type="button"
          className="home-line"
          data-bill={billId}
          data-offline-allowed="true"
          aria-expanded={open}
          aria-controls={`${id}-panel`}
          onClick={onToggle}
        >
          <span className="home-line-date">{shownDate.slice(8, 10)} {monthShort(shownDate)}</span>
          <span className="home-line-mark">
            {settled ? <span>{SETTLED_WORD[outcome as keyof typeof SETTLED_WORD]}</span> : gone ? <span>encerrada</span> : (
              <>
                {late && <span className="home-late">atrasada</span>}
                {event.dueStatus === 'DUE_TODAY' && <span>vence hoje</span>}
                {/* Seen under the name, as its own action; said here with the state. */}
                {event.likelyRecorded && <span className="visually-hidden">já lançado?</span>}
              </>
            )}
          </span>
          <span className="home-line-name" id={`${id}-title`}>{name}</span>
          <span className="home-line-amount">{showAmount ? amount : ''}</span>
          <span className="home-chev" aria-hidden="true" />
        </button>
      </h3>
      {ask && (
        <button
          type="button"
          className="home-ask"
          data-offline-allowed="true"
          aria-controls={`${id}-panel`}
          aria-describedby={`${id}-title`}
          onClick={askQuestion}
        >
          já lançado?
        </button>
      )}

      <div ref={panel} className="home-answers" id={`${id}-panel`} tabIndex={-1} hidden={!open}>
        {month && <p className="home-found">Fatura de {month}</p>}
        {outcome && outcome !== 'later' && (
          <>
            <p ref={said} className="home-outcome" role="status" tabIndex={-1}>
              {outcome === 'recorded' && (bought
                ? `Lançada${recordedOn}: compra de ${bought.total} em ${bought.parts} no cartão ${bought.card}.`
                : `Lançada${recordedOn}${where ? `, em ${where}` : ''}.`)}
              {outcome === 'linked' && `Lançada${recordedOn}. Ligada ao lançamento que você já tinha.`}
              {outcome === 'skipped' && 'Saiu da previsão. Nada foi registrado.'}
              {outcome === 'moved' && `Adiada para ${dayMonth(state!.movedTo!)}.`}
              {outcome === 'paid' && `Pagamento registrado em ${dayMonth(state!.on!)}.`}
              {outcome === 'reversed'
                && `Lançamento estornado. Esta data não volta à previsão; se ainda for ${income ? 'receber, anote a entrada' : 'pagar, anote o gasto'}.`}
            </p>
            {outcome !== 'reversed' && (
              <button
                ref={primary}
                type="button"
                className="btn btn-secondary"
                data-offline-allowed="true"
                disabled={disabled}
                aria-describedby={outcome === 'recorded' ? describedBy('effect') : `${id}-title`}
                onClick={() => void undo()}
              >
                Desfazer
              </button>
            )}
            {/* The one undo that does not give the question back says so. */}
            {outcome === 'recorded' && <p id={`${id}-effect`} className="home-effect">Desfazer estorna; não volta a perguntar.</p>}
          </>
        )}

        {gone && (
          <p ref={said} className="home-outcome" role="status" tabIndex={-1}>
            Esta conta não está mais esperando resposta.
          </p>
        )}

        {invoice && !gone && owed > 0 && (!outcome || (outcome === 'paid' && stillWaiting)) && (
          <PayInvoice
            key={round}
            event={event}
            owed={owed}
            stale={!current && answered === undefined}
            disabled={disabled || checking}
            offline={offline}
            describedBy={describedBy}
            titleId={`${id}-title`}
            noteId={`${id}-pay`}
            primary={outcome ? undefined : primary}
            amountField={amountField}
            onPay={payInvoice}
          />
        )}
        {checking && !busy && (
          <p className="home-note">
            Conferindo se o pagamento chegou.{' '}
            <button
              ref={askAgain}
              type="button"
              className="home-link"
              data-offline-allowed="true"
              onClick={() => {
                // Reconnecting, only the connection can say the server is back.
                connection.retry()
                setRecheck((value) => value + 1)
              }}
            >
              Conferir de novo
            </button>
          </p>
        )}

        {!invoice && !outcome && !gone && match && (
          <>
            <p className="home-found" id={`${id}-match`} data-question tabIndex={-1}>
              Lançamento igual em {dayMonth(match.date)}: <b>{match.description}</b>
            </p>
            <button
              ref={primary}
              type="button"
              className="btn btn-primary"
              data-offline-allowed="true"
              disabled={disabled}
              aria-describedby={describedBy('match')}
              onClick={() =>
                void send(async () => {
                  await link.mutateAsync({ date, entry: match })
                  return { outcome: 'linked', on: match.date }
                })
              }
            >
              É esse: ligar {formatMoney(match.amount, match.currency)}
            </button>
            <button type="button" className="btn btn-secondary" data-offline-allowed="true" aria-describedby={`${id}-title`} onClick={() => {
              focusNext.current = true
              setRejected([...rejected, `${match.source}-${match.id}`])
            }}>
              É outro
            </button>
          </>
        )}

        {!invoice && !outcome && !gone && !match && (
          <>
            {archivedAccount && (
              <p className="home-note">
                A conta {commitment?.accountName} está arquivada. Para lançar, escolha outra em{' '}
                <Link className="home-link" to="/commitments">Recorrentes</Link>.
              </p>
            )}
            {canPost && (
              <>
                <button
                  ref={primary}
                  type="button"
                  className="btn btn-primary"
                  data-offline-allowed="true"
                  disabled={disabled || !current || unchecked || unknownTarget || (purchase && !bought)}
                  aria-describedby={describedBy('yes')}
                  onClick={() => void act('materialize', 'recorded')}
                >
                  {purchase ? `Lançar a compra${bought ? ` de ${bought.total}` : ''}` : `${paid}: lançar ${amount}`}
                </button>
                <p id={`${id}-yes`} className="home-effect">
                  {!current && !offline ? 'só depois de atualizar a previsão' : unchecked
                    ? (checkFailed ? 'só depois de conferir' : 'conferindo o que já está lançado…')
                    : purchase
                      ? (bought ? `registra ${bought.parts} no cartão ${bought.card}` : 'carregando a compra…')
                      : unknownTarget
                        ? 'só depois de carregar os recorrentes'
                        : `registra ${where ? `em ${where}` : income ? 'a receita' : 'a despesa'}`}
                </p>
              </>
            )}
            <button
              // With no account to post to, the answer that records nothing takes the focus.
              ref={archivedAccount ? primary : undefined}
              type="button"
              className="btn btn-secondary home-half"
              data-offline-allowed="true"
              aria-describedby={`${id}-title`}
              onClick={() => {
                focusNext.current = true
                onState({ event, outcome: 'later' })
              }}
            >
              Ainda não
            </button>
            <button
              ref={plannedOnly ? primary : undefined}
              type="button"
              className="btn btn-secondary home-half"
              data-offline-allowed="true"
              disabled={disabled}
              aria-describedby={`${id}-title`}
              onClick={() => void act('skip', 'skipped')}
            >
              Não vou {income ? 'receber' : 'pagar'}
            </button>
            {plannedOnly && <p className="home-effect">Conta só de planejamento.</p>}
            {checkFailed && !offline && !plannedOnly && (
              <p className="home-error" role="alert">
                Não deu para conferir se já está lançado.{' '}
                <button
                  ref={readAgain}
                  type="button"
                  className="home-link"
                  data-offline-allowed="true"
                  // The question, the button again, or the posting button: what took this one's place.
                  onClick={() => focusAfter(read.refetch(), () =>
                    panel.current?.querySelector<HTMLElement>('[data-question]') ?? readAgain.current
                      ?? (primary.current?.disabled ? line.current : primary.current))}
                >
                  Conferir de novo
                </button>
              </p>
            )}
          </>
        )}

        {outcome === 'later' && !gone && (
          <Later
            income={income}
            unassigned={event.unassigned || plannedOnly}
            when={event.date > todayIso() ? `em ${dayMonth(event.date)}` : 'hoje'}
            // Moving a card purchase moves the purchase itself, not its payment.
            movable={!purchase}
            disabled={disabled}
            describedBy={describedBy('later')}
            noteId={`${id}-later`}
            primary={primary}
            onBack={() => {
              focusNext.current = true
              onState({ event })
            }}
            onMove={(newDate) =>
              void send(async () => {
                await reschedule.mutateAsync({ date, newDate })
                // An account bill's due day is its occurrence's own date.
                return { outcome: 'moved', movedTo: newDate, movedFrom: due }
              })
            }
          />
        )}

        {seen.length > 0 && (
          <div>
            <button
              type="button"
              className="home-link"
              data-offline-allowed="true"
              aria-expanded={showSeen}
              onClick={() => setShowSeen(!showSeen)}
            >
              Ver lançamentos de {dayMonth(from)} a {dayMonth(to)}
            </button>
            {showSeen && <Entries entries={seen} dated />}
          </div>
        )}

        {busy && <p className="home-note" role="status">Salvando…</p>}
        {unconfirmed && <UnconfirmedNote />}
        {error != null && (
          <p className="home-error" role="alert">
            {errorMessage(error)} <Link to={invoice ? '/credit-cards' : '/commitments'}>Conferir</Link>
          </p>
        )}
      </div>
    </article>
  )
}

/** What the server's occurrence says an unanswered request ended up doing. */
function settledAs(
  found: Occurrence,
  known: RowState | undefined,
  due: string,
  purchase: boolean,
): Omit<RowState, 'event'> | null {
  const on = found.effectiveDate
  if (found.status === 'MATERIALIZED') return { outcome: found.linked ? 'linked' : 'recorded', on }
  if (found.status === 'SKIPPED') return { outcome: 'skipped' }
  if (found.status === 'REVERSED') return { outcome: 'reversed' }
  // Still pending: an undo that arrived, a date that moved, or nothing at all.
  if (known?.outcome && known.outcome !== 'later' && known.outcome !== 'moved') return {}
  const from = known?.movedFrom ?? due
  // A card purchase is never moved from here, and its own day is not the invoice's.
  if (!purchase && on && on !== from && known?.outcome === 'later') {
    return { outcome: 'moved', movedTo: on, movedFrom: from }
  }
  if (known?.outcome === 'moved' && on === from) return {}
  return null
}

function Later({ income, unassigned, when, movable, disabled, describedBy, noteId, primary, onBack, onMove }: {
  income: boolean
  unassigned: boolean
  when: string
  movable: boolean
  disabled: boolean
  describedBy: string
  noteId: string
  primary: RefObject<HTMLButtonElement | null>
  onBack: () => void
  onMove: (date: string) => void
}) {
  const fieldId = useId()
  const [date, setDate] = useState('')
  return (
    <>
      <p id={noteId} className="home-outcome">
        Nada foi registrado.{' '}
        {unassigned
          ? 'Sem conta definida, ela não muda nenhum saldo.'
          : `Ela continua na previsão como dinheiro que ${income ? 'entra' : 'sai'} ${when}.`}
      </p>
      {movable && (
        <form
          className="home-move"
          onSubmit={(submit) => {
            submit.preventDefault()
            if (date) onMove(date)
          }}
        >
          <label htmlFor={fieldId}>{income ? 'Vou receber em' : 'Vou pagar em'}</label>
          <input
            id={fieldId}
            className="input"
            type="date"
            min={addDays(todayIso(), 1)}
            value={date}
            onChange={(change) => setDate(change.target.value)}
          />
          <button
            type="submit"
            className="btn btn-primary"
            data-offline-allowed="true"
            disabled={disabled || !date}
            aria-describedby={describedBy}
          >
            Mudar a data
          </button>
        </form>
      )}
      <button ref={primary} type="button" className="btn btn-secondary" data-offline-allowed="true" onClick={onBack}>
        Voltar à pergunta
      </button>
    </>
  )
}

function PayInvoice({ event, owed, stale, disabled, offline, describedBy, titleId, noteId, primary, amountField, onPay }: {
  event: ForecastEvent
  owed: number
  /** Nothing current says what is owed: the figure stands, sending waits. */
  stale: boolean
  disabled: boolean
  offline: boolean
  describedBy: (what: string) => string
  titleId: string
  noteId: string
  primary: RefObject<HTMLButtonElement | null> | undefined
  amountField: RefObject<HTMLInputElement | null>
  onPay: (request: PaymentRequest) => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const accounts = useAccounts()
  const payers = (accounts.data ?? []).filter((account) => !account.archived && account.currency === event.currency)
  // Only a list that was read says there is none.
  const noPayer = accounts.isError ? 'As contas não carregaram'
    : accounts.data ? 'Nenhuma conta nesta moeda' : 'Carregando as contas…'
  const [chosen, setChosen] = useState('')
  const [typed, setTyped] = useState<string | null>(null)
  const [paidOn, setPaidOn] = useState(todayIso())
  const [refused, setRefused] = useState('')
  const accountId = chosen || String(payers.find((account) => account.id === event.accountId)?.id ?? payers[0]?.id ?? '')
  // What the submit button will record, as typed.
  const sending = typed === null ? owed : parseMoneyInput(typed, event.currency)
  // Opening and closing swap the control under the focus: hand it over.
  const toggled = useRef(false)
  useEffect(() => {
    if (!toggled.current) return
    toggled.current = false
    document.getElementById(open ? `${id}-account` : `${id}-opener`)?.focus()
  }, [open, id])
  const toggle = (next: boolean) => {
    toggled.current = true
    setOpen(next)
  }

  if (!open) {
    return (
      <button
        ref={primary}
        id={`${id}-opener`}
        type="button"
        className="btn btn-secondary"
        data-offline-allowed="true"
        disabled={offline}
        aria-describedby={titleId}
        aria-expanded="false"
        onClick={() => toggle(true)}
      >
        Registrar pagamento de {formatMoney(owed, event.currency)}
      </button>
    )
  }
  return (
    <form
      className="home-pay"
      noValidate
      onSubmit={(submit) => {
        submit.preventDefault()
        if (disabled || stale) return
        const amount = sending
        if (!accountId) return setRefused('Escolha a conta de onde saiu.')
        if (amount === null || amount <= 0 || amount > owed) {
          return setRefused('Informe um valor maior que zero e até o que falta pagar.')
        }
        if (!paidOn) return setRefused('Informe a data do pagamento.')
        setRefused('')
        onPay({ accountId: Number(accountId), amount, paidOn, notes: null })
      }}
    >
      <label className="home-pay-wide" htmlFor={`${id}-account`}>Saiu da conta</label>
      <select id={`${id}-account`} className="select home-pay-wide" value={accountId} onChange={(e) => setChosen(e.target.value)}>
        {payers.length === 0 && <option value="">{noPayer}</option>}
        {payers.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
      </select>
      <label htmlFor={`${id}-amount`}>Valor pago</label>
      <label htmlFor={`${id}-date`}>Pago em</label>
      <input
        ref={amountField}
        id={`${id}-amount`}
        className="input"
        inputMode="decimal"
        value={typed ?? owed.toLocaleString('pt-BR', { minimumFractionDigits: 2, useGrouping: false })}
        onChange={(e) => setTyped(e.target.value)}
      />
      <input id={`${id}-date`} className="input" type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} />
      <button
        type="submit"
        className="btn btn-primary home-pay-wide"
        data-offline-allowed="true"
        disabled={disabled || stale}
        aria-describedby={`${describedBy('pay')}`}
      >
        {sending !== null && sending > 0 ? `Registrar ${formatMoney(sending, event.currency)}` : 'Registrar pagamento'}
      </button>
      <p id={noteId} className="home-note home-pay-wide">
        {stale && !offline && 'Registrar só depois de atualizar a previsão. '}
        O Finora só anota. O pagamento você faz no seu banco.
      </p>
      {refused && <p className="home-error home-pay-wide" role="alert">{refused}</p>}
      <button type="button" className="home-link" data-offline-allowed="true" onClick={() => toggle(false)}>Fechar</button>
    </form>
  )
}
