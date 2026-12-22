import { useState } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  ChevronDown,
  History,
  Pause,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react'
import ActionMenu from '../../components/ActionMenu'
import PageHeader from '../../components/PageHeader'
import Money from '../../components/Money'
import CurrencyTotal from '../../components/CurrencyTotal'
import Dialog from '../../components/Dialog'
import { EmptyState, ErrorState, LoadingCards, errorMessage } from '../../components/states'
import useFocusAfterDelete from '../../components/useFocusAfterDelete'
import { formatDate } from '../../lib/format'
import { todayIso } from '../../lib/month'
import CommitmentForm from './CommitmentForm'
import OccurrencesDialog from './OccurrencesDialog'
import UpcomingList from './UpcomingList'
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

/** Where each occurrence lands, as one quiet sentence: account, card or plan only. */
function destinationLabel(commitment: Commitment): string {
  const base = TARGET_LABELS[commitment.targetKind]
  if (commitment.targetKind === 'ACCOUNT_TRANSACTION' && commitment.accountName) {
    return `${base} · ${commitment.accountName}`
  }
  if (commitment.targetKind === 'CREDIT_CARD_PURCHASE' && commitment.creditCardName) {
    const installments =
      commitment.installmentCount > 1 ? ` · ${commitment.installmentCount}×` : ''
    return `${base} · ${commitment.creditCardName}${installments}`
  }
  return base
}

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
  // The list has no heading of its own: its labelled region stands for it.
  const { headingRef, emptyActionRef, requestFocus } = useFocusAfterDelete<HTMLElement>(
    deleting !== null || commitments.isFetching,
    false,
    commitments.isError,
  )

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

  // Opening or closing the confirmation forgets the last outcome, but never of a
  // delete still on its way: reset() would detach from it, dropping its mutate()
  // callbacks and hiding its error.
  function openDelete(commitment: Commitment) {
    activeMutation.reset()
    if (!deleteMutation.isPending) deleteMutation.reset()
    setDeleting(commitment)
  }

  function closeDelete() {
    if (!deleteMutation.isPending) deleteMutation.reset()
    setDeleting(null)
  }

  // One mutation serves every row: its error belongs to the commitment it was
  // sent for, and is shown on that row when the confirmation is no longer open.
  const deleteFailedHere = deleteMutation.variables === deleting?.id

  function handleDelete() {
    if (!deleting) {
      return
    }
    // Closes only on success: a refusal (history already executed) is read
    // inside the dialog, next to the button that caused it.
    deleteMutation.mutate(deleting.id, {
      onSuccess: (_data, id) => {
        requestFocus()
        setDeleting((current) => (current?.id === id ? null : current))
      },
    })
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

  // Counts only: which definitions are live and how many occurrences failed come
  // from the list as the API sent it.
  const list = commitments.data ?? []
  const activeCount = list.filter((commitment) => statusOf(commitment) === null).length
  const inactiveCount = list.length - activeCount
  const failedTotal = list.reduce((sum, commitment) => sum + commitment.failedOccurrences, 0)
  const failedCommitments = list.filter((commitment) => commitment.failedOccurrences > 0).length

  return (
    <>
      <PageHeader
        title="Recorrentes"
        description="Receitas e despesas que se repetem — projete, execute e acompanhe cada ocorrência."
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
        <LoadingCards variant="rows" count={4} />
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
        <>
          <section className="commitment-hero enter" aria-label="Resumo dos recorrentes">
            <p className="commitment-hero-label">Seus recorrentes</p>
            <p className="t-headline commitment-hero-lead">
              {activeCount === 0
                ? 'Nenhum recorrente ativo'
                : `${activeCount} ${activeCount === 1 ? 'recorrente ativo' : 'recorrentes ativos'}`}
            </p>
            {inactiveCount > 0 && (
              <p className="commitment-hero-sentence">
                {inactiveCount} {inactiveCount === 1 ? 'pausado ou encerrado fica' : 'pausados ou encerrados ficam'}{' '}
                fora das projeções e do processamento.
              </p>
            )}
            {failedTotal > 0 ? (
              <p className="commitment-hero-flag commitment-hero-flag-failed">
                <AlertOctagon size={18} aria-hidden="true" />
                <span>
                  {failedTotal} {failedTotal === 1 ? 'ocorrência falhou' : 'ocorrências falharam'} em{' '}
                  {failedCommitments} {failedCommitments === 1 ? 'recorrente' : 'recorrentes'}. Abra
                  as ocorrências do recorrente marcado abaixo, corrija a causa e repita a execução.
                </span>
              </p>
            ) : (
              <p className="commitment-hero-flag commitment-hero-flag-ok">
                <CheckCircle2 size={18} aria-hidden="true" />
                <span>Nenhuma ocorrência com falha.</span>
              </p>
            )}
          </section>

        <div className="commitments-layout">
          <section
            ref={headingRef}
            tabIndex={-1}
            aria-label="Recorrentes cadastrados"
            className="commitments-main"
          >
            <ul className="commitment-list">
              {commitments.data.map((commitment) => {
                const status = statusOf(commitment)
                return (
                  <li
                    key={commitment.id}
                    className={`commitment-row${commitment.active ? '' : ' commitment-row-inactive'}`}
                  >
                    <h3 className="commitment-description">{commitment.description}</h3>
                    <div className="commitment-side">
                      <Money
                        value={
                          commitment.category.type === 'INCOME'
                            ? commitment.amount
                            : -commitment.amount
                        }
                        currency={commitment.currency}
                        signed={commitment.category.type === 'INCOME'}
                      />
                      <span className="commitment-next">
                        {commitment.nextDueDate
                          ? `Próximo: ${formatDate(commitment.nextDueDate)}`
                          : 'Sem próxima ocorrência'}
                      </span>
                    </div>
                    <div className="commitment-details">
                      <span className="commitment-meta">
                        <span className="badge badge-neutral">{commitment.category.name}</span>
                        <span>
                          {CADENCE_LABELS[commitment.cadence]}
                          {commitment.cadence === 'MONTHLY' && ` · dia ${commitment.dueDay}`}
                        </span>
                        {commitment.executionMode === 'AUTOMATIC' && (
                          <span className="badge badge-positive">Automático</span>
                        )}
                        {status && (
                          <span className={`badge ${status.className}`}>{status.label}</span>
                        )}
                      </span>
                      <p className="commitment-destination">{destinationLabel(commitment)}</p>
                      {commitment.legacyProjectionOnly && (
                        <div className="commitment-notice">
                          <AlertTriangle size={16} aria-hidden="true" />
                          <p>Só planejamento: criado antes dos cartões, nada é lançado no crédito.</p>
                          <button
                            type="button"
                            className="btn btn-secondary btn-small commitment-legacy-action"
                            title="Criado antes da automação com pagamento no crédito: continua apenas como planejamento até você escolher um cartão de destino."
                            onClick={() => setMapping(commitment)}
                          >
                            Crédito legado — migrar para cartão
                          </button>
                        </div>
                      )}
                      {commitment.failedOccurrences > 0 && (
                        <div className="commitment-notice commitment-notice-failed">
                          <AlertOctagon size={16} aria-hidden="true" />
                          <p>
                            {commitment.failedOccurrences}{' '}
                            {commitment.failedOccurrences === 1
                              ? 'ocorrência falhou'
                              : 'ocorrências falharam'}
                            . Abra as ocorrências, corrija a causa e repita a execução.
                          </p>
                          <button
                            type="button"
                            className="btn btn-secondary btn-small"
                            aria-label={`Ver falhas de ${commitment.description}`}
                            onClick={() => setInspecting(commitment)}
                          >
                            Ver falhas
                          </button>
                        </div>
                      )}
                      {activeMutation.isError &&
                        activeMutation.variables?.id === commitment.id && (
                          <div role="alert" className="field-error">
                            {errorMessage(activeMutation.error)}
                          </div>
                        )}
                      {deleteMutation.isError &&
                        !deleteFailedHere &&
                        deleteMutation.variables === commitment.id && (
                          <div role="alert" className="field-error">
                            {errorMessage(deleteMutation.error)}
                          </div>
                        )}
                    </div>
                    <div className="commitment-actions">
                      <button
                        type="button"
                        className="btn btn-secondary commitment-primary-action"
                        onClick={() => setInspecting(commitment)}
                        aria-label={`Ocorrências de ${commitment.description}`}
                      >
                        <History size={16} aria-hidden="true" />
                        Ocorrências
                      </button>
                      <ActionMenu
                        label={`Ações de ${commitment.description}`}
                        trigger={
                          <button
                            type="button"
                            className="btn btn-ghost commitment-menu-trigger"
                            aria-label={`Mais ações de ${commitment.description}`}
                          >
                            Mais ações
                            <ChevronDown
                              size={16}
                              aria-hidden="true"
                              className="commitment-menu-chevron"
                            />
                          </button>
                        }
                        items={[
                          {
                            label: commitment.active ? 'Pausar' : 'Retomar',
                            icon: commitment.active ? (
                              <Pause size={16} aria-hidden="true" />
                            ) : (
                              <Play size={16} aria-hidden="true" />
                            ),
                            // Pause/resume in flight anywhere on the page: the item waits.
                            disabled: activeMutation.isPending,
                            onSelect: () =>
                              activeMutation.mutate({
                                id: commitment.id,
                                active: !commitment.active,
                              }),
                          },
                          {
                            label: 'Editar',
                            icon: <Pencil size={16} aria-hidden="true" />,
                            onSelect: () => openEdit(commitment),
                          },
                          {
                            label: 'Excluir',
                            icon: <Trash2 size={16} aria-hidden="true" />,
                            danger: true,
                            divided: true,
                            onSelect: () => openDelete(commitment),
                          },
                        ]}
                      />
                    </div>
                  </li>
                )
              })}
            </ul>
          </section>

          <aside className="commitments-upcoming" aria-label="Próximos vencimentos">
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
                <UpcomingList items={upcoming.data.items} />
                <CurrencyTotal label="Total projetado" totals={upcoming.data.totals} />
              </>
            )}
          </aside>
        </div>
        </>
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
        <div className="commitment-sheet">
        <p className="commitment-delete-note">
          {`Excluir "${deleting?.description}"? Recorrentes com histórico executado devem ser pausados ou encerrados.`}
        </p>
        {deleteMutation.isError && deleteFailedHere && (
          <div role="alert" className="field-error commitment-delete-error">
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
        </div>
      </Dialog>
    </>
  )
}
