import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import Dialog, { DialogCancelButton } from '../../components/Dialog'
import ConfirmDialog from '../../components/ConfirmDialog'
import FormActions, { UnconfirmedNote } from '../../components/FormActions'
import { useSaveHold, useUnanswered } from '../../components/dialogBusy'
import FormField from '../../components/FormField'
import Money from '../../components/Money'
import { ErrorState, errorMessage } from '../../components/states'
import { formatDate } from '../../lib/format'
import { formatMoney } from '../../lib/money'
import { todayIso } from '../../lib/month'
import { useConnection } from '../../offline/connection'
import type { LateBill } from './billState'
import {
  useLinkCandidates,
  useOccurrenceAction,
  useOccurrenceLink,
  useOccurrencePreview,
  useRescheduleOccurrence,
} from './api'
import Unavailable from './Unavailable'
import {
  OCCURRENCE_STATUS_LABELS,
  type Commitment,
  type LinkCandidate,
  type Occurrence,
  type OccurrenceStatus,
} from './types'

const STATUS_BADGE: Record<OccurrenceStatus, string> = {
  SCHEDULED: 'badge-info',
  MATERIALIZED: 'badge-positive',
  SKIPPED: 'badge-neutral',
  FAILED: 'badge-negative',
  REVERSED: 'badge-neutral',
}

interface OccurrencesProps {
  commitment: Commitment
  /** Null when the bill is not late, or the forecast could not say. */
  late?: LateBill | null
}

function isoDaysFromToday(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return todayIso(date)
}

interface LinkEntryDialogProps {
  description: string
  dueDate: string
  /** Undefined while loading. */
  candidates: LinkCandidate[] | undefined
  loadError: unknown
  linkError: string | null
  /** This date's link is on its way. */
  busy: boolean
  /** A link is on its way, this date's or another's: the next one waits for it. */
  waiting: boolean
  /** This date's link is unanswered; `busy` also covers what is read after it. */
  sending: boolean
  online: boolean
  onConfirm: (entry: LinkCandidate) => void
  onClose: () => void
}

const entryKey = (entry: LinkCandidate) => `${entry.source}-${entry.id}`

/** "Já está lançado": the person points to the entry; nothing is tied before that. */
function LinkEntryDialog({
  description,
  dueDate,
  candidates,
  loadError,
  linkError,
  busy,
  waiting,
  sending,
  online,
  onConfirm,
  onClose,
}: LinkEntryDialogProps) {
  const [chosen, setChosen] = useState<string | null>(null)
  const [preselected, setPreselected] = useState<string | null>(null)
  const { held, unconfirmed } = useSaveHold(sending)
  // A failed reload keeps the old data around: what is not on screen cannot be sent.
  const listed = loadError ? undefined : candidates
  const likely = listed?.filter((entry) => entry.likely) ?? []
  // Only a single likely entry comes preselected; otherwise the person chooses.
  const only = likely.length === 1 ? entryKey(likely[0]) : null
  if (preselected === null && only !== null) {
    setPreselected(only)
  }
  // A preselected entry that left the list is never swapped for another one.
  const selected = chosen ?? (preselected === null || preselected === only ? only : null)
  const entry = listed?.find((candidate) => entryKey(candidate) === selected)

  return (
    <Dialog
      open
      busy={sending}
      // Answered, the choice is no longer unsaved while the list is read again.
      askBeforeClose={!busy}
      title={`Já está lançado · ${description}`}
      onClose={onClose}
    >
      <form
        className="commitment-sheet link-entry"
        onSubmit={(event) => {
          event.preventDefault()
          if (entry) {
            onConfirm(entry)
          }
        }}
      >
        <p className="commitment-form-note">
          Vincule a conta de {formatDate(dueDate)} a um lançamento que você já fez. Nada é criado
          nem alterado, e a conta passa a contar uma vez só.
        </p>
        {loadError ? (
          <div role="alert" className="field-error">
            {errorMessage(loadError)}
          </div>
        ) : candidates === undefined ? (
          <p className="panel-empty">Procurando lançamentos…</p>
        ) : candidates.length === 0 ? (
          <p className="panel-empty">
            Nenhum lançamento livre, na mesma moeda, a até 31 dias desta data.
          </p>
        ) : (
          <fieldset className="link-entry-list">
            <legend className="visually-hidden">Escolha o lançamento</legend>
            {candidates.map((candidate) => (
              <label key={entryKey(candidate)} className="link-entry-option">
                <input
                  type="radio"
                  name="entry"
                  checked={selected === entryKey(candidate)}
                  onChange={() => setChosen(entryKey(candidate))}
                />
                <span className="link-entry-text">
                  <span className="link-entry-name">{candidate.description}</span>
                  <span className="link-entry-date">
                    {formatDate(candidate.date)}
                    {candidate.likely && ' · provável'}
                  </span>
                </span>
                <Money value={candidate.amount} currency={candidate.currency} />
              </label>
            ))}
          </fieldset>
        )}
        {!online && !busy && (
          <p role="status" className="field-error">
            O Finora não está respondendo. Vincular um lançamento só funciona quando ele responde.
          </p>
        )}
        {linkError ? (
          <div role="alert" className="field-error">
            {linkError}
          </div>
        ) : null}
        <div className="form-footer">
          {unconfirmed && <UnconfirmedNote />}
          <DialogCancelButton onCancel={onClose} disabled={held} />
          <button type="submit" className="btn btn-primary" disabled={waiting || !online || !entry}>
            {busy ? 'Vinculando…' : 'Vincular'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** An error that shows up below the fold of the panel scrolls itself into view. */
const reveal = (element: HTMLElement | null) => element?.scrollIntoView?.({ block: 'nearest' })

/**
 * Occurrence timeline of one recurring definition, shown in the page's panel:
 * recent history plus the next three months, with the lifecycle actions.
 * Amounts and dates come from the backend — nothing here computes recurrence
 * math, and which occurrence is late is what the forecast said.
 */
export default function Occurrences({ commitment, late = null }: OccurrencesProps) {
  const from = useMemo(() => isoDaysFromToday(-92), [])
  const to = useMemo(() => isoDaysFromToday(92), [])
  const preview = useOccurrencePreview(commitment.id, from, to)
  const action = useOccurrenceAction(commitment.id)
  const reschedule = useRescheduleOccurrence(commitment.id)

  const [confirming, setConfirming] = useState<{
    occurrence: Occurrence
    kind: 'materialize' | 'reverse' | 'skip'
  } | null>(null)
  const [rescheduling, setRescheduling] = useState<Occurrence | null>(null)
  const [newDate, setNewDate] = useState('')

  // Whether the API answers, which the computer's network does not tell.
  const online = useConnection().state === 'ONLINE'
  const link = useOccurrenceLink(commitment.id)
  const linkSending = useUnanswered(link)
  const [linking, setLinking] = useState<Occurrence | null>(null)
  // The one mutation serves every date: a chooser takes as its own only what was
  // sent for it, and names the date of a refusal that is not.
  const ownLink = link.variables?.date === linking?.scheduledDate
  const [sentDueDate, setSentDueDate] = useState('')
  // The row awaiting focus after a link or unlink answer.
  const [focusRow, setFocusRow] = useState<string | null>(null)
  // Ahead of this an entry cannot be within reach, so the row offers nothing.
  const linkHorizon = isoDaysFromToday(31)
  const [lookup] = useLinkCandidates(commitment.id, linking ? [linking.scheduledDate] : [])

  const root = useRef<HTMLDivElement>(null)
  const find = (selector: string) => root.current?.querySelector<HTMLElement>(selector)
  // The row an action was sent for: the answer may take its button away.
  const acted = useRef<{ date: string; since: number } | null>(null)

  // The one place that picks the focus: any answer may add or remove row controls.
  useEffect(() => {
    if (focusRow === null || linking !== null) {
      return
    }
    for (const selector of [
      `[data-focus="link-${focusRow}"]`,
      `[data-focus="unlink-${focusRow}"]:enabled`,
      `[data-focus="row-${focusRow}"]`,
    ]) {
      const target = find(selector)
      if (target) {
        target.focus()
        setFocusRow(null)
        return
      }
    }
  }, [focusRow, linking, preview.data])

  // After the other actions focus moves only if it was lost, and only to the row.
  useEffect(() => {
    const waiting = acted.current
    if (!waiting || confirming || rescheduling || preview.dataUpdatedAt === waiting.since) {
      return
    }
    acted.current = null
    if (document.activeElement === document.body) {
      find(`[data-focus="row-${waiting.date}"]`)?.focus()
    }
  })

  function watch(occurrence: Occurrence) {
    acted.current = { date: occurrence.scheduledDate, since: preview.dataUpdatedAt }
  }

  function run(occurrence: Occurrence, kind: 'materialize' | 'retry' | 'skip' | 'unskip' | 'reverse') {
    watch(occurrence)
    action.mutate(
      { date: occurrence.scheduledDate, action: kind },
      // Close the confirmation either way: on failure the occurrence becomes
      // FAILED in the refreshed table and the error is announced below it.
      { onSettled: () => setConfirming(null) },
    )
  }

  // What running a date posts: the bill's amount today, whatever the date.
  function materializeQuestion({ effectiveDate }: Occurrence) {
    const question = `Executar "${commitment.description}" de ${formatDate(effectiveDate)}?`
    // Planning only posts nothing (the API refuses it): there is no amount or place to name.
    if (commitment.targetKind === 'PROJECTION_ONLY') {
      return `${question} Um registro financeiro real será criado.`
    }
    const place =
      commitment.targetKind === 'CREDIT_CARD_PURCHASE'
        ? `no cartão ${commitment.creditCardName}`
        : `em ${commitment.accountName}`
    const posted = `${question} Serão lançados ${formatMoney(commitment.amount, commitment.currency)} ${place}.`
    return effectiveDate < todayIso()
      ? `${posted} É o valor atual do recorrente. Se o daquela data era outro, registre o lançamento e ligue-o a esta ocorrência.`
      : posted
  }

  const confirmCopy = confirming
    ? {
        materialize: {
          title: 'Executar ocorrência',
          message: materializeQuestion(confirming.occurrence),
          label: 'Executar',
          danger: false,
        },
        reverse: {
          title: 'Estornar ocorrência',
          message:
            confirming.occurrence.transactionId !== null
              ? 'O lançamento gerado será desfeito e o saldo da conta restaurado.'
              : 'A compra gerada será cancelada e o limite do cartão liberado.',
          label: 'Estornar',
          danger: true,
        },
        skip: {
          title: 'Pular ocorrência',
          message: `Pular "${commitment.description}" de ${formatDate(
            confirming.occurrence.effectiveDate,
          )}? Ela não será executada nem projetada.`,
          label: 'Pular',
          danger: false,
        },
      }[confirming.kind]
    : null

  return (
    <div className="occurrences" ref={root}>
      <h3 className="occurrences-title">Ocorrências</h3>
        {!preview.data && !online ? (
          <Unavailable
            message="As datas deste recorrente não estão disponíveis: o Finora não está respondendo."
            onRetry={() => void preview.refetch()}
          />
        ) : preview.isPending ? (
          <p className="panel-empty">Carregando ocorrências…</p>
        ) : preview.isError ? (
          <ErrorState error={preview.error} onRetry={() => preview.refetch()} />
        ) : preview.data && preview.data.occurrences.length === 0 ? (
          <p className="panel-empty">Nenhuma ocorrência nesta janela de seis meses.</p>
        ) : preview.data ? (
          <>
            <p className="occurrences-window">
              Janela: {formatDate(preview.data.from)} a {formatDate(preview.data.to)}. Pagamentos
              executados criam registros reais; estornos os desfazem exatamente uma vez.
            </p>
            {action.isError && (
              <div role="alert" className="field-error" ref={reveal}>
                {errorMessage(action.error)}
              </div>
            )}
            {!online && (
              <p role="status" className="field-error">
                O Finora não está respondendo. Vincular ou desfazer o vínculo só funciona quando ele responde.
              </p>
            )}
            {link.isError && linking === null && (
              <div role="alert" className="field-error" ref={reveal}>
                {errorMessage(link.error)}
              </div>
            )}
              {/* Explicit roles: the rows are laid out as a grid. */}
              <table className="occurrence-table" role="table">
                <thead className="visually-hidden" role="rowgroup">
                  <tr role="row">
                    <th scope="col" role="columnheader">Data</th>
                    <th scope="col" role="columnheader">Status</th>
                    <th scope="col" role="columnheader">Registro</th>
                    <th scope="col" role="columnheader">Ações</th>
                  </tr>
                </thead>
                <tbody role="rowgroup">
                  {preview.data.occurrences.map((occurrence) => {
                    const offersLink = occurrence.effectiveDate <= linkHorizon
                    const asks = occurrence.confirmationDue
                    const pending =
                      occurrence.status === 'SCHEDULED' || occurrence.status === 'FAILED'
                    // Nothing is owed: no status to act on, no retry, no action.
                    const ended = pending && occurrence.afterEnd
                    const failed = occurrence.status === 'FAILED' && !asks && !ended
                    const moved = occurrence.effectiveDate !== occurrence.scheduledDate
                    // The original date decides the end, so a moved row has to say
                    // which of its two dates the sentence is about.
                    const endedText = moved
                      ? 'Data original depois do fim do recorrente'
                      : 'Depois do fim do recorrente'
                    // The same mark as the bill's row, on the date the forecast names.
                    const overdue =
                      pending &&
                      !ended &&
                      !asks &&
                      !failed &&
                      (late?.scheduledDates.has(occurrence.scheduledDate) ?? false)
                    return (
                    <tr
                      key={occurrence.scheduledDate}
                      className={`occurrence-row${pending && !ended ? ' occurrence-row-pending' : ''}`}
                      role="row"
                      tabIndex={-1}
                      data-focus={`row-${occurrence.scheduledDate}`}
                    >
                      <td className="occurrence-date" role="cell">
                        {formatDate(occurrence.effectiveDate)}
                        {moved && (
                          <span className="occurrence-moved">
                            {' '}
                            (movida de {formatDate(occurrence.scheduledDate)})
                          </span>
                        )}
                      </td>
                      <td className="occurrence-status" role="cell">
                        <span
                          className={`badge ${
                            ended
                              ? 'badge-neutral occurrence-ended'
                              : asks
                                ? 'badge-info'
                                : overdue
                                  ? 'badge-negative'
                                  : STATUS_BADGE[occurrence.status]
                          }`}
                        >
                          {ended
                            ? // A list older than this answer may not know the end date yet.
                              commitment.endDate
                              ? `${endedText} (${formatDate(commitment.endDate)})`
                              : endedText
                            : occurrence.linked
                              ? 'Já lançada'
                              : asks
                                ? 'Já está lançado?'
                                : overdue
                                  ? 'Atrasada'
                                  : OCCURRENCE_STATUS_LABELS[occurrence.status]}
                        </span>
                        {failed && occurrence.failureMessage && (
                          <span className="occurrence-failure"> {occurrence.failureMessage}</span>
                        )}
                        {failed && (
                          <span className="occurrence-failure-hint">
                            Corrija a causa e repita a execução.
                          </span>
                        )}
                      </td>
                      <td className="occurrence-record" role="cell">
                        {occurrence.linked ? (
                          <Link
                            to={
                              occurrence.purchaseCardId !== null
                                ? `/credit-cards/${occurrence.purchaseCardId}`
                                : '/transactions'
                            }
                            className="cc-invoice-link"
                          >
                            Lançamento vinculado
                          </Link>
                        ) : occurrence.transactionId !== null ? (
                          <Link to="/transactions" className="cc-invoice-link">
                            Transação gerada
                          </Link>
                        ) : occurrence.cardPurchaseId !== null ? (
                          occurrence.purchaseCardId !== null ? (
                            <Link
                              to={`/credit-cards/${occurrence.purchaseCardId}`}
                              className="cc-invoice-link"
                            >
                              Compra no cartão
                            </Link>
                          ) : (
                            'Compra no cartão'
                          )
                        ) : (
                          <span className="visually-hidden">Sem registro</span>
                        )}
                      </td>
                      <td className="occurrence-act" role="cell">
                        <div className="occurrence-actions">
                          {pending && !ended && (
                            <>
                              {offersLink && (
                                <button
                                  type="button"
                                  className={`btn btn-small ${asks ? 'btn-primary' : 'btn-ghost occurrence-link'}`}
                                  data-focus={`link-${occurrence.scheduledDate}`}
                                  onClick={() => {
                                    // A link still on its way keeps its refusal to say here.
                                    if (!(link.isPending && link.variables.entry)) link.reset()
                                    setLinking(occurrence)
                                  }}
                                >
                                  Já está lançado
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn btn-secondary btn-small"
                                onClick={() =>
                                  occurrence.status === 'FAILED'
                                    ? run(occurrence, 'retry')
                                    : setConfirming({ occurrence, kind: 'materialize' })
                                }
                              >
                                {occurrence.status === 'FAILED' ? 'Tentar de novo' : 'Executar'}
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-small"
                                onClick={() => setConfirming({ occurrence, kind: 'skip' })}
                              >
                                Pular
                              </button>
                              <button
                                type="button"
                                className="btn btn-ghost btn-small"
                                onClick={() => {
                                  setNewDate(occurrence.effectiveDate)
                                  reschedule.reset()
                                  setRescheduling(occurrence)
                                }}
                              >
                                Reagendar
                              </button>
                            </>
                          )}
                          {occurrence.status === 'SKIPPED' && !occurrence.afterEnd && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-small"
                              onClick={() => run(occurrence, 'unskip')}
                            >
                              Reativar
                            </button>
                          )}
                          {occurrence.linked && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-small"
                              data-focus={`unlink-${occurrence.scheduledDate}`}
                              disabled={!online || link.isPending}
                              onClick={() =>
                                link.mutate(
                                  { date: occurrence.scheduledDate, entry: null },
                                  { onSettled: () => setFocusRow(occurrence.scheduledDate) },
                                )
                              }
                            >
                              Desfazer vínculo
                            </button>
                          )}
                          {occurrence.status === 'MATERIALIZED' && !occurrence.linked && (
                            <button
                              type="button"
                              className="btn btn-ghost btn-small"
                              onClick={() => setConfirming({ occurrence, kind: 'reverse' })}
                            >
                              Estornar
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                    )
                  })}
                </tbody>
              </table>
          </>
        ) : null}

      {linking && (
        <LinkEntryDialog
          description={commitment.description}
          dueDate={linking.effectiveDate}
          candidates={lookup?.data}
          loadError={lookup?.error}
          linkError={
            link.error &&
            (ownLink
              ? errorMessage(link.error)
              : `Vínculo da conta de ${formatDate(sentDueDate)}: ${errorMessage(link.error)}`)
          }
          busy={ownLink && link.isPending}
          waiting={link.isPending}
          sending={ownLink && linkSending}
          online={online}
          onConfirm={(entry) => {
            setSentDueDate(linking.effectiveDate)
            link.mutate(
              { date: linking.scheduledDate, entry },
              {
                // Not the chooser of another date, opened while this one was on its way.
                onSuccess: () =>
                  setLinking((open) =>
                    open?.scheduledDate === linking.scheduledDate ? null : open,
                  ),
                onSettled: () => setFocusRow(linking.scheduledDate),
              },
            )
          }}
          onClose={() => {
            // A refusal may have removed the button that opened this chooser.
            setFocusRow(linking.scheduledDate)
            setLinking(null)
          }}
        />
      )}

      <ConfirmDialog
        open={confirming !== null}
        title={confirmCopy ? `Ocorrências › ${confirmCopy.title}` : ''}
        message={confirmCopy?.message ?? ''}
        confirmLabel={confirmCopy?.label ?? ''}
        danger={confirmCopy?.danger ?? false}
        busy={action.isPending}
        onConfirm={() =>
          confirming &&
          run(confirming.occurrence, confirming.kind === 'materialize' ? 'materialize' : confirming.kind)
        }
        onCancel={() => setConfirming(null)}
      />

      <Dialog
        open={rescheduling !== null}
        title={`Ocorrências › Reagendar · ${commitment.description}`}
        onClose={() => setRescheduling(null)}
      >
        <form
          className="commitment-sheet"
          onSubmit={(event) => {
            event.preventDefault()
            if (rescheduling && newDate) {
              watch(rescheduling)
              reschedule.mutate(
                { date: rescheduling.scheduledDate, newDate },
                { onSuccess: () => setRescheduling(null) },
              )
            }
          }}
          noValidate
        >
          <div className="form-grid">
            <p className="commitment-form-note">
              A identidade da ocorrência não muda — apenas a data em que ela acontece.
            </p>
            <FormField label="Nova data">
              <input
                className="input"
                type="date"
                value={newDate}
                onChange={(event) => setNewDate(event.target.value)}
              />
            </FormField>
            {reschedule.isError && (
              <div role="alert" className="field-error">
                {errorMessage(reschedule.error)}
              </div>
            )}
            <FormActions
              busy={reschedule.isPending}
              submitLabel="Reagendar"
              onCancel={() => setRescheduling(null)}
            />
          </div>
        </form>
      </Dialog>
    </div>
  )
}
