import { useState } from 'react'
import { CalendarClock, ChevronRight, Plus, RefreshCw } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import Money from '../../components/Money'
import Dialog from '../../components/Dialog'
import { EmptyState, ErrorState, LoadingCards, errorMessage, writeFailure } from '../../components/states'
import useFocusAfterDelete from '../../components/useFocusAfterDelete'
import useRecordConfirmation from '../../components/useRecordConfirmation'
import { formatDate } from '../../lib/format'
import { useConnection } from '../../offline/connection'
import { useForecast } from '../forecast/api'
import { billState, lateBills, type BillState } from './billState'
import CommitmentForm from './CommitmentForm'
import CommitmentPanel from './CommitmentPanel'
import Unavailable from './Unavailable'
import UpcomingList from './UpcomingList'
import UpcomingTotals from './UpcomingTotals'
import LegacyCardMappingDialog from './LegacyCardMappingDialog'
import {
  useCommitments,
  useCreateCommitment,
  useDeleteCommitment,
  useProcessDue,
  useSetCommitmentActive,
  useUpcomingCommitments,
  useUpdateCommitment,
} from './api'
import { CADENCE_LABELS, type Commitment, type CommitmentRequest } from './types'
import './commitments.css'

interface Bill {
  commitment: Commitment
  state: BillState
}

/** The date that matters for a row: when it was due, when it ends or what comes next. */
function rowDate({ commitment, state }: Bill): string {
  if (state.late?.since) return `Venceu em ${formatDate(state.late.since)}`
  if (state.ended && commitment.endDate) return `Fim em ${formatDate(commitment.endDate)}`
  if (state.paused) return CADENCE_LABELS[commitment.cadence]
  return commitment.nextDueDate
    ? `Próximo: ${formatDate(commitment.nextDueDate)}`
    : 'Sem próxima ocorrência'
}

/** By the next date (ISO text), a bill without one last, ties by name. */
function byNextDate({ commitment: a }: Bill, { commitment: b }: Bill): number {
  if (a.nextDueDate !== b.nextDueDate) {
    if (a.nextDueDate === null) return 1
    if (b.nextDueDate === null) return -1
    return a.nextDueDate < b.nextDueDate ? -1 : 1
  }
  return a.description.localeCompare(b.description, 'pt-BR')
}

/** Names the folded group after what is really in it. */
function foldedTitle(bills: Bill[]): string {
  const paused = bills.some((bill) => bill.state.paused)
  const ended = bills.some((bill) => bill.state.ended)
  if (paused && ended) return 'Pausados e encerrados'
  return ended ? 'Encerrados' : 'Pausados'
}

export default function CommitmentsPage() {
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Commitment | null>(null)
  const [chosenId, setChosenId] = useState<number | null>(null)
  const [mapping, setMapping] = useState<Commitment | null>(null)
  // Null until the person opens or closes the paused and ended ones.
  const [foldedChoice, setFoldedChoice] = useState<boolean | null>(null)
  const [seenFoldedId, setSeenFoldedId] = useState<number | null>(null)

  const commitments = useCommitments()
  const upcoming = useUpcomingCommitments(2)
  const forecast = useForecast(30, null)
  // Whether the API answers, for what was never read and so cannot arrive.
  const online = useConnection().state === 'ONLINE'
  const createMutation = useCreateCommitment()
  const updateMutation = useUpdateCommitment()
  const deletion = useRecordConfirmation({
    mutation: useDeleteCommitment(),
    idOf: (commitment: Commitment) => commitment.id,
    variablesOf: (commitment: Commitment) => commitment.id,
  })
  const deleting = deletion.record
  const activeMutation = useSetCommitmentActive()
  const processDue = useProcessDue()
  // The list has no heading of its own: its labelled region stands for it.
  const { headingRef, emptyActionRef, requestFocus } = useFocusAfterDelete<HTMLElement>(
    deleting !== null || commitments.isFetching,
    false,
    commitments.isError,
  )

  // The first answer of the forecast decides the groups, so rows do not jump
  // right after showing up. A failed one never holds the list back again.
  const waitingForecast =
    !forecast.isFetched && forecast.fetchStatus === 'fetching' && forecast.failureCount === 0
  const late =
    forecast.data && !forecast.isError ? lateBills(forecast.data.events ?? []) : null

  const bills: Bill[] = (commitments.data ?? []).map((commitment) => ({
    commitment,
    state: billState(commitment, late),
  }))
  const need = bills.filter((bill) => bill.state.group === 'need')
  const active = bills.filter((bill) => bill.state.group === 'active').sort(byNextDate)
  const folded = bills.filter((bill) => bill.state.group === 'folded')
  // A deleted bill is no longer found: the panel goes back to the next months.
  const chosen = bills.find((bill) => bill.commitment.id === chosenId) ?? null

  // Pausing the chosen bill folds it away: open the group so its mark stays in sight.
  const chosenFoldedId = chosen?.state.group === 'folded' ? chosen.commitment.id : null
  if (chosenFoldedId !== seenFoldedId) {
    setSeenFoldedId(chosenFoldedId)
    if (chosenFoldedId !== null) setFoldedChoice(true)
  }

  function openCreate() {
    setEditing(null)
    createMutation.reset()
    updateMutation.reset()
    setFormOpen(true)
  }

  function openEdit(commitment: Commitment) {
    setEditing(commitment)
    activeMutation.reset()
    createMutation.reset()
    updateMutation.reset()
    setFormOpen(true)
  }

  function openDelete(commitment: Commitment) {
    activeMutation.reset()
    deletion.open(commitment)
  }

  // Closes only on success: a refusal (history already executed) is read inside
  // the dialog, next to the button that caused it.
  function handleDelete() {
    deletion.send(requestFocus)
  }

  function handleSubmit(request: CommitmentRequest) {
    const onSuccess = () => setFormOpen(false)
    if (editing) {
      updateMutation.mutate({ id: editing.id, request }, { onSuccess })
    } else {
      createMutation.mutate(request, { onSuccess })
    }
  }

  // The closing control goes away with the panel: the focus returns to the row.
  function closePanel() {
    const list = headingRef.current
    const row = list?.querySelector<HTMLElement>(`[data-bill="${chosenId}"]`)
    ;(row ?? list)?.focus()
    setChosenId(null)
  }

  /** Refusals are read in the panel of the chosen bill, otherwise under its row. */
  function noticesOf(commitment: Commitment) {
    return (
      <>
        {activeMutation.isError && activeMutation.variables?.id === commitment.id && (
          <div role="alert" className="field-error">
            {errorMessage(activeMutation.error)}
          </div>
        )}
        {deletion.lateRefusals
          .filter((refusal) => refusal.id === commitment.id)
          .map(({ id, error }) => (
            <div key={id} role="alert" className="field-error">
              {writeFailure(
                `Não foi possível excluir “${commitment.description}”`,
                `“${commitment.description}”`,
                error,
              )}
            </div>
          ))}
      </>
    )
  }

  const hasNotice = ({ commitment }: Bill) =>
    (activeMutation.isError && activeMutation.variables?.id === commitment.id) ||
    deletion.lateRefusals.some((refusal) => refusal.id === commitment.id)
  // A refusal is never left inside a closed group.
  const foldedOpen =
    folded.some((bill) => bill !== chosen && hasNotice(bill)) ||
    (foldedChoice ?? need.length + active.length === 0)

  function renderRow(bill: Bill) {
    const { commitment, state } = bill
    const { id } = commitment
    const income = commitment.category.type === 'INCOME'
    const isChosen = chosen?.commitment.id === id
    return (
      <li key={id} className="commitment-item">
        <button
          type="button"
          className={`commitment-row${state.word ? ' commitment-row-worded' : ''}`}
          data-bill={id}
          // Choosing only reads, so the offline copy keeps it enabled.
          data-offline-allowed="true"
          aria-label={`Ocorrências de ${commitment.description}`}
          aria-describedby={`${state.word ? `bill-${id}-state ` : ''}bill-${id}-amount bill-${id}-date`}
          aria-current={isChosen ? 'true' : undefined}
          onClick={() => setChosenId(id)}
        >
          {state.word && (
            <span id={`bill-${id}-state`} className="commitment-state" data-state={state.word}>
              {state.word}
            </span>
          )}
          <span className="commitment-title">
            <span className="commitment-description">{commitment.description}</span>
            {commitment.executionMode === 'AUTOMATIC' && (
              <span className="badge badge-positive">Automático</span>
            )}
          </span>
          <span id={`bill-${id}-amount`} className="commitment-amount">
            <Money
              value={income ? commitment.amount : -commitment.amount}
              currency={commitment.currency}
              signed={income}
            />
          </span>
          <span id={`bill-${id}-date`} className="commitment-next">
            <span>{rowDate(bill)}</span>
            {state.group === 'need' && (state.paused || state.ended) && (
              <span>{state.paused ? 'Pausada' : 'Encerrada'}</span>
            )}
            {commitment.legacyProjectionOnly && <span>Crédito legado</span>}
          </span>
        </button>
        {!isChosen && noticesOf(commitment)}
      </li>
    )
  }

  function renderGroup(title: string, group: Bill[]) {
    if (group.length === 0) return null
    return (
      <div className="commitment-group">
        <h2 className="commitment-group-title">{title}</h2>
        <ul className="commitment-list">{group.map(renderRow)}</ul>
      </div>
    )
  }

  const busy = createMutation.isPending || updateMutation.isPending
  const submitError = editing ? updateMutation.error : createMutation.error

  return (
    <>
      <PageHeader
        title="Recorrentes"
        actions={
          <div className="commitments-header-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => processDue.mutate()}
              disabled={processDue.isPending}
            >
              <RefreshCw size={16} aria-hidden="true" />
              Processar vencidos
            </button>
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={16} aria-hidden="true" />
              Novo recorrente
            </button>
          </div>
        }
      />

      {processDue.isSuccess && (
        <p className="commitment-form-note commitments-result" role="status">
          {processDue.data.materialized > 0
            ? `${processDue.data.materialized} ocorrência(s) executada(s).`
            : 'Nenhuma ocorrência automática pendente.'}
          {processDue.data.failed > 0 && ` ${processDue.data.failed} falharam — veja o histórico.`}
        </p>
      )}
      {processDue.isError && (
        <div role="alert" className="field-error commitments-result">
          {errorMessage(processDue.error)}
        </div>
      )}
      {commitments.isPending || (commitments.isSuccess && waitingForecast) ? (
        <div className="commitments-layout">
          <div className="commitments-main">
            <LoadingCards variant="rows" count={7} />
          </div>
        </div>
      ) : commitments.isError ? (
        <ErrorState error={commitments.error} onRetry={() => commitments.refetch()} />
      ) : commitments.data && commitments.data.length === 0 ? (
        <EmptyState
          title="Nenhum recorrente cadastrado"
          description="Cadastre salários, assinaturas e contas fixas para projetar o caixa e executar lançamentos automaticamente."
          action={
            <span ref={emptyActionRef}>
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={16} aria-hidden="true" />
                Novo recorrente
              </button>
            </span>
          }
        />
      ) : commitments.data ? (
        <div className="commitments-layout">
          <section
            ref={headingRef}
            tabIndex={-1}
            aria-label="Recorrentes cadastrados"
            className="commitments-main"
          >
            {forecast.isError && (
              <p className="commitments-note" role="status">
                Não foi possível verificar os atrasos agora.
              </p>
            )}
            {renderGroup('Precisa de você', need)}
            {renderGroup('Ativos', active)}
            {folded.length > 0 && (
              <div className="commitment-group">
                <h2 className="commitment-group-title">
                  <button
                    type="button"
                    className="btn btn-ghost btn-small commitment-folded-toggle"
                    data-offline-allowed="true"
                    aria-expanded={foldedOpen}
                    onClick={() => setFoldedChoice(!foldedOpen)}
                  >
                    <ChevronRight size={16} aria-hidden="true" />
                    {foldedTitle(folded)} ({folded.length})
                  </button>
                </h2>
                {foldedOpen && (
                  <>
                    <p className="commitments-note">Fora das projeções e do processamento.</p>
                    <ul className="commitment-list">{folded.map(renderRow)}</ul>
                  </>
                )}
              </div>
            )}
          </section>

          {chosen ? (
            <CommitmentPanel
              key={chosen.commitment.id}
              commitment={chosen.commitment}
              state={chosen.state}
              notices={noticesOf(chosen.commitment)}
              // Pause/resume in flight anywhere on the page: the item waits.
              toggling={activeMutation.isPending}
              onClose={closePanel}
              onToggleActive={() =>
                activeMutation.mutate({
                  id: chosen.commitment.id,
                  active: !chosen.commitment.active,
                })
              }
              onEdit={() => openEdit(chosen.commitment)}
              onDelete={() => openDelete(chosen.commitment)}
              onMap={() => setMapping(chosen.commitment)}
            />
          ) : (
            <aside className="commitment-panel" aria-label="Próximos vencimentos">
              <h2 className="panel-title commitment-panel-title">
                <CalendarClock size={16} aria-hidden="true" /> Próximos 2 meses
              </h2>
              <p className="commitments-note">
                Escolha um recorrente na lista para agir nas datas dele.
              </p>
              {!upcoming.data && !online ? (
                <Unavailable
                  message="Os próximos vencimentos não estão disponíveis: o Finora não está respondendo."
                  onRetry={() => void upcoming.refetch()}
                />
              ) : upcoming.isPending ? (
                <p className="panel-empty">Calculando…</p>
              ) : upcoming.isError ? (
                <p className="panel-empty">Não foi possível projetar os vencimentos.</p>
              ) : upcoming.data.items.length === 0 ? (
                <p className="panel-empty">Nenhum vencimento na janela projetada.</p>
              ) : (
                <>
                  <UpcomingList items={upcoming.data.items} />
                  <UpcomingTotals
                    expense={upcoming.data.expenseTotals}
                    income={upcoming.data.incomeTotals}
                  />
                </>
              )}
            </aside>
          )}
        </div>
      ) : null}

      <Dialog
        open={formOpen}
        title={editing ? 'Editar recorrente' : 'Novo recorrente'}
        onClose={() => setFormOpen(false)}
        wide
      >
        {formOpen && (
          <CommitmentForm
            key={editing?.id ?? 'new'}
            editing={editing}
            busy={busy}
            submitError={submitError}
            onSubmit={handleSubmit}
            onCancel={() => setFormOpen(false)}
          />
        )}
      </Dialog>

      {mapping && (
        <LegacyCardMappingDialog commitment={mapping} onClose={() => setMapping(null)} />
      )}

      {/* Not the shared ConfirmDialog: it has no place for a refusal, and the
          background of a modal dialog is inert, so the reason has to live here. */}
      <Dialog open={deleting !== null} title="Excluir recorrente" onClose={deletion.close} narrow>
        <div className="commitment-sheet">
        <p className="commitment-delete-note">
          {`Excluir "${deleting?.description}"? Recorrentes com histórico executado devem ser pausados ou encerrados.`}
        </p>
        {deletion.error != null && (
          <div role="alert" className="field-error commitment-delete-error">
            {errorMessage(deletion.error)}
          </div>
        )}
        <div className="form-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={deletion.close}
            disabled={deletion.sending}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={handleDelete}
            disabled={deletion.sending || deletion.blocked}
          >
            {deletion.sending ? 'Aguarde…' : 'Excluir'}
          </button>
        </div>
        </div>
      </Dialog>
    </>
  )
}
