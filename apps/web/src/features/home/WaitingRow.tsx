import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { errorMessage } from '../../components/states'
import { api } from '../../lib/api'
import { invalidateFinancialData } from '../../lib/financialData'
import { formatMoney, parseMoneyInput } from '../../lib/money'
import { todayIso } from '../../lib/month'
import { useConnection } from '../../offline/connection'
import { useLinkCandidates, useOccurrenceAction, useOccurrenceLink, useRescheduleOccurrence } from '../commitments/api'
import type { Commitment, Occurrence, OccurrencePreview } from '../commitments/types'
import { usePayInvoice, useReversePayment } from '../credit-cards/api'
import type { InvoiceDetail, PaymentRequest } from '../credit-cards/types'
import type { ForecastEvent } from '../forecast/types'
import { useAccounts } from '../shared/api'
import { addDays, dayMonth, monthShort } from './model'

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
}

interface Props {
  event: ForecastEvent
  state: RowState | undefined
  /** False once the API no longer lists the bill among those that wait. */
  stillWaiting: boolean
  commitment: Commitment | undefined
  offline: boolean
  onState: (state: RowState) => void
}

export default function WaitingRow({ event, state, stillWaiting, commitment, offline, onState }: Props) {
  const id = useId()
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
  const candidates = useLinkCandidates(event.commitmentId, asksLink ? [date] : [])
  const candidate = asksLink ? candidates[0]?.data?.find((entry) => entry.likely) : undefined
  const [notThatOne, setNotThatOne] = useState(false)
  // Until the matching entries have answered, recording could count the bill twice.
  const unchecked = asksLink && candidates[0]?.data === undefined
  const checkFailed = unchecked && !!candidates[0]?.isError

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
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

  // After a person's action the row changes; focus goes to what took its place.
  useEffect(() => {
    if (!focusNext.current || busy) return
    focusNext.current = false
    ;(primary.current ?? said.current)?.focus()
  }, [busy, outcome])

  /** `fresh` drops what was said before: "Desfazer" only ever undoes the last press. */
  async function send(work: () => Promise<Omit<RowState, 'event'>>, fresh = false) {
    if (sending.current) return
    sending.current = true
    attempted.current = null
    setBusy(true)
    setError(null)
    onState(fresh ? { event } : { ...state, event })
    try {
      const next = await work()
      uncertain.current = false
      setRound((value) => value + 1)
      onState({ event, ...next })
      // The bell and the row are the same fact.
      void api
        .post('/notifications/sync')
        .catch(() => undefined)
        .then(() => queryClient.invalidateQueries({ queryKey: ['notifications'] }))
      invalidateFinancialData(queryClient)
      void queryClient.invalidateQueries({ queryKey: ['commitments'] })
      void queryClient.invalidateQueries({ queryKey: ['credit-cards'] })
    } catch (failure) {
      uncertain.current = true
      // Set by the payment itself, so only when one really went out.
      setChecking(attempted.current !== null)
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
        if (sent) {
          // Only a payment that was not there before can be the one just sent.
          const payment = detail.payments.find(
            (line) =>
              !sent.before.has(line.id) && line.status === 'COMPLETED'
              && line.amount === sent.request.amount && line.paidOn === sent.request.paidOn,
          )
          if (payment) next = { outcome: 'paid', paymentId: payment.id, on: payment.paidOn }
        } else if (detail.payments.find((line) => line.id === known?.paymentId)?.status === 'REVERSED') {
          next = {}
        }
      } else {
        const preview = await api.get<OccurrencePreview>(
          `/commitments/${event.commitmentId}/occurrences?from=${date}&to=${date}`,
        )
        const found = preview.occurrences.find((entry) => entry.scheduledDate === date)
        if (found) next = settledAs(found, known, due)
      }
      if (cancelled) return
      setChecking(false)
      // Nothing changed on the server: the refusal stays said.
      if (!next || (known?.outcome && next.outcome === known.outcome)) return
      uncertain.current = false
      focusNext.current = true
      setError(null)
      setRound((value) => value + 1)
      latest.current.onState({ event, ...next })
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
      if (result.status === 'FAILED') throw new Error(result.failureMessage ?? 'Não foi possível lançar.')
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
        await reversePayment.mutateAsync(state!.paymentId!)
        return {}
      })
    }
  }

  function payInvoice(request: PaymentRequest) {
    void send(async () => {
      const detail = await api.get<InvoiceDetail>(invoicePath)
      attempted.current = { request, before: new Set(detail.payments.map((line) => line.id)) }
      const payment = await pay.mutateAsync(request)
      return { outcome: 'paid', paymentId: payment.id, on: request.paidOn }
    }, true)
  }

  const amount = formatMoney(Math.abs(event.amount), event.currency)
  const late = event.dueStatus === 'LATE'
  // A part paid invoice still owes: it keeps its lateness.
  const settled = !!outcome && outcome !== 'later' && !(outcome === 'paid' && stillWaiting)
  const mark = settled ? 'done' : late ? 'late' : 'waiting'
  const shownDate = (settled && state?.on) || due
  const plannedOnly = commitment?.targetKind === 'PROJECTION_ONLY'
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
  const recordedOn = state?.on ? ` em ${dayMonth(state.on)}` : ''

  return (
    <article className="home-row" data-mark={mark} data-outcome={outcome} data-row aria-labelledby={`${id}-title`}>
      <p className="home-date" aria-hidden="true">
        <b>{shownDate.slice(8, 10)}</b> {monthShort(shownDate)}
      </p>
      <span className="home-mark" data-mark={mark} aria-hidden="true" />
      <h3 id={`${id}-title`} className="home-title">{event.description}</h3>
      {showAmount && <p className="home-amount">{amount}</p>}
      {!settled && (
        <p className="home-status">
          {late ? 'Atrasada' : event.dueStatus === 'DUE_TODAY' ? 'Vence hoje' : 'Vence'}
          {event.dueStatus !== 'DUE_TODAY' && (
            <span className="home-status-due">{late ? `, venceu em ${dayMonth(due)}` : ` em ${dayMonth(due)}`}</span>
          )}
        </p>
      )}
      {!outcome && !invoice && (
        <div className="home-words">
          <p className="home-question">
            {candidate && !notThatOne ? 'Já está lançado?' : income ? 'Você recebeu?' : 'Você pagou?'}
          </p>
          {candidate && !notThatOne && (
            <p className="home-note">
              Há um lançamento igual em {dayMonth(candidate.date)}: {candidate.description}.
            </p>
          )}
        </div>
      )}

      <div className="home-answers">
        {outcome && outcome !== 'later' && (
          <div className="home-done">
            <p ref={said} className="home-outcome" role="status" tabIndex={-1}>
              {outcome === 'recorded' && (bought
                ? `Lançada${recordedOn}: compra de ${bought.total} em ${bought.parts} no cartão ${bought.card}.`
                : `Lançada${recordedOn}${where ? `, em ${where}` : ''}.`)}
              {outcome === 'linked' && `Lançada${recordedOn}. Ligada ao lançamento que você já tinha.`}
              {outcome === 'skipped' && `Fora da previsão: você não vai ${income ? 'receber' : 'pagar'} esta data.`}
              {outcome === 'moved' && `Adiada para ${dayMonth(state!.movedTo!)}.`}
              {outcome === 'paid' && `Pagamento registrado${recordedOn}.`}
              {outcome === 'reversed'
                && `Lançamento estornado. Esta data não volta à previsão; se ainda for ${income ? 'receber, anote a entrada' : 'pagar, anote o gasto'}.`}
            </p>
            {outcome !== 'reversed' && (
              <button
                ref={primary}
                type="button"
                className="home-link"
                data-offline-allowed="true"
                disabled={disabled}
                aria-describedby={describedBy('effect')}
                onClick={() => void undo()}
              >
                Desfazer
              </button>
            )}
            <p id={`${id}-effect`} className="home-effect">
              {outcome === 'recorded' && 'Desfazer estorna; não volta a perguntar.'}
              {outcome === 'linked' && 'Desfazer só solta a ligação.'}
              {outcome === 'paid' && 'Desfazer estorna o pagamento.'}
              {outcome === 'skipped' && 'Desfazer devolve à previsão.'}
              {outcome === 'moved' && `Desfazer volta para ${dayMonth(state!.movedFrom!)}.`}
            </p>
          </div>
        )}

        {invoice && (!outcome || (outcome === 'paid' && stillWaiting)) && (
          <PayInvoice
            key={round}
            event={event}
            disabled={disabled || checking}
            offline={offline}
            describedBy={describedBy}
            effectId={`${id}-pay`}
            primary={outcome ? undefined : primary}
            onPay={payInvoice}
          />
        )}
        {checking && !busy && (
          <p className="home-note">
            Conferindo se o pagamento chegou.{' '}
            <button type="button" className="home-link" data-offline-allowed="true" disabled={offline} onClick={() => setRecheck((value) => value + 1)}>
              Conferir de novo
            </button>
          </p>
        )}

        {!invoice && !outcome && candidate && !notThatOne && (
          <>
            <Choice id={`${id}-yes`} says="liga, sem criar outro">
              <button
                ref={primary}
                type="button"
                className="btn btn-primary home-primary"
                data-offline-allowed="true"
                disabled={disabled}
                aria-describedby={describedBy('yes')}
                onClick={() =>
                  void send(async () => {
                    await link.mutateAsync({ date, entry: candidate })
                    return { outcome: 'linked', on: candidate.date }
                  })
                }
              >
                Sim, é o de {formatMoney(candidate.amount, candidate.currency)}
              </button>
            </Choice>
            <Choice id={`${id}-other`} says="mostra as respostas">
              <button type="button" className="home-link" data-offline-allowed="true" aria-describedby={describedBy('other')} onClick={() => setNotThatOne(true)}>
                Não, é outra
              </button>
            </Choice>
          </>
        )}

        {!invoice && !outcome && (!candidate || notThatOne) && (
          <>
            {!plannedOnly && (
              <Choice
                id={`${id}-yes`}
                says={unchecked
                  ? (checkFailed ? 'só depois de conferir' : 'conferindo o que já está lançado…')
                  : purchase
                    ? (bought ? `registra ${bought.parts} no cartão ${bought.card}` : 'carregando a compra…')
                    : `registra ${where ? `em ${where}` : income ? 'a receita' : 'a despesa'}`}
              >
                <button
                  ref={primary}
                  type="button"
                  className="btn btn-primary home-primary"
                  data-offline-allowed="true"
                  disabled={disabled || unchecked || (purchase && !bought)}
                  aria-describedby={describedBy('yes')}
                  onClick={() => void act('materialize', 'recorded')}
                >
                  {purchase ? `Sim, lançar a compra${bought ? ` de ${bought.total}` : ''}` : `Sim, lançar ${amount}`}
                </button>
              </Choice>
            )}
            <Choice id={`${id}-notyet`} says="nada muda">
              <button
                type="button"
                className="home-link"
                data-offline-allowed="true"
                aria-describedby={describedBy('notyet')}
                onClick={() => {
                  focusNext.current = true
                  onState({ event, outcome: 'later' })
                }}
              >
                Ainda não
              </button>
            </Choice>
            <Choice id={`${id}-never`} says="sai da previsão">
              <button
                ref={plannedOnly ? primary : undefined}
                type="button"
                className="home-link"
                data-offline-allowed="true"
                disabled={disabled}
                aria-describedby={describedBy('never')}
                onClick={() => void act('skip', 'skipped')}
              >
                Não vou {income ? 'receber' : 'pagar'}
              </button>
            </Choice>
            {plannedOnly && <p className="home-effect">Conta só de planejamento.</p>}
            {checkFailed && !offline && !plannedOnly && (
              <p className="home-error" role="alert">
                Não deu para conferir se já está lançado.{' '}
                <button type="button" className="home-link" data-offline-allowed="true" onClick={() => void candidates[0]?.refetch()}>
                  Conferir de novo
                </button>
              </p>
            )}
          </>
        )}

        {outcome === 'later' && (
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

        {busy && <p className="home-note" role="status">Salvando…</p>}
        {offline && <p className="home-note">Responder precisa de conexão.</p>}
        {error != null && (
          <p className="home-error" role="alert">
            {errorMessage(error)} <Link to={invoice ? '/credit-cards' : '/commitments'}>Conferir</Link>
          </p>
        )}
      </div>
    </article>
  )
}

/** One answer with the line that says what it does. */
function Choice({ id, says, children }: { id: string; says: string; children: ReactNode }) {
  return (
    <div className="home-choice">
      {children}
      <p id={id} className="home-effect">{says}</p>
    </div>
  )
}

/** What the server's occurrence says an unanswered request ended up doing. */
function settledAs(
  found: Occurrence,
  known: RowState | undefined,
  due: string,
): Omit<RowState, 'event'> | null {
  const on = found.effectiveDate
  if (found.status === 'MATERIALIZED') return { outcome: found.linked ? 'linked' : 'recorded', on }
  if (found.status === 'SKIPPED') return { outcome: 'skipped' }
  if (found.status === 'REVERSED') return { outcome: 'reversed' }
  // Still pending: an undo that arrived, a date that moved, or nothing at all.
  if (known?.outcome && known.outcome !== 'later' && known.outcome !== 'moved') return {}
  const from = known?.movedFrom ?? due
  if (on && on !== from && known?.outcome === 'later') {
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
        <span className="home-outcome-first">Nada foi registrado. </span>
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
      <button ref={primary} type="button" className="home-link" data-offline-allowed="true" onClick={onBack}>
        Voltar à pergunta
      </button>
    </>
  )
}

function PayInvoice({ event, disabled, offline, describedBy, effectId, primary, onPay }: {
  event: ForecastEvent
  disabled: boolean
  offline: boolean
  describedBy: (what: string) => string
  effectId: string
  primary: RefObject<HTMLButtonElement | null> | undefined
  onPay: (request: PaymentRequest) => void
}) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const accounts = useAccounts()
  const payers = (accounts.data ?? []).filter((account) => !account.archived && account.currency === event.currency)
  const [chosen, setChosen] = useState('')
  const [typed, setTyped] = useState<string | null>(null)
  const [paidOn, setPaidOn] = useState(todayIso())
  const [refused, setRefused] = useState('')
  const owed = Math.abs(event.amount)
  const accountId = chosen || String(payers.find((account) => account.id === event.accountId)?.id ?? payers[0]?.id ?? '')

  if (!open) {
    return (
      <Choice id={effectId} says="abre o formulário, sem registrar">
        <button
          ref={primary}
          type="button"
          className="btn btn-secondary home-primary"
          data-offline-allowed="true"
          disabled={offline}
          aria-describedby={describedBy('pay')}
          aria-expanded="false"
          onClick={() => setOpen(true)}
        >
          Registrar pagamento de {formatMoney(owed, event.currency)}
        </button>
      </Choice>
    )
  }
  return (
    <form
      className="home-pay"
      noValidate
      onSubmit={(submit) => {
        submit.preventDefault()
        if (disabled) return
        const amount = typed === null ? owed : parseMoneyInput(typed, event.currency)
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
        {payers.length === 0 && <option value="">Nenhuma conta nesta moeda</option>}
        {payers.map((account) => <option key={account.id} value={account.id}>{account.name}</option>)}
      </select>
      <label htmlFor={`${id}-amount`}>Valor pago</label>
      <label htmlFor={`${id}-date`}>Pago em</label>
      <input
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
        disabled={disabled}
        aria-describedby={describedBy('pay')}
      >
        Registrar pagamento
      </button>
      <p id={effectId} className="home-note home-pay-wide">O Finora só anota. O pagamento você faz no seu banco.</p>
      {refused && <p className="home-error home-pay-wide" role="alert">{refused}</p>}
      <button type="button" className="home-link" data-offline-allowed="true" onClick={() => setOpen(false)}>Fechar</button>
    </form>
  )
}
