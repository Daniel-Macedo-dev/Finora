import { useEffect, useId, useRef, useState, type RefObject } from 'react'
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
  const income = event.amount > 0
  const date = event.scheduledDate ?? ''
  const due = event.dueDate ?? event.date
  const outcome = state?.outcome

  const occurrence = useOccurrenceAction(event.commitmentId)
  const link = useOccurrenceLink(event.commitmentId)
  const reschedule = useRescheduleOccurrence(event.commitmentId)
  const pay = usePayInvoice(event.creditCardId ?? 0, event.invoiceId ?? 0)
  const reversePayment = useReversePayment(event.creditCardId ?? 0, event.invoiceId ?? 0)

  const asksLink = !invoice && !!event.likelyRecorded && !outcome
  const candidates = useLinkCandidates(event.commitmentId, asksLink ? [date] : [])
  const candidate = asksLink ? candidates[0]?.data?.find((entry) => entry.likely) : undefined
  const [notThatOne, setNotThatOne] = useState(false)

  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const sending = useRef(false)
  /** What was last sent, for asking the server what became of it. */
  const attempted = useRef<PaymentRequest | null>(null)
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

  async function send(work: () => Promise<Omit<RowState, 'event'>>) {
    if (sending.current) return
    sending.current = true
    setBusy(true)
    setError(null)
    onState({ ...state, event })
    try {
      const next = await work()
      uncertain.current = false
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
        const detail = await api.get<InvoiceDetail>(
          `/credit-cards/${event.creditCardId}/invoices/${event.invoiceId}`,
        )
        const sent = attempted.current
        const payment = detail.payments.find((line) =>
          known?.paymentId
            ? line.id === known.paymentId
            : sent && line.status === 'COMPLETED' && line.amount === sent.amount && line.paidOn === sent.paidOn,
        )
        if (known?.paymentId && payment?.status === 'REVERSED') next = {}
        else if (!known?.paymentId && payment) next = { outcome: 'paid', paymentId: payment.id }
      } else {
        const preview = await api.get<OccurrencePreview>(
          `/commitments/${event.commitmentId}/occurrences?from=${date}&to=${date}`,
        )
        const found = preview.occurrences.find((entry) => entry.scheduledDate === date)
        if (found) next = settledAs(found, known, due)
      }
      // Nothing changed on the server: the refusal stays said.
      if (cancelled || !next || (known?.outcome && next.outcome === known.outcome)) return
      uncertain.current = false
      focusNext.current = true
      setError(null)
      latest.current.onState({ event, ...next })
      invalidateFinancialData(queryClient)
    }
    void ask().catch(() => undefined)
    return () => {
      cancelled = true
    }
    // Asked again only when the connection or the request in flight changes.
  }, [connection.state, busy]) // eslint-disable-line react-hooks/exhaustive-deps

  const act = (action: 'materialize' | 'skip' | 'unskip' | 'reverse', next?: Outcome) =>
    send(async () => {
      const result = await occurrence.mutateAsync({ date, action })
      if (result.status === 'FAILED') throw new Error(result.failureMessage ?? 'Não foi possível lançar.')
      return { outcome: next }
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

  const amount = formatMoney(Math.abs(event.amount), event.currency)
  const status =
    event.dueStatus === 'LATE'
      ? `Atrasada, venceu em ${dayMonth(due)}`
      : event.dueStatus === 'DUE_TODAY'
        ? 'Vence hoje'
        : `Vence em ${dayMonth(due)}`
  const mark = event.dueStatus === 'LATE' ? 'late' : 'waiting'
  const plannedOnly = commitment?.targetKind === 'PROJECTION_ONLY'
  const where = invoice ? null : (event.accountName ?? commitment?.creditCardName ?? commitment?.accountName)
  const disabled = busy || offline
  const describedBy = `${id}-title ${id}-effect`
  // A moved bill is on its new day further down, with its amount there.
  const showAmount = outcome !== 'moved'

  return (
    <article className="home-row" data-mark={mark} data-outcome={outcome} data-row aria-labelledby={`${id}-title`}>
      <p className="home-date" aria-hidden="true">
        <b>{due.slice(8, 10)}</b> {monthShort(due)}
      </p>
      <span className="home-mark" data-mark={mark} aria-hidden="true" />
      <h3 id={`${id}-title`} className="home-title">{event.description}</h3>
      {showAmount && <p className="home-amount">{amount}</p>}
      <div className="home-words">
        <p className="home-status">{status}</p>
        {!outcome && !invoice && (
          <p className="home-question">
            {candidate && !notThatOne ? 'Já está lançado?' : income ? 'Você recebeu?' : 'Você pagou?'}
          </p>
        )}
        {candidate && !notThatOne && !outcome && (
          <p className="home-note">
            Há um lançamento igual em {dayMonth(candidate.date)}: {candidate.description}.
          </p>
        )}
      </div>

      <div className="home-answers">
        {outcome && outcome !== 'later' && (
          <>
            <p ref={said} className="home-outcome" role="status" tabIndex={-1}>
              {outcome === 'recorded' && `Lançado${where ? ` em ${where}` : ''}.`}
              {outcome === 'linked' && 'Ligada ao lançamento que você já tinha.'}
              {outcome === 'skipped' && `Fora da previsão: você não vai ${income ? 'receber' : 'pagar'} esta data.`}
              {outcome === 'moved' && `Adiada para ${dayMonth(state!.movedTo!)}.`}
              {outcome === 'paid' && 'Pagamento registrado.'}
              {outcome === 'reversed'
                && 'Lançamento estornado. Esta data não volta à previsão; se ainda for pagar, anote o gasto.'}
            </p>
            {outcome !== 'reversed' && (
              <button
                ref={primary}
                type="button"
                className="home-link"
                data-offline-allowed="true"
                disabled={disabled}
                aria-describedby={`${id}-title ${id}-effect`}
                onClick={() => void undo()}
              >
                Desfazer
              </button>
            )}
            <p id={`${id}-effect`} className="home-effect">
              {outcome === 'recorded' && 'Desfazer estorna o lançamento; esta data não volta a perguntar.'}
              {outcome === 'linked' && 'Desfazer solta a ligação. O seu lançamento não é apagado.'}
              {outcome === 'paid' && 'Desfazer estorna o registro do pagamento.'}
              {outcome === 'skipped' && 'Desfazer devolve a conta à previsão.'}
              {outcome === 'moved' && `Desfazer volta para ${dayMonth(state!.movedFrom!)}.`}
            </p>
          </>
        )}

        {invoice && (!outcome || (outcome === 'paid' && stillWaiting)) && (
          <PayInvoice
            // Closed again after each payment or undo.
            key={outcome ?? 'ask'}
            event={event}
            disabled={disabled}
            describedBy={describedBy}
            effectId={outcome ? `${id}-pay-effect` : `${id}-effect`}
            primary={outcome ? undefined : primary}
            onPay={(request) => {
              attempted.current = request
              void send(async () => {
                const payment = await pay.mutateAsync(request)
                return { outcome: 'paid', paymentId: payment.id }
              })
            }}
          />
        )}

        {!invoice && !outcome && candidate && !notThatOne && (
          <>
            <button
              ref={primary}
              type="button"
              className="btn btn-secondary home-primary"
              data-offline-allowed="true"
              disabled={disabled}
              aria-describedby={describedBy}
              onClick={() =>
                void send(async () => {
                  await link.mutateAsync({ date, entry: candidate })
                  return { outcome: 'linked' }
                })
              }
            >
              Sim, é o de {formatMoney(candidate.amount, candidate.currency)}
            </button>
            <button type="button" className="home-link" data-offline-allowed="true" onClick={() => setNotThatOne(true)}>
              Não, é outra
            </button>
            <p id={`${id}-effect`} className="home-effect">Sim liga a conta a esse lançamento, sem criar outro.</p>
          </>
        )}

        {!invoice && !outcome && (!candidate || notThatOne) && (
          <>
            {!plannedOnly && (
              <button
                ref={primary}
                type="button"
                className="btn btn-primary home-primary"
                data-offline-allowed="true"
                disabled={disabled}
                aria-describedby={describedBy}
                onClick={() => void act('materialize', 'recorded')}
              >
                Sim, lançar {amount}
              </button>
            )}
            <button
              type="button"
              className="home-link"
              data-offline-allowed="true"
              aria-describedby={describedBy}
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
              className="home-link"
              data-offline-allowed="true"
              disabled={disabled}
              aria-describedby={describedBy}
              onClick={() => void act('skip', 'skipped')}
            >
              Não vou {income ? 'receber' : 'pagar'}
            </button>
            <p id={`${id}-effect`} className="home-effect">
              {plannedOnly
                ? 'Esta conta é só de planejamento. '
                : `Sim registra ${income ? 'a receita' : 'a despesa'}${where ? ` em ${where}` : ''}. `}
              Ainda não: nada muda. Não vou {income ? 'receber' : 'pagar'}: sai da previsão.
            </p>
          </>
        )}

        {outcome === 'later' && (
          <Later
            income={income}
            disabled={disabled}
            describedBy={`${id}-title ${id}-later`}
            noteId={`${id}-later`}
            primary={primary}
            onBack={() => {
              focusNext.current = true
              onState({ event })
            }}
            onMove={(newDate) =>
              void send(async () => {
                await reschedule.mutateAsync({ date, newDate })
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

/** What the server's occurrence says an unanswered request ended up doing. */
function settledAs(
  found: Occurrence,
  known: RowState | undefined,
  due: string,
): Omit<RowState, 'event'> | null {
  if (found.status === 'MATERIALIZED') return { outcome: found.linked ? 'linked' : 'recorded' }
  if (found.status === 'SKIPPED') return { outcome: 'skipped' }
  if (found.status === 'REVERSED') return { outcome: 'reversed' }
  // Still pending: an undo that arrived, a date that moved, or nothing at all.
  if (known?.outcome && known.outcome !== 'later' && known.outcome !== 'moved') return {}
  const from = known?.movedFrom ?? due
  if (found.effectiveDate && found.effectiveDate !== from && known?.outcome === 'later') {
    return { outcome: 'moved', movedTo: found.effectiveDate, movedFrom: from }
  }
  if (known?.outcome === 'moved' && found.effectiveDate === from) return {}
  return null
}

function Later({ income, disabled, describedBy, noteId, primary, onBack, onMove }: {
  income: boolean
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
        Nada foi registrado. Ela continua na previsão como dinheiro que {income ? 'entra' : 'sai'} hoje.
      </p>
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
          className="btn btn-secondary"
          data-offline-allowed="true"
          disabled={disabled || !date}
          aria-describedby={describedBy}
        >
          Mudar a data
        </button>
      </form>
      <button ref={primary} type="button" className="home-link home-back" data-offline-allowed="true" onClick={onBack}>
        Voltar à pergunta
      </button>
    </>
  )
}

function PayInvoice({ event, disabled, describedBy, effectId, primary, onPay }: {
  event: ForecastEvent
  disabled: boolean
  describedBy: string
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
      <>
        <button
          ref={primary}
          type="button"
          className="btn btn-secondary home-primary"
          data-offline-allowed="true"
          aria-describedby={describedBy}
          aria-expanded="false"
          onClick={() => setOpen(true)}
        >
          Registrar pagamento de {formatMoney(owed, event.currency)}
        </button>
        <p id={effectId} className="home-effect">Abre os dados do pagamento; nada é registrado ainda.</p>
      </>
    )
  }
  return (
    <form
      className="home-pay"
      noValidate
      onSubmit={(submit) => {
        submit.preventDefault()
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
      <button type="submit" className="btn btn-primary home-pay-wide" data-offline-allowed="true" disabled={disabled}>
        Registrar pagamento
      </button>
      <p id={effectId} className="home-note home-pay-wide">O Finora só anota. O pagamento você faz no seu banco.</p>
      {refused && <p className="home-error home-pay-wide" role="alert">{refused}</p>}
      <button type="button" className="home-link" data-offline-allowed="true" onClick={() => setOpen(false)}>Fechar</button>
    </form>
  )
}
