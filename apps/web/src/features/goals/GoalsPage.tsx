import { useState, type FormEvent } from 'react'
import { Plus } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import Dialog from '../../components/Dialog'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { EmptyState, ErrorState, errorMessage } from '../../components/states'
import useRecordConfirmation from '../../components/useRecordConfirmation'
import { formatPercent } from '../../lib/format'
import { todayIso } from '../../lib/month'
import {
  currencyFractionDigits,
  currencyOptions,
  isCurrencyCode,
  moneyInputText,
  isBlankAmount,
  readMoneyInput,
  type MoneyReading,
  type CurrencyCode,
} from '../../lib/money'
import { useOptionalVault } from '../../offline/VaultProvider'
import { localId, projectList } from '../../offline/outbox/projection'
import { useBaseCurrency } from '../commitments/api'
import { StaleTotalsWarning } from '../offline-sync/PendingBadge'
import { queuedCurrency } from '../offline-sync/queuedCurrency'
import { useContributeToGoal, useCreateGoal, useDeleteGoal, useGoals, useUpdateGoal } from './api'
import GoalPanel, { type GoalRow } from './GoalPanel'
import GoalsLoading from './GoalsLoading'
import { brToIso, compareTargetDates, isoToBr, maskDate } from './goal-dates'
import type { Goal, GoalRequest } from './types'
import './goals.css'

interface FormState {
  name: string
  target: string
  current: string
  targetDate: string
  archived: boolean
}

const EMPTY_FORM: FormState = {
  name: '',
  target: '',
  current: '',
  targetDate: '',
  archived: false,
}

/** The groups the page is written in, in reading order. */
const GOAL_GROUPS: Array<{ status: Goal['status']; title: string }> = [
  { status: 'IN_PROGRESS', title: 'Em andamento' },
  { status: 'COMPLETED', title: 'Concluídas' },
  { status: 'ARCHIVED', title: 'Arquivadas' },
]

export default function GoalsPage() {
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<GoalRow | null>(null)
  const [contributing, setContributing] = useState<GoalRow | null>(null)
  const [contribution, setContribution] = useState('')
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [formError, setFormError] = useState<string | null>(null)
  const [contributionError, setContributionError] = useState<string | null>(null)

  const goals = useGoals()
  const createMutation = useCreateGoal()
  const updateMutation = useUpdateGoal()
  const contributeMutation = useContributeToGoal()
  // The mutation only reads id, version and name, not the percentage a queued
  // row is still waiting to receive.
  const deletion = useRecordConfirmation({
    mutation: useDeleteGoal(),
    idOf: (goal: GoalRow) => goal.id,
    variablesOf: (goal: GoalRow) => goal as Goal,
  })
  const deleting = deletion.record
  const settings = useBaseCurrency()
  // A new goal names its own currency; null = still following the base.
  const [currencyChoice, setCurrencyChoice] = useState<CurrencyCode | null>(null)

  // The user's own choice, else the base currency; undefined while /settings is
  // pending or failed. Only this is ever sent: the API defaults to the base itself.
  const settingsBase = isCurrencyCode(settings.data?.baseCurrency)
    ? settings.data.baseCurrency
    : undefined
  const resolvedCurrency: CurrencyCode | undefined = currencyChoice ?? settingsBase
  // Display-only fallback (labels, placeholder, parsing) while the currency is unknown.
  const fallbackCurrency: CurrencyCode = currencyOptions[0].code
  // Who owns the currency of the form: the goal when editing (it never changes),
  // otherwise the user's choice (base currency by default).
  const formCurrency: CurrencyCode = editing
    ? editing.currency
    : (resolvedCurrency ?? fallbackCurrency)
  const formNoCents = currencyFractionDigits(formCurrency) === 0
  const contributionCurrency: CurrencyCode = contributing?.currency ?? fallbackCurrency
  const contributionNoCents = currencyFractionDigits(contributionCurrency) === 0

  function openCreate() {
    setEditing(null)
    setCurrencyChoice(null)
    setForm(EMPTY_FORM)
    setFormError(null)
    createMutation.reset()
    updateMutation.reset()
    setFormOpen(true)
  }

  function openEdit(goal: GoalRow) {
    setEditing(goal)
    setForm({
      name: goal.name,
      target: moneyInputText(goal.targetAmount, goal.currency),
      current: moneyInputText(goal.currentAmount, goal.currency),
      targetDate: isoToBr(goal.targetDate),
      archived: goal.status === 'ARCHIVED',
    })
    setFormError(null)
    createMutation.reset()
    updateMutation.reset()
    setFormOpen(true)
  }

  function openContribute(goal: GoalRow) {
    setContributing(goal)
    setContribution('')
    setContributionError(null)
    contributeMutation.reset()
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const invalidTarget = 'Informe um valor alvo maior que zero.'
    const target: MoneyReading = isBlankAmount(form.target)
      ? { error: invalidTarget }
      : readMoneyInput(form.target, formCurrency)
    // Nothing saved yet is a fair answer to an unfilled current amount.
    const current: MoneyReading = isBlankAmount(form.current)
      ? { value: 0 }
      : readMoneyInput(form.current, formCurrency)
    if (!form.name.trim()) {
      setFormError('Informe o nome da meta.')
      return
    }
    if (target.error !== undefined || target.value <= 0) {
      setFormError(target.error ?? invalidTarget)
      return
    }
    if (current.error !== undefined) {
      setFormError(current.error)
      return
    }
    if (current.value < 0) {
      setFormError('O valor atual não pode ser negativo.')
      return
    }
    // The field is typed as dd/mm/aaaa; the API gets yyyy-MM-dd.
    const targetDate = form.targetDate.trim() ? brToIso(form.targetDate) : null
    if (form.targetDate.trim() && targetDate === null) {
      setFormError('Informe a data alvo como dia/mês/ano, por exemplo 15/06/2028.')
      return
    }
    setFormError(null)
    const request: GoalRequest = {
      name: form.name.trim(),
      // A goal keeps its currency for life: only a create names one.
      ...(!editing && resolvedCurrency ? { currency: resolvedCurrency } : {}),
      targetAmount: target.value,
      currentAmount: current.value,
      targetDate,
      archived: form.archived,
    }
    const onSuccess = () => setFormOpen(false)
    if (editing) {
      updateMutation.mutate({ id: editing.id, request, version: editing.version }, { onSuccess })
    } else {
      createMutation.mutate(request, { onSuccess })
    }
  }

  function handleContribute(event: FormEvent) {
    event.preventDefault()
    if (!contributing) {
      return
    }
    const invalid = 'Informe um valor diferente de zero (negativo para retirar).'
    const amount: MoneyReading = isBlankAmount(contribution)
      ? { error: invalid }
      : readMoneyInput(contribution, contributionCurrency)
    if (amount.error !== undefined || amount.value === 0) {
      setContributionError(amount.error ?? invalid)
      return
    }
    setContributionError(null)
    contributeMutation.mutate(
      { id: contributing.id, amount: amount.value },
      { onSuccess: () => setContributing(null) },
    )
  }

  const busy = createMutation.isPending || updateMutation.isPending
  const submitError = editing ? updateMutation.error : createMutation.error
  const vault = useOptionalVault()

  /**
   * The server's goals with the queue laid over them.
   *
   * Remaining is recomputed here from the two numbers the user just typed into
   * the form — not from any other financial record. The percentage is not: it
   * is the server's figure, so a queued row says it is unavailable until the
   * queue drains instead of drawing one of its own. The suggested monthly
   * contribution is dropped too: it depends on server-side date rules, and
   * inventing it locally would put a number on screen the server never agreed to.
   *
   * Currency: a row with a server base keeps the base's own. A goal created
   * offline is in the one its queued entry names (see `queuedCurrency`).
   */
  const rows = projectList<GoalRow>(
    goals.data ?? [],
    vault?.entries ?? [],
    'GOAL',
    (base, entry) => {
      if (entry.operation === 'DELETE') return base
      const payload = entry.payload as Partial<GoalRequest>
      const targetAmount = Number(payload.targetAmount ?? base?.targetAmount ?? 0)
      const currentAmount = Number(payload.currentAmount ?? base?.currentAmount ?? 0)
      const remainingAmount = Math.max(targetAmount - currentAmount, 0)
      const archived = payload.archived ?? base?.status === 'ARCHIVED'
      return {
        id: base?.id ?? localId(entry.clientResourceId),
        name: String(payload.name ?? base?.name ?? entry.label),
        currency: base ? base.currency : queuedCurrency(entry),
        targetAmount,
        currentAmount,
        remainingAmount,
        percentAchieved: null,
        // The payload is the whole record: a date it does not carry was cleared.
        // (An absent current amount or archive flag, the server keeps.)
        targetDate: payload.targetDate ?? null,
        status: archived ? ('ARCHIVED' as const) : ('IN_PROGRESS' as const),
        suggestedMonthlyContribution: null,
        version: base?.version ?? 0,
      }
    },
    vault?.mappings,
  )

  const today = todayIso()
  const inProgress = rows.filter(({ item }) => item.status === 'IN_PROGRESS')
  const activeCount = inProgress.length
  // The groups that have something to show. Only the open goals are reordered:
  // the date that comes first is the one that asks for money first.
  const groups = GOAL_GROUPS.map((group) => {
    const groupRows = rows.filter(({ item }) => item.status === group.status)
    if (group.status === 'IN_PROGRESS') {
      groupRows.sort((a, b) => compareTargetDates(a.item.targetDate, b.item.targetDate))
    }
    return { ...group, rows: groupRows }
  }).filter((group) => group.rows.length > 0)
  // The goal with the highest returned percentage; a plain pick, no arithmetic.
  // A goal with no percentage from the server (still queued) is not a candidate.
  const closest = inProgress.reduce<(GoalRow & { percentAchieved: number }) | null>(
    (best, { item }) =>
      item.percentAchieved !== null && (best === null || item.percentAchieved > best.percentAchieved)
        ? { ...item, percentAchieved: item.percentAchieved }
        : best,
    null,
  )

  // The first open goal is the one that needs money first. A goal that only
  // exists in the queue cannot take a contribution yet, so it does not lead.
  const first = inProgress.length > 0 ? groups[0].rows[0].item : null
  const leadId = first && first.id >= 0 ? first.id : null

  return (
    <>
      <PageHeader
        title="Metas de poupança"
        description="Acompanhe reservas e objetivos de compra com progresso real."
        actions={
          // One primary action: it gives way to the contribution that comes first.
          <button
            type="button"
            className={`btn ${goals.isPending || leadId !== null ? 'btn-secondary' : 'btn-primary'}`}
            onClick={openCreate}
          >
            <Plus size={16} aria-hidden="true" />
            Nova meta
          </button>
        }
      />

      {/* Every state sits in the wall, so the title row keeps the same edges. */}
      <div className="goal-wall">
        {goals.isPending ? (
          <GoalsLoading />
        ) : goals.isError ? (
          <ErrorState error={goals.error} onRetry={() => goals.refetch()} />
        ) : goals.data && rows.length === 0 ? (
          <EmptyState
            title="Nenhuma meta criada"
            description="Crie metas como reserva de emergência ou uma viagem e registre aportes ao longo do tempo."
            action={
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={16} aria-hidden="true" />
                Nova meta
              </button>
            }
          />
        ) : goals.data ? (
          <>
            {/* Progress is the server's currentAmount measured against a target
                that may itself be waiting in the queue, so the percentage belongs
                to neither state until the queue drains. */}
            <StaleTotalsWarning pendingCount={vault?.counts.total ?? 0} />
            {/* The title of the open goals shares its line with the summary, so
                the wall starts high enough for two rows of panels. With none
                open the summary has the line to itself. */}
            <div className="goal-bar">
              {activeCount > 0 && (
                <h2 id={`goal-group-${groups[0].status}`} className="goal-section-title">
                  {groups[0].title}
                </h2>
              )}
              <section className="goal-summary" aria-label="Resumo das metas">
                <p className="goal-summary-lead">
                  {activeCount === 0
                    ? 'Nenhuma meta em andamento'
                    : activeCount === 1
                      ? '1 meta'
                      : `${activeCount} metas, em ordem de data alvo`}
                </p>
                {closest && closest.percentAchieved > 0 && (
                  <p className="goal-summary-sentence">
                    Mais perto de concluir: <strong>{closest.name}</strong>, com{' '}
                    {formatPercent(closest.percentAchieved)} alcançado.
                  </p>
                )}
              </section>
            </div>

            {groups.map((group) => (
              <section
                key={group.status}
                className="goal-section"
                aria-labelledby={`goal-group-${group.status}`}
              >
                {group.status !== 'IN_PROGRESS' && (
                  <h2 id={`goal-group-${group.status}`} className="goal-section-title">
                    {group.title}
                  </h2>
                )}
                <ul className="goal-list">
                  {group.rows.map(({ item: goal, pending }) => (
                    <GoalPanel
                      key={goal.id}
                      goal={goal}
                      lead={goal.id === leadId}
                      pending={pending}
                      today={today}
                      refusals={deletion.lateRefusals.filter((refusal) => refusal.id === goal.id)}
                      onContribute={() => openContribute(goal)}
                      onEdit={() => openEdit(goal)}
                      onDelete={() => deletion.open(goal)}
                    />
                  ))}
                </ul>
              </section>
            ))}
          </>
        ) : null}
      </div>

      <Dialog
        open={formOpen}
        title={editing ? 'Editar meta' : 'Nova meta'}
        onClose={() => setFormOpen(false)}
      >
        <form onSubmit={handleSubmit} noValidate className="goal-dialog">
          <div className="form-grid">
            <FormField label="Nome da meta">
              <input
                className="input"
                maxLength={100}
                value={form.name}
                onChange={(event) => setForm((state) => ({ ...state, name: event.target.value }))}
              />
            </FormField>
            {!editing && (
              <FormField label="Moeda">
                <select
                  className="select"
                  value={formCurrency}
                  onChange={(event) => {
                    if (isCurrencyCode(event.target.value)) {
                      setCurrencyChoice(event.target.value)
                    }
                  }}
                >
                  {currencyOptions.map((option) => (
                    <option key={option.code} value={option.code}>
                      {option.label}
                    </option>
                  ))}
                </select>
              </FormField>
            )}
            <FormField label={`Valor alvo (${formCurrency})`}>
              <input
                className="input"
                inputMode={formNoCents ? 'numeric' : 'decimal'}
                placeholder={formNoCents ? '0' : '0,00'}
                value={form.target}
                onChange={(event) => setForm((state) => ({ ...state, target: event.target.value }))}
              />
            </FormField>
            <FormField
              label={`Valor atual (${formCurrency})`}
              hint="Quanto já foi reservado até agora."
            >
              <input
                className="input"
                inputMode={formNoCents ? 'numeric' : 'decimal'}
                placeholder={formNoCents ? '0' : '0,00'}
                value={form.current}
                onChange={(event) =>
                  setForm((state) => ({ ...state, current: event.target.value }))
                }
              />
            </FormField>
            {/* Typed as dd/mm/aaaa: the native date input follows the browser's own
                language, which is not always the one this page is written in. */}
            <FormField label="Data alvo (opcional)" hint="Dia, mês e ano: dd/mm/aaaa.">
              <input
                className="input"
                type="text"
                inputMode="numeric"
                autoComplete="off"
                placeholder="dd/mm/aaaa"
                maxLength={10}
                value={form.targetDate}
                onChange={(event) =>
                  setForm((state) => ({ ...state, targetDate: maskDate(event.target.value) }))
                }
              />
            </FormField>
            {editing && (
              <label className="goal-archive-toggle">
                <input
                  type="checkbox"
                  checked={form.archived}
                  onChange={(event) =>
                    setForm((state) => ({ ...state, archived: event.target.checked }))
                  }
                />
                Arquivar meta
              </label>
            )}
            {(formError || submitError) && (
              <div role="alert" className="field-error">
                {formError ?? errorMessage(submitError)}
              </div>
            )}
            <FormActions
              busy={busy}
              submitLabel={editing ? 'Salvar' : 'Criar meta'}
              onCancel={() => setFormOpen(false)}
            />
          </div>
        </form>
      </Dialog>

      <Dialog
        open={contributing !== null}
        title={`Registrar aporte — ${contributing?.name ?? ''}`}
        onClose={() => setContributing(null)}
      >
        <form onSubmit={handleContribute} noValidate className="goal-dialog">
          <div className="form-grid">
            <FormField
              label={`Valor do aporte (${contributionCurrency})`}
              hint="Use um valor negativo para registrar uma retirada."
            >
              <input
                className="input"
                inputMode={contributionNoCents ? 'numeric' : 'decimal'}
                placeholder={contributionNoCents ? '0' : '0,00'}
                value={contribution}
                onChange={(event) => setContribution(event.target.value)}
              />
            </FormField>
            {(contributionError || contributeMutation.error) && (
              <div role="alert" className="field-error">
                {contributionError ?? errorMessage(contributeMutation.error)}
              </div>
            )}
            <FormActions
              busy={contributeMutation.isPending}
              submitLabel="Registrar"
              onCancel={() => setContributing(null)}
            />
          </div>
        </form>
      </Dialog>

      {/* Not the shared ConfirmDialog: it has no place for a refusal, and the
          background of a modal dialog is inert, so the reason has to live here. */}
      <Dialog open={deleting !== null} title="Excluir meta" onClose={deletion.close}>
        <p className="goal-dialog goal-dialog-text">
          {`Excluir a meta "${deleting?.name}"? O histórico de progresso será perdido.`}
        </p>
        {deletion.error != null && (
          <div role="alert" className="field-error goal-dialog-text">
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
            onClick={() => deletion.send()}
            disabled={deletion.sending || deletion.blocked}
          >
            {deletion.sending ? 'Aguarde…' : 'Excluir'}
          </button>
        </div>
      </Dialog>
    </>
  )
}
