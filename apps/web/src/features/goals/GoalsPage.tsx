import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Plus, Pencil, Trash2, PiggyBank, CheckCircle2, Archive } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import Money from '../../components/Money'
import Dialog from '../../components/Dialog'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { EmptyState, ErrorState, LoadingCards, errorMessage } from '../../components/states'
import { formatDate, formatPercent } from '../../lib/format'
import { todayIso } from '../../lib/month'
import {
  currencyFractionDigits,
  currencyOptions,
  isCurrencyCode,
  parseMoneyInput,
  type CurrencyCode,
} from '../../lib/money'
import { useOptionalVault } from '../../offline/VaultProvider'
import { localId, projectList } from '../../offline/outbox/projection'
import { UNSUPPORTED_OFFLINE_MESSAGE } from '../../offline/outbox/useOutbox'
import { useBaseCurrency } from '../commitments/api'
import PendingBadge, { StaleTotalsWarning } from '../offline-sync/PendingBadge'
import { useContributeToGoal, useCreateGoal, useDeleteGoal, useGoals, useUpdateGoal } from './api'
import { brToIso, isoToBr, maskDate, untilTargetDate } from './goal-dates'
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

/**
 * A goal as the page shows it. A goal that only exists in the offline queue has
 * no server currency yet and, with no cached settings either, none is invented:
 * `null` is a state the screen renders explicitly.
 */
type GoalRow = Omit<Goal, 'currency' | 'percentAchieved'> & {
  currency: CurrencyCode | null
  /** The server's figure; null while a queued change waits to be applied. */
  percentAchieved: number | null
}

const plainAmount = new Intl.NumberFormat('pt-BR', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
})

/** An amount in its own currency, or a bare number while the currency is unknown. */
function GoalAmount({ value, currency }: { value: number; currency: CurrencyCode | null }) {
  return currency ? (
    <Money value={value} currency={currency} />
  ) : (
    <span className="money">{plainAmount.format(value)}</span>
  )
}

/** The groups the page is written in, in reading order. */
const GOAL_GROUPS: Array<{ status: Goal['status']; title: string }> = [
  { status: 'IN_PROGRESS', title: 'Em andamento' },
  { status: 'COMPLETED', title: 'Concluídas' },
  { status: 'ARCHIVED', title: 'Arquivadas' },
]

/** The amount as it is typed: the currency's own fraction digits, with a comma. */
function amountInputValue(value: number, currency: CurrencyCode): string {
  return value.toFixed(currencyFractionDigits(currency)).replace('.', ',')
}

/**
 * Whether a refused amount was refused only because yen has no centavos: a
 * readable number that parseMoneyInput turned down for a zero-decimal currency.
 */
function isYenCentavos(raw: string, currency: CurrencyCode): boolean {
  return (
    currencyFractionDigits(currency) === 0 && parseMoneyInput(raw, currencyOptions[0].code) !== null
  )
}

const YEN_CENTAVOS_MESSAGE = 'O iene não tem centavos: informe um valor inteiro.'

export default function GoalsPage() {
  const queryClient = useQueryClient()
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<GoalRow | null>(null)
  const [deleting, setDeleting] = useState<GoalRow | null>(null)
  const [contributing, setContributing] = useState<GoalRow | null>(null)
  const [contribution, setContribution] = useState('')
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [formError, setFormError] = useState<string | null>(null)
  const [contributionError, setContributionError] = useState<string | null>(null)

  const goals = useGoals()
  const createMutation = useCreateGoal()
  const updateMutation = useUpdateGoal()
  const contributeMutation = useContributeToGoal()
  const deleteMutation = useDeleteGoal()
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
    ? (editing.currency ?? fallbackCurrency)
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
      target: amountInputValue(goal.targetAmount, goal.currency ?? fallbackCurrency),
      current: amountInputValue(goal.currentAmount, goal.currency ?? fallbackCurrency),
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

  // Opening or closing the confirmation forgets the last outcome, but never of a
  // delete still on its way: reset() would detach from it, dropping its mutate()
  // callbacks and hiding its error.
  function openDelete(goal: GoalRow) {
    if (!deleteMutation.isPending) deleteMutation.reset()
    setDeleting(goal)
  }

  function closeDelete() {
    if (!deleteMutation.isPending) deleteMutation.reset()
    setDeleting(null)
  }

  // One mutation serves every goal: its error belongs to the goal it was sent
  // for, and is shown on that row when the confirmation is no longer open.
  const deleteFailedHere = deleteMutation.variables?.id === deleting?.id

  function handleDelete() {
    if (!deleting) {
      return
    }
    // The mutation only reads id, version and name, none of which depend on the
    // currency a queued goal is still waiting to receive. The dialog stays open
    // on a refusal so the reason is read next to the button that caused it.
    deleteMutation.mutate(deleting as Goal, {
      onSuccess: (_data, sent) =>
        setDeleting((current) => (current?.id === sent.id ? null : current)),
    })
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const target = parseMoneyInput(form.target, formCurrency)
    const current = form.current ? parseMoneyInput(form.current, formCurrency) : 0
    if (!form.name.trim()) {
      setFormError('Informe o nome da meta.')
      return
    }
    if (target === null || target <= 0) {
      setFormError(
        target === null && isYenCentavos(form.target, formCurrency)
          ? YEN_CENTAVOS_MESSAGE
          : 'Informe um valor alvo maior que zero.',
      )
      return
    }
    if (current === null) {
      setFormError(
        isYenCentavos(form.current, formCurrency)
          ? YEN_CENTAVOS_MESSAGE
          : 'Informe um valor válido.',
      )
      return
    }
    if (current < 0) {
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
      targetAmount: target,
      currentAmount: current,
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
    const amount = parseMoneyInput(contribution, contributionCurrency)
    if (amount === null || amount === 0) {
      setContributionError(
        amount === null && isYenCentavos(contribution, contributionCurrency)
          ? YEN_CENTAVOS_MESSAGE
          : 'Informe um valor diferente de zero (negativo para retirar).',
      )
      return
    }
    setContributionError(null)
    contributeMutation.mutate(
      { id: contributing.id, amount },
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
   * offline takes the user's cached base currency (FIN3-D8), read from the
   * persisted settings without a request; with neither, it stays null.
   */
  const cachedSettings = queryClient.getQueryData<{ baseCurrency?: unknown }>(['settings'])
  const cachedBaseCurrency = isCurrencyCode(cachedSettings?.baseCurrency)
    ? cachedSettings.baseCurrency
    : null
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
        // A queued create keeps the currency the user picked for it.
        currency: base ? base.currency : isCurrencyCode(payload.currency) ? payload.currency : cachedBaseCurrency,
        targetAmount,
        currentAmount,
        remainingAmount,
        percentAchieved: null,
        targetDate: payload.targetDate ?? base?.targetDate ?? null,
        status: archived ? ('ARCHIVED' as const) : ('IN_PROGRESS' as const),
        suggestedMonthlyContribution: null,
        version: base?.version ?? 0,
      }
    },
  )

  const today = todayIso()
  const inProgress = rows.filter(({ item }) => item.status === 'IN_PROGRESS')
  const activeCount = inProgress.length
  // The goal with the highest returned percentage; a plain pick, no arithmetic.
  // A goal with no percentage from the server (still queued) is not a candidate.
  const closest = inProgress.reduce<(GoalRow & { percentAchieved: number }) | null>(
    (best, { item }) =>
      item.percentAchieved !== null && (best === null || item.percentAchieved > best.percentAchieved)
        ? { ...item, percentAchieved: item.percentAchieved }
        : best,
    null,
  )

  return (
    <>
      <PageHeader
        title="Metas de poupança"
        description="Acompanhe reservas e objetivos de compra com progresso real."
        actions={
          <button type="button" className="btn btn-primary" onClick={openCreate}>
            <Plus size={16} aria-hidden="true" />
            Nova meta
          </button>
        }
      />

      {goals.isPending ? (
        <LoadingCards variant="rows" count={4} />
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
          <section className="goal-summary enter" aria-label="Resumo das metas">
            <p className="goal-summary-lead">
              {activeCount === 0
                ? 'Nenhuma meta em andamento'
                : `${activeCount} ${activeCount === 1 ? 'meta em andamento' : 'metas em andamento'}`}
            </p>
            {closest && closest.percentAchieved > 0 && (
              <p className="goal-summary-sentence">
                Mais perto de concluir: <strong>{closest.name}</strong>, com{' '}
                {formatPercent(closest.percentAchieved)} alcançado.
              </p>
            )}
          </section>

          {GOAL_GROUPS.map((group) => {
            const groupRows = rows.filter(({ item }) => item.status === group.status)
            if (groupRows.length === 0) {
              return null
            }
            return (
              <section
                key={group.status}
                className="goal-section"
                aria-labelledby={`goal-group-${group.status}`}
              >
                <h2 id={`goal-group-${group.status}`} className="goal-section-title">
                  {group.title}
                </h2>
                <ul className="goal-list">
                  {groupRows.map(({ item: goal, pending }) => {
                    // Presentation only: the bar is the returned percent, held inside the
                    // track. With no percent from the server there is no bar to draw.
                    const percent = goal.percentAchieved
                    const barWidth = percent === null ? null : Math.min(Math.max(percent, 0), 100)
                    // Calendar words for the target date; only while the goal is open.
                    const untilHint =
                      goal.targetDate && goal.status === 'IN_PROGRESS'
                        ? untilTargetDate(goal.targetDate, today)
                        : null
                    return (
                      <li
                        key={goal.id}
                        className={`goal-row${goal.status === 'ARCHIVED' ? ' goal-row-archived' : ''}`}
                      >
                        <div className="goal-head">
                          <h3 className="goal-name">{goal.name}</h3>
                          {pending && <PendingBadge state={pending} />}
                          {!pending && goal.status === 'COMPLETED' && (
                            <span className="badge badge-positive">
                              <CheckCircle2 size={13} aria-hidden="true" /> Concluída
                            </span>
                          )}
                          {!pending && goal.status === 'ARCHIVED' && (
                            <span className="badge badge-neutral">
                              <Archive size={13} aria-hidden="true" /> Arquivada
                            </span>
                          )}
                        </div>
                        <div className="goal-figures">
                          <p className="goal-amounts">
                            <span className="goal-current">
                              <GoalAmount value={goal.currentAmount} currency={goal.currency} />
                            </span>{' '}
                            <span className="goal-target">
                              de <GoalAmount value={goal.targetAmount} currency={goal.currency} />
                            </span>
                          </p>
                          <p className="goal-percent">
                            {percent === null ? (
                              'Percentual depois de sincronizar'
                            ) : (
                              <>
                                <strong>{formatPercent(percent)}</strong>
                                <span className="goal-percent-word"> alcançado</span>
                              </>
                            )}
                          </p>
                        </div>
                        {/* An image whose name states the value, like the budget bars. */}
                        {barWidth === null ? (
                          <div
                            className="goal-track goal-track-unknown"
                            role="img"
                            aria-label={`${goal.name}: percentual indisponível`}
                          />
                        ) : (
                          <div
                            className="goal-track"
                            role="img"
                            aria-label={`${goal.name}: ${formatPercent(percent)} da meta`}
                          >
                            <div className="goal-fill" style={{ width: `${barWidth}%` }} />
                          </div>
                        )}
                        {(goal.status !== 'COMPLETED' || goal.targetDate) && (
                          <div className="goal-meta">
                            {goal.status !== 'COMPLETED' && (
                              <span>
                                Faltam{' '}
                                <GoalAmount value={goal.remainingAmount} currency={goal.currency} />
                              </span>
                            )}
                            {goal.targetDate && (
                              <span className="goal-when">
                                Data alvo: {formatDate(goal.targetDate)}
                                {untilHint && <> · {untilHint}</>}
                              </span>
                            )}
                          </div>
                        )}
                        {goal.suggestedMonthlyContribution !== null && (
                          <p className="goal-suggest">
                            Guarde{' '}
                            <GoalAmount
                              value={goal.suggestedMonthlyContribution}
                              currency={goal.currency}
                            />
                            /mês
                          </p>
                        )}
                        {goal.currency === null && (
                          <p className="goal-details">Moeda definida ao sincronizar.</p>
                        )}
                        {deleteMutation.isError &&
                          !deleteFailedHere &&
                          deleteMutation.variables.id === goal.id && (
                            <div role="alert" className="field-error">
                              {errorMessage(deleteMutation.error)}
                            </div>
                          )}
                        <div className="goal-actions">
                          {/* A contribution is a delta against the balance at the
                              moment it runs, so it cannot be replayed from a queue.
                              Once the goal is no longer in progress it steps back to a
                              ghost button: still there, no longer the page's loudest. */}
                          <button
                            type="button"
                            className={`btn goal-contribute ${
                              goal.status === 'IN_PROGRESS' ? 'btn-secondary' : 'btn-ghost'
                            }`}
                            data-offline-blocked="true"
                            // A goal that only exists in the queue has no server id to
                            // contribute against, so the control stays out of reach until
                            // the creation has actually been applied.
                            disabled={goal.id < 0}
                            aria-label={`Registrar aporte em ${goal.name}`}
                            title={goal.id < 0 ? UNSUPPORTED_OFFLINE_MESSAGE : undefined}
                            onClick={() => openContribute(goal)}
                          >
                            <PiggyBank size={16} aria-hidden="true" />
                            <span className="goal-contribute-label">Registrar aporte</span>
                          </button>
                          <span className="goal-icon-actions">
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              onClick={() => openEdit(goal)}
                              aria-label={`Editar ${goal.name}`}
                            >
                              <Pencil size={16} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className="btn btn-ghost btn-icon"
                              onClick={() => openDelete(goal)}
                              aria-label={`Excluir ${goal.name}`}
                            >
                              <Trash2 size={16} aria-hidden="true" />
                            </button>
                          </span>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </section>
            )
          })}
        </>
      ) : null}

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
      <Dialog open={deleting !== null} title="Excluir meta" onClose={closeDelete}>
        <p className="goal-dialog goal-dialog-text">
          {`Excluir a meta "${deleting?.name}"? O histórico de progresso será perdido.`}
        </p>
        {deleteMutation.isError && deleteFailedHere && (
          <div role="alert" className="field-error goal-dialog-text">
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
