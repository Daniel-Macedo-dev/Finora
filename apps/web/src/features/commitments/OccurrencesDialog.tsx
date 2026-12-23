import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { AlertOctagon } from 'lucide-react'
import Dialog from '../../components/Dialog'
import ConfirmDialog from '../../components/ConfirmDialog'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import Money from '../../components/Money'
import { ErrorState, errorMessage } from '../../components/states'
import { formatDate } from '../../lib/format'
import { todayIso } from '../../lib/month'
import {
  useLinkCandidates,
  useOccurrenceAction,
  useOccurrenceLink,
  useOccurrencePreview,
  useRescheduleOccurrence,
} from './api'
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

interface OccurrencesDialogProps {
  commitment: Commitment | null
  onClose: () => void
}

function isoDaysFromToday(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return todayIso(date)
}

function subscribeOnline(notify: () => void): () => void {
  window.addEventListener('online', notify)
  window.addEventListener('offline', notify)
  return () => {
    window.removeEventListener('online', notify)
    window.removeEventListener('offline', notify)
  }
}

interface LinkEntryDialogProps {
  description: string
  dueDate: string
  /** Undefined while loading. */
  candidates: LinkCandidate[] | undefined
  loadError: unknown
  linkError: unknown
  busy: boolean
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
  online,
  onConfirm,
  onClose,
}: LinkEntryDialogProps) {
  const [chosen, setChosen] = useState<string | null>(null)
  const [preselected, setPreselected] = useState<string | null>(null)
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
    <Dialog open title={`Já está lançado · ${description}`} onClose={onClose}>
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
        {!online && (
          <p role="status" className="field-error">
            Sem conexão. Vincular um lançamento só funciona online.
          </p>
        )}
        {linkError ? (
          <div role="alert" className="field-error">
            {errorMessage(linkError)}
          </div>
        ) : null}
        <div className="form-footer">
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || !online || !entry}>
            {busy ? 'Vinculando…' : 'Vincular'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/**
 * Occurrence timeline of one recurring definition: recent history plus the
 * next three months, with the lifecycle actions. Amounts and dates come from
 * the backend — this dialog never computes recurrence math.
 */
export default function OccurrencesDialog({ commitment, onClose }: OccurrencesDialogProps) {
  const from = useMemo(() => isoDaysFromToday(-92), [])
  const to = useMemo(() => isoDaysFromToday(92), [])
  const preview = useOccurrencePreview(commitment?.id ?? null, from, to)
  const action = useOccurrenceAction(commitment?.id ?? null)
  const reschedule = useRescheduleOccurrence(commitment?.id ?? null)

  const [confirming, setConfirming] = useState<{
    occurrence: Occurrence
    kind: 'materialize' | 'reverse' | 'skip'
  } | null>(null)
  const [rescheduling, setRescheduling] = useState<Occurrence | null>(null)
  const [newDate, setNewDate] = useState('')

  const online = useSyncExternalStore(subscribeOnline, () => navigator.onLine)
  const link = useOccurrenceLink(commitment?.id ?? null)
  const [linking, setLinking] = useState<Occurrence | null>(null)
  // The row awaiting focus after a link or unlink answer.
  const [focusRow, setFocusRow] = useState<string | null>(null)
  // Ahead of this an entry cannot be within reach, so the row offers nothing.
  const linkHorizon = isoDaysFromToday(31)
  const [lookup] = useLinkCandidates(
    commitment?.id ?? null,
    linking ? [linking.scheduledDate] : [],
  )

  // The one place that picks the focus: any answer may add or remove row controls.
  useEffect(() => {
    if (focusRow === null || linking !== null) {
      return
    }
    for (const selector of [
      `[data-focus="link-${focusRow}"]`,
      `[data-focus="unlink-${focusRow}"]:enabled`,
      '.dialog-wide .dialog-close',
    ]) {
      const target = document.querySelector<HTMLElement>(selector)
      if (target) {
        target.focus()
        setFocusRow(null)
        return
      }
    }
  }, [focusRow, linking, preview.data])

  if (!commitment) {
    return null
  }

  function run(occurrence: Occurrence, kind: 'materialize' | 'retry' | 'skip' | 'unskip' | 'reverse') {
    action.mutate(
      { date: occurrence.scheduledDate, action: kind },
      // Close the confirmation either way: on failure the occurrence becomes
      // FAILED in the refreshed table and the error is announced below it.
      { onSettled: () => setConfirming(null) },
    )
  }

  const confirmCopy = confirming
    ? {
        materialize: {
          title: 'Executar ocorrência',
          message: `Executar "${commitment.description}" de ${formatDate(
            confirming.occurrence.effectiveDate,
          )}? Um registro financeiro real será criado.`,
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
    <>
      <Dialog
        open
        title={`Ocorrências — ${commitment.description}`}
        onClose={onClose}
        wide
      >
        {preview.isPending ? (
          <p className="panel-empty">Carregando ocorrências…</p>
        ) : preview.isError ? (
          <ErrorState error={preview.error} onRetry={() => preview.refetch()} />
        ) : preview.data && preview.data.occurrences.length === 0 ? (
          <p className="panel-empty">Nenhuma ocorrência nesta janela de seis meses.</p>
        ) : preview.data ? (
          <>
            <p className="commitment-form-note">
              Janela: {formatDate(preview.data.from)} a {formatDate(preview.data.to)}. Pagamentos
              executados criam registros reais; estornos os desfazem exatamente uma vez.
            </p>
            <div className="table-wrap">
              <table className="data reflow occurrence-table">
                <thead>
                  <tr>
                    <th scope="col">Data</th>
                    <th scope="col">Status</th>
                    <th scope="col">Registro</th>
                    <th scope="col">
                      <span className="visually-hidden">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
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
                    return (
                    <tr key={occurrence.scheduledDate}>
                      <td>
                        {formatDate(occurrence.effectiveDate)}
                        {moved && (
                          <span className="occurrence-moved">
                            {' '}
                            (movida de {formatDate(occurrence.scheduledDate)})
                          </span>
                        )}
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            ended
                              ? 'badge-neutral occurrence-ended'
                              : asks
                                ? 'badge-info'
                                : STATUS_BADGE[occurrence.status]
                          }`}
                        >
                          {failed && <AlertOctagon size={13} aria-hidden="true" />}
                          {ended
                            ? // A list older than this answer may not know the end date yet.
                              commitment.endDate
                              ? `${endedText} (${formatDate(commitment.endDate)})`
                              : endedText
                            : occurrence.linked
                              ? 'Já lançada'
                              : asks
                                ? 'Já está lançado?'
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
                      <td data-secondary>
                        {occurrence.linked ? (
                          <Link
                            to={
                              occurrence.cardPurchaseId !== null && commitment.creditCardId !== null
                                ? `/credit-cards/${commitment.creditCardId}`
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
                          commitment.creditCardId !== null ? (
                            <Link
                              to={`/credit-cards/${commitment.creditCardId}`}
                              className="cc-invoice-link"
                            >
                              Compra no cartão
                            </Link>
                          ) : (
                            'Compra no cartão'
                          )
                        ) : (
                          '—'
                        )}
                      </td>
                      <td data-actions>
                        {/* The flex box lives inside the cell: a cell turned into a
                            flex box stops being a table cell and its row borders
                            no longer line up with the other cells. */}
                        <div className="occurrence-actions">
                          {pending && !ended && (
                            <>
                              {offersLink && (
                                <button
                                  type="button"
                                  className={`btn btn-small ${asks ? 'btn-primary' : 'btn-ghost occurrence-link'}`}
                                  data-focus={`link-${occurrence.scheduledDate}`}
                                  onClick={() => {
                                    link.reset()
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
            </div>
            <p className="stat-footnote">
              Valor por ocorrência: <Money value={commitment.amount} currency={commitment.currency} />
            </p>
            {action.isError && (
              <div role="alert" className="field-error">
                {errorMessage(action.error)}
              </div>
            )}
            {!online && (
              <p role="status" className="field-error">
                Sem conexão. Vincular ou desfazer o vínculo só funciona online.
              </p>
            )}
            {link.isError && linking === null && (
              <div role="alert" className="field-error">
                {errorMessage(link.error)}
              </div>
            )}
          </>
        ) : null}
      </Dialog>

      {linking && (
        <LinkEntryDialog
          description={commitment.description}
          dueDate={linking.effectiveDate}
          candidates={lookup?.data}
          loadError={lookup?.error}
          linkError={link.error}
          busy={link.isPending}
          online={online}
          onConfirm={(entry) =>
            link.mutate(
              { date: linking.scheduledDate, entry },
              {
                onSuccess: () => setLinking(null),
                onSettled: () => setFocusRow(linking.scheduledDate),
              },
            )
          }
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
    </>
  )
}
