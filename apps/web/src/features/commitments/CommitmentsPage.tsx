import { useState } from 'react'
import { CalendarClock, History, Pause, Pencil, Play, Plus, RefreshCw, Trash2 } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import Money from '../../components/Money'
import CurrencyTotal from '../../components/CurrencyTotal'
import Dialog from '../../components/Dialog'
import { EmptyState, ErrorState, LoadingCards, errorMessage } from '../../components/states'
import { formatDate } from '../../lib/format'
import { todayIso } from '../../lib/month'
import CommitmentForm from './CommitmentForm'
import OccurrencesDialog from './OccurrencesDialog'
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
import {
  CADENCE_LABELS,
  TARGET_LABELS,
  type Commitment,
  type CommitmentRequest,
} from './types'
import './commitments.css'

export default function CommitmentsPage() {
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Commitment | null>(null)
  const [deleting, setDeleting] = useState<Commitment | null>(null)
  const [inspecting, setInspecting] = useState<Commitment | null>(null)
  const [mapping, setMapping] = useState<Commitment | null>(null)

  const commitments = useCommitments()
  const upcoming = useUpcomingCommitments(2)
  const createMutation = useCreateCommitment()
  const updateMutation = useUpdateCommitment()
  const deleteMutation = useDeleteCommitment()
  const activeMutation = useSetCommitmentActive()
  const processDue = useProcessDue()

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
    deleteMutation.reset()
    setDeleting(commitment)
  }

  function closeDelete() {
    deleteMutation.reset()
    setDeleting(null)
  }

  function handleDelete() {
    if (!deleting) {
      return
    }
    // Closes only on success: a refusal (history already executed) is read
    // inside the dialog, next to the button that caused it.
    deleteMutation.mutate(deleting.id, { onSuccess: () => setDeleting(null) })
  }

  function handleSubmit(request: CommitmentRequest) {
    const onSuccess = () => setFormOpen(false)
    if (editing) {
      updateMutation.mutate({ id: editing.id, request }, { onSuccess })
    } else {
      createMutation.mutate(request, { onSuccess })
    }
  }

  function statusOf(commitment: Commitment): { label: string; className: string } | null {
    const today = todayIso()
    if (commitment.endDate && commitment.endDate < today) {
      return { label: 'Encerrado', className: 'badge-neutral' }
    }
    if (!commitment.active) {
      return { label: 'Pausado', className: 'badge-warning' }
    }
    return null
  }

  const busy = createMutation.isPending || updateMutation.isPending
  const submitError = editing ? updateMutation.error : createMutation.error

  return (
    <>
      <PageHeader
        title="Recorrentes"
        description="Receitas e despesas que se repetem — projete, execute e acompanhe cada ocorrência."
        actions={
          <div className="cc-detail-actions">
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
        <p className="commitment-form-note" role="status">
          {processDue.data.materialized > 0
            ? `${processDue.data.materialized} ocorrência(s) executada(s).`
            : 'Nenhuma ocorrência automática pendente.'}
          {processDue.data.failed > 0 && ` ${processDue.data.failed} falharam — veja o histórico.`}
        </p>
      )}
      {processDue.isError && (
        <div role="alert" className="field-error">
          {errorMessage(processDue.error)}
        </div>
      )}
      {commitments.isPending ? (
        <LoadingCards count={3} height={72} />
      ) : commitments.isError ? (
        <ErrorState error={commitments.error} onRetry={() => commitments.refetch()} />
      ) : commitments.data && commitments.data.length === 0 ? (
        <EmptyState
          title="Nenhum recorrente cadastrado"
          description="Cadastre salários, assinaturas e contas fixas para projetar o caixa e executar lançamentos automaticamente."
          action={
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={16} aria-hidden="true" />
              Novo recorrente
            </button>
          }
        />
      ) : commitments.data ? (
        <div className="commitments-layout">
          <section aria-label="Recorrentes cadastrados" className="commitments-main">
            <ul className="commitment-list">
              {commitments.data.map((commitment) => {
                const status = statusOf(commitment)
                return (
                  <li
                    key={commitment.id}
                    className={`card commitment-row ${commitment.active ? '' : 'commitment-inactive'}`}
                  >
                    <div className="commitment-info">
                      <span className="commitment-description">{commitment.description}</span>
                      <span className="commitment-meta">
                        <span className="badge badge-neutral">{commitment.category.name}</span>
                        <span>
                          {CADENCE_LABELS[commitment.cadence]}
                          {commitment.cadence === 'MONTHLY' && ` · dia ${commitment.dueDay}`}
                        </span>
                        <span className="badge badge-info">
                          {TARGET_LABELS[commitment.targetKind]}
                          {commitment.targetKind === 'ACCOUNT_TRANSACTION' &&
                            commitment.accountName &&
                            ` · ${commitment.accountName}`}
                          {commitment.targetKind === 'CREDIT_CARD_PURCHASE' &&
                            commitment.creditCardName &&
                            ` · ${commitment.creditCardName}${
                              commitment.installmentCount > 1
                                ? ` · ${commitment.installmentCount}×`
                                : ''
                            }`}
                        </span>
                        {commitment.executionMode === 'AUTOMATIC' && (
                          <span className="badge badge-positive">Automático</span>
                        )}
                        {status && (
                          <span className={`badge ${status.className}`}>{status.label}</span>
                        )}
                        {commitment.legacyProjectionOnly && (
                          <button
                            type="button"
                            className="badge badge-warning commitment-legacy-action"
                            title="Criado antes da automação com pagamento no crédito: continua apenas como planejamento até você escolher um cartão de destino."
                            onClick={() => setMapping(commitment)}
                          >
                            Crédito legado — migrar para cartão
                          </button>
                        )}
                        {commitment.failedOccurrences > 0 && (
                          <span className="badge badge-negative">
                            {commitment.failedOccurrences} falha(s)
                          </span>
                        )}
                      </span>
                      {activeMutation.isError &&
                        activeMutation.variables?.id === commitment.id && (
                          <div role="alert" className="field-error">
                            {errorMessage(activeMutation.error)}
                          </div>
                        )}
                    </div>
                    <div className="commitment-side">
                      <Money
                        value={
                          commitment.category.type === 'INCOME'
                            ? commitment.amount
                            : -commitment.amount
                        }
                        currency={commitment.currency}
                        signed
                      />
                      <span className="commitment-next">
                        {commitment.nextDueDate
                          ? `Próximo: ${formatDate(commitment.nextDueDate)}`
                          : 'Sem próxima ocorrência'}
                      </span>
                    </div>
                    <div className="commitment-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        onClick={() => setInspecting(commitment)}
                        aria-label={`Ocorrências de ${commitment.description}`}
                      >
                        <History size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        onClick={() =>
                          activeMutation.mutate({ id: commitment.id, active: !commitment.active })
                        }
                        disabled={activeMutation.isPending}
                        aria-label={
                          commitment.active
                            ? `Pausar ${commitment.description}`
                            : `Retomar ${commitment.description}`
                        }
                      >
                        {commitment.active ? (
                          <Pause size={16} aria-hidden="true" />
                        ) : (
                          <Play size={16} aria-hidden="true" />
                        )}
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        onClick={() => openEdit(commitment)}
                        aria-label={`Editar ${commitment.description}`}
                      >
                        <Pencil size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        onClick={() => openDelete(commitment)}
                        aria-label={`Excluir ${commitment.description}`}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>

          <aside className="card commitments-upcoming" aria-label="Próximos vencimentos">
            <h2 className="panel-title">
              <CalendarClock size={16} aria-hidden="true" /> Próximos 2 meses
            </h2>
            {upcoming.isPending ? (
              <p className="panel-empty">Calculando…</p>
            ) : upcoming.isError ? (
              <p className="panel-empty">Não foi possível projetar os vencimentos.</p>
            ) : upcoming.data.items.length === 0 ? (
              <p className="panel-empty">Nenhum vencimento na janela projetada.</p>
            ) : (
              <>
                <ul className="mini-list">
                  {upcoming.data.items.map((item) => (
                    <li key={`${item.commitmentId}-${item.dueDate}`}>
                      <span className="mini-list-main">{item.description}</span>
                      <span className="mini-list-meta">{formatDate(item.dueDate)}</span>
                      <Money value={item.amount} currency={item.currency} />
                    </li>
                  ))}
                </ul>
                <CurrencyTotal label="Total projetado" totals={upcoming.data.totals} />
              </>
            )}
          </aside>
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

      {inspecting && (
        <OccurrencesDialog commitment={inspecting} onClose={() => setInspecting(null)} />
      )}

      {mapping && (
        <LegacyCardMappingDialog commitment={mapping} onClose={() => setMapping(null)} />
      )}

      {/* Not the shared ConfirmDialog: it has no place for a refusal, and the
          background of a modal dialog is inert, so the reason has to live here. */}
      <Dialog open={deleting !== null} title="Excluir recorrente" onClose={closeDelete}>
        <p style={{ color: 'var(--ink-secondary)', marginBottom: 'var(--space-4)' }}>
          {`Excluir "${deleting?.description}"? Recorrentes com histórico executado devem ser pausados ou encerrados.`}
        </p>
        {deleteMutation.isError && (
          <div role="alert" className="field-error" style={{ marginBottom: 'var(--space-4)' }}>
            {errorMessage(deleteMutation.error)}
          </div>
        )}
        <div className="form-footer">
          <button
            type="button"
            className="btn btn-secondary"
            onClick={closeDelete}
            disabled={deleteMutation.isPending}
          >
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={handleDelete}
            disabled={deleteMutation.isPending}
          >
            {deleteMutation.isPending ? 'Aguarde…' : 'Excluir'}
          </button>
        </div>
      </Dialog>
    </>
  )
}
