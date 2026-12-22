import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import {
  Plus,
  Pencil,
  Trash2,
  AlertTriangle,
  AlertOctagon,
  CheckCircle2,
  Clock,
  HelpCircle,
} from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import MonthPicker from '../../components/MonthPicker'
import Money from '../../components/Money'
import Dialog from '../../components/Dialog'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import { EmptyState, ErrorState, LoadingCards, errorMessage } from '../../components/states'
import useRecordConfirmation, {
  placeRefusals,
  type Refusal,
} from '../../components/useRecordConfirmation'
import { currentMonth } from '../../lib/month'
import { formatDate, formatPercent } from '../../lib/format'
import {
  currencyFractionDigits,
  currencyOptions,
  emptyTotals,
  parseMoneyInput,
  type AppliedRate,
  type CurrencyCode,
  type MissingRate,
} from '../../lib/money'
import { useCategories } from '../shared/api'
import { useOptionalVault } from '../../offline/VaultProvider'
import { localId, projectList } from '../../offline/outbox/projection'
import PendingBadge, { StaleTotalsWarning } from '../offline-sync/PendingBadge'
import { useBudgets, useCreateBudget, useDeleteBudget, useUpdateBudget } from './api'
import BudgetGauge, { BudgetGaugeUnknown } from './BudgetGauge'
import type { Budget, BudgetStatus, BudgetSummary } from './types'
import './budgets.css'

/**
 * One row per status the API can send. The tone of a row (badge, icon, fill of
 * the track) is read from here and never from a threshold: the WARNING limit is
 * the user's own setting and lives on the server. A new status is a new entry.
 */
const STATUS_META: Record<
  BudgetStatus,
  { label: string; badge: string; icon: typeof CheckCircle2 }
> = {
  HEALTHY: { label: 'Saudável', badge: 'badge-positive', icon: CheckCircle2 },
  WARNING: { label: 'Perto do limite', badge: 'badge-warning', icon: AlertTriangle },
  EXCEEDED: { label: 'Estourado', badge: 'badge-negative', icon: AlertOctagon },
  INCOMPLETE: { label: 'Consumo incompleto', badge: 'badge-warning', icon: HelpCircle },
  RATE_STALE: { label: 'Cotação antiga', badge: 'badge-warning', icon: Clock },
}

/**
 * Reading order of the list: what needs attention first. The rank is read from
 * the server's `status`; nothing is derived from the amounts. Rows of the same
 * rank keep the order the server sent (Array.prototype.sort is stable).
 */
const ATTENTION_RANK: Record<BudgetStatus, number> = {
  EXCEEDED: 0,
  WARNING: 1,
  INCOMPLETE: 2,
  RATE_STALE: 2,
  HEALTHY: 2,
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}

/** At most this many quotations are spelled out; the rest are counted. */
const MAX_QUOTES_SHOWN = 3

interface BudgetFormState {
  categoryId: string
  limit: string
}

/**
 * The quotations that converted this budget's foreign spending, one per
 * distinct pair, rate and date, oldest first. The server decides every figure;
 * this only lists what it reports. `converted` is absent in an offline cache
 * written before exchange rates, and that renders as no quotation at all.
 */
function conversionQuotes(budget: Budget): AppliedRate[] {
  const distinct = new Map<string, AppliedRate>()
  for (const rate of budget.consumedTotals.converted?.appliedRates ?? []) {
    const key = `${rate.from}|${rate.to}|${rate.rateDate}|${rate.rate}`
    const known = distinct.get(key)
    if (!known || rate.ageDays > known.ageDays) {
      distinct.set(key, rate)
    }
  }
  return [...distinct.values()].sort((a, b) => a.rateDate.localeCompare(b.rateDate))
}

/**
 * Which currencies an INCOMPLETE budget lacks a quotation for. They come from
 * the converted total's gaps: `unconvertedCurrencies` lists every foreign
 * currency present, including the ones that converted fine, so it is only the
 * fallback when the server sent no converted total (an offline cache written
 * before exchange rates).
 */
function missingCurrencies(budget: Budget): CurrencyCode[] {
  const gaps = budget.consumedTotals.converted?.missing ?? []
  if (gaps.length === 0) {
    return budget.consumedTotals.unconvertedCurrencies
  }
  return [...new Set(gaps.map((gap) => gap.from))]
}

/** "1 orçamento tem" / "2 orçamentos têm": the noun and the verb agree with the count. */
function budgetsWith(count: number, one: string, many: string): string {
  return count === 1 ? `1 orçamento ${one}` : `${count} orçamentos ${many}`
}

/** The pairs the server reports as lacking a quotation; none in an offline cache from before exchange rates. */
function missingGaps(budget: Budget): MissingRate[] {
  return budget.consumedTotals.converted?.missing ?? []
}

/** Why the month's remaining total is not shown; never a bare "Indisponível:". */
function unavailableReason(data: BudgetSummary): string {
  const reasons: string[] = []
  if (data.incompleteCount > 0) {
    reasons.push(`${budgetsWith(data.incompleteCount, 'tem', 'têm')} gastos em outra moeda.`)
  }
  const stale = data.staleCount ?? 0
  if (stale > 0) {
    reasons.push(`${budgetsWith(stale, 'usa', 'usam')} cotação antiga.`)
  }
  return reasons.length > 0 ? `Indisponível: ${reasons.join(' ')}` : 'Indisponível.'
}

/** "2026-12-18" as "18/12/2026", read from the string: no Date, no time zone shift. */
function formatIsoDate(iso: string): string {
  const [year, month, day] = iso.split('-')
  return year && month && day ? `${day}/${month}/${year}` : iso
}

/**
 * When the quotation is missing: "em 18/12/2026" for one day, otherwise a range
 * that drops the year of its first date when both fall in the same one.
 */
function missingSpan(gap: MissingRate): string {
  if (gap.fromDate === gap.toDate) {
    return `em ${formatIsoDate(gap.fromDate)}`
  }
  const [fromYear, fromMonth, fromDay] = gap.fromDate.split('-')
  const [toYear] = gap.toDate.split('-')
  return fromYear && fromMonth && fromDay && fromYear === toYear
    ? `de ${fromDay}/${fromMonth} a ${formatIsoDate(gap.toDate)}`
    : `de ${formatIsoDate(gap.fromDate)} a ${formatIsoDate(gap.toDate)}`
}

/** "JPY → BRL em 18/12/2026": the pair and the date a quotation is missing for. */
function missingLabel(gap: MissingRate): string {
  return `${gap.from} → ${gap.to} ${missingSpan(gap)}`
}

/** The pairs missing a quotation, as the server reported them, each said once. */
function distinctMissing(gaps: MissingRate[]): MissingRate[] {
  const distinct = new Map<string, MissingRate>()
  for (const gap of gaps) {
    distinct.set(missingLabel(gap), gap)
  }
  return [...distinct.values()]
}

/** The sentence naming what is missing; empty when the server named nothing. */
function missingSentence(gaps: MissingRate[]): string {
  const distinct = distinctMissing(gaps)
  return distinct.length > 0 ? `Falta cotação de ${distinct.map(missingLabel).join('; ')}.` : ''
}

/** The way out of an incomplete budget: the page where the quotation is registered. */
function RegisterRateLink({ gaps }: { gaps: MissingRate[] }) {
  const pairs = [...new Set(gaps.map((gap) => `${gap.from} para ${gap.to}`))]
  return (
    <Link
      to="/exchange-rates"
      className="budget-rate-link"
      aria-label={pairs.length > 0 ? `Cadastrar cotação de ${pairs.join(', ')}` : undefined}
    >
      Cadastrar cotação
    </Link>
  )
}

/** "5.4321000000" as "5,4321": the stored ten decimals are for the machine. */
function formatRate(rate: string): string {
  return Number(rate).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 6 })
}

/**
 * Why a RATE_STALE budget has figures but no status. The values stay on screen;
 * only the verdict is withheld, so the way out (a newer rate) is stated.
 */
function StaleRateNote({ budget }: { budget: Budget }) {
  const oldest = conversionQuotes(budget)
    .filter((rate) => rate.actionableBlocked)
    .sort((a, b) => b.ageDays - a.ageDays)[0]
  return (
    <p className="budget-incomplete-note" role="note">
      {oldest
        ? `Cotação de ${formatDate(oldest.rateDate)}, ${oldest.ageDays} dias: `
        : 'Cotação antiga: '}
      atualize o câmbio para ver o status do orçamento.
    </p>
  )
}

/** "Convertido a <taxa> de <data>" for foreign spending; nothing when none was converted. */
function ConvertedNote({ budget }: { budget: Budget }) {
  const quotes = conversionQuotes(budget)
  if (quotes.length === 0) {
    return null
  }
  const shown = quotes.slice(0, MAX_QUOTES_SHOWN)
  const hidden = quotes.length - shown.length
  return (
    <p className="budget-incomplete-note" role="note">
      {shown
        .map(
          (rate) =>
            `Convertido a ${formatRate(rate.rate)} de ${formatDate(rate.rateDate)} (${rate.from} para ${rate.to}${
              rate.stale ? `, ${rate.ageDays} dias antes` : ''
            })`,
        )
        .join('; ')}
      {hidden > 0 ? `; e mais ${hidden} cotação(ões)` : ''}.
    </p>
  )
}

/** The amount as it is typed: the currency's own fraction digits, with a comma. */
function amountInputValue(value: number, currency: CurrencyCode): string {
  return value.toFixed(currencyFractionDigits(currency)).replace('.', ',')
}

export default function BudgetsPage() {
  const [month, setMonth] = useState(currentMonth())
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<Budget | null>(null)
  const [form, setForm] = useState<BudgetFormState>({ categoryId: '', limit: '' })
  const [formError, setFormError] = useState<string | null>(null)

  const budgets = useBudgets(month)
  const categories = useCategories('EXPENSE')
  const createMutation = useCreateBudget()
  const updateMutation = useUpdateBudget()
  const deletion = useRecordConfirmation({
    mutation: useDeleteBudget(),
    idOf: (budget: Budget) => budget.id,
    variablesOf: (budget: Budget) => budget,
  })
  const deleting = deletion.record
  const vault = useOptionalVault()

  // A category with a budget already queued offline counts as used: offering it
  // again would queue a second budget for the same month and turn a form the
  // user could have got right into a uniqueness conflict at replay time.
  const usedCategoryIds = new Set([
    ...(budgets.data?.budgets ?? []).map((budget) => budget.category.id),
    ...(vault?.entries ?? [])
      .filter((entry) => entry.resourceType === 'BUDGET' && entry.operation === 'CREATE')
      .map((entry) => (entry.payload as { categoryId?: number }).categoryId)
      .filter((id): id is number => id != null),
  ])
  const availableCategories = (categories.data ?? []).filter(
    (category) =>
      category.active &&
      (!usedCategoryIds.has(category.id) || String(category.id) === form.categoryId),
  )

  function openCreate() {
    setEditing(null)
    setForm({ categoryId: '', limit: '' })
    setFormError(null)
    createMutation.reset()
    updateMutation.reset()
    setFormOpen(true)
  }

  function openEdit(budget: Budget) {
    setEditing(budget)
    setForm({
      categoryId: String(budget.category.id),
      limit: amountInputValue(budget.limitAmount, budget.currency),
    })
    setFormError(null)
    createMutation.reset()
    updateMutation.reset()
    setFormOpen(true)
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const limit = parseMoneyInput(form.limit, limitCurrency)
    if (!form.categoryId) {
      setFormError('Selecione a categoria.')
      return
    }
    if (limit === null) {
      // A readable number that parseMoneyInput refused can only be centavos in yen.
      setFormError(
        noCents && parseMoneyInput(form.limit, currencyOptions[0].code) !== null
          ? 'O iene não tem centavos: informe um valor inteiro.'
          : 'Informe um limite maior que zero.',
      )
      return
    }
    if (limit <= 0) {
      setFormError('Informe um limite maior que zero.')
      return
    }
    setFormError(null)
    const request = { month, categoryId: Number(form.categoryId), limitAmount: limit }
    const categoryName = (categories.data ?? []).find(
      (category) => category.id === request.categoryId,
    )?.name
    const onSuccess = () => setFormOpen(false)
    if (editing) {
      updateMutation.mutate(
        { id: editing.id, request, version: editing.version, categoryName },
        { onSuccess },
      )
    } else {
      createMutation.mutate({ request, categoryName }, { onSuccess })
    }
  }

  const busy = createMutation.isPending || updateMutation.isPending
  const submitError = editing ? updateMutation.error : createMutation.error
  const data = budgets.data
  // The denomination comes from the server summary. Until it is known there is
  // nothing to label a queued row with, and guessing BRL would mislabel it.
  const baseCurrency = data?.baseCurrency
  // A budget is always denominated in the base currency: the edited budget's own,
  // else the summary's. Display-only fallback (label, placeholder, parsing) while
  // it is still unknown; nothing about the currency is ever sent.
  const limitCurrency: CurrencyCode =
    editing?.currency ?? baseCurrency ?? currencyOptions[0].code
  const noCents = currencyFractionDigits(limitCurrency) === 0

  /**
   * The server's budgets with the queue laid over them.
   *
   * Consumption and status are deliberately *not* recomputed for a pending row:
   * they depend on every transaction of the month, which may itself be queued.
   * The row shows the limit the user chose and says the rest is still to come,
   * rather than showing a healthy bar for a category that is already overspent.
   */
  const rows = projectList(
    (data?.budgets ?? []).filter((budget) => budget.month === month),
    vault?.entries ?? [],
    'BUDGET',
    (base, entry) => {
      if (entry.operation === 'DELETE') return base
      const payload = entry.payload as { month?: string; categoryId?: number; limitAmount?: number }
      if (payload.month && payload.month !== month) return null
      const category =
        base?.category
        ?? (categories.data ?? []).find((candidate) => candidate.id === payload.categoryId)
        ?? { id: payload.categoryId ?? 0, name: 'Categoria', type: 'EXPENSE' as const }
      if (!base) {
        if (!baseCurrency) return null
        return {
          id: localId(entry.clientResourceId),
          month: payload.month ?? month,
          category,
          limitAmount: Number(payload.limitAmount ?? 0),
          currency: baseCurrency,
          consumedAmount: 0,
          consumedTotals: emptyTotals(baseCurrency),
          remainingAmount: Number(payload.limitAmount ?? 0),
          percentUsed: 0,
          status: 'HEALTHY' as const,
          version: 0,
        }
      }
      return { ...base, limitAmount: Number(payload.limitAmount ?? base.limitAmount), category }
    },
  )

  // A queued row has no verdict yet, so it never jumps the queue.
  const orderedRows = [...rows].sort(
    (a, b) =>
      (a.pending ? ATTENTION_RANK.HEALTHY : ATTENTION_RANK[a.item.status]) -
      (b.pending ? ATTENTION_RANK.HEALTHY : ATTENTION_RANK[b.item.status]),
  )
  // The empty month offers its one create action in the body; a second, identical
  // button in the header would only repeat it.
  const emptyMonth = !budgets.isPending && !budgets.isError && data !== undefined && rows.length === 0
  // What the month note names: the pairs the server said are missing, collected
  // from the budgets it marked INCOMPLETE. Nothing is worked out from the amounts.
  const incompleteGaps = (data?.budgets ?? [])
    .filter((budget) => budget.status === 'INCOMPLETE')
    .flatMap((budget) => budget.consumedTotals.converted?.missing ?? [])
  const totalOver = data?.totalRemaining != null && data.totalRemaining < 0

  const refusals = placeRefusals(
    deletion.lateRefusals,
    budgets.isSuccess ? orderedRows.map((row) => row.item.id) : [],
  )
  const refusalNote = ({ id, record, error }: Refusal<Budget>) => (
    <div key={id} role="alert" className="field-error budget-refusal">
      Não foi possível excluir o orçamento de “{record.category.name}”: {errorMessage(error)}
    </div>
  )

  return (
    <>
      <PageHeader
        title="Orçamentos"
        description="Defina limites mensais por categoria e acompanhe o consumo real."
        actions={
          <>
            <MonthPicker month={month} onChange={setMonth} />
            {!emptyMonth && (
              <button type="button" className="btn btn-primary" onClick={openCreate}>
                <Plus size={16} aria-hidden="true" />
                Novo orçamento
              </button>
            )}
          </>
        }
      />

      {refusals.unlisted.map(refusalNote)}

      {budgets.isPending ? (
        <LoadingCards variant="rows" count={4} />
      ) : budgets.isError ? (
        <ErrorState error={budgets.error} onRetry={() => budgets.refetch()} />
      ) : data && rows.length === 0 ? (
        <EmptyState
          title="Nenhum orçamento para este mês"
          description="Defina um limite para cada categoria de despesa e veja quanto do mês já foi consumido."
          action={
            <button type="button" className="btn btn-primary" onClick={openCreate}>
              <Plus size={16} aria-hidden="true" />
              Novo orçamento
            </button>
          }
        />
      ) : data ? (
        <>
          <StaleTotalsWarning pendingCount={vault?.counts.total ?? 0} />
          <section className="budget-hero enter" aria-label="Resumo do mês">
            {data.totalRemaining !== null ? (
              <>
                <p className="budget-hero-label">
                  {data.totalRemaining >= 0 ? 'Ainda disponível neste mês' : 'Acima do planejado neste mês'}
                </p>
                <p
                  className={`t-display budget-hero-figure${
                    data.totalRemaining < 0 ? ' budget-hero-figure-over' : ''
                  }`}
                >
                  <Money value={data.totalRemaining} currency={data.baseCurrency} />
                </p>
              </>
            ) : (
              <>
                <p className="budget-hero-label">Total do mês</p>
                <p className="t-headline budget-hero-unavailable">
                  Ainda não dá para calcular quanto resta.
                </p>
              </>
            )}
            <p className="budget-hero-sentence">
              {data.totalRemaining === null ? 'Você já consumiu pelo menos ' : 'Você já consumiu '}
              <Money value={data.totalConsumed} currency={data.baseCurrency} /> dos{' '}
              <Money value={data.totalLimit} currency={data.baseCurrency} /> planejados
              {data.percentUsed !== null ? ` (${formatPercent(data.percentUsed)})` : ''}.
            </p>
            {data.totalRemaining === null && (
              <>
                <p className="budget-hero-note" role="note">
                  {unavailableReason(data)}
                </p>
                {data.incompleteCount > 0 && (
                  <>
                    <p className="budget-hero-note">
                      Sem cotações para somar esses gastos, o total fica indisponível em vez de
                      mostrar um valor que pode estar errado.
                      {incompleteGaps.length > 0 && ` ${missingSentence(incompleteGaps)}`}
                    </p>
                    <RegisterRateLink gaps={incompleteGaps} />
                  </>
                )}
                {(data.staleCount ?? 0) > 0 && (
                  <p className="budget-hero-note">
                    Atualize o câmbio para voltar a ver o restante e o status{' '}
                    {plural(data.staleCount ?? 0, 'deste orçamento', 'destes orçamentos')}.
                  </p>
                )}
              </>
            )}
            {data.totalLimit > 0 &&
              (data.percentUsed !== null ? (
                <BudgetGauge
                  size="total"
                  consumed={data.totalConsumed}
                  limit={data.totalLimit}
                  percent={data.percentUsed}
                  // The month has no status of its own: it is over exactly when the
                  // API's own remaining figure is negative, as the label above says.
                  overrun={totalOver}
                  tone={totalOver ? 'exceeded' : 'healthy'}
                  alwaysMark
                  label={`Total do mês: ${formatPercent(data.percentUsed)} do limite consumido`}
                />
              ) : (
                // The API withheld the percentage: no fill, no tone, no verdict.
                <BudgetGaugeUnknown
                  size="total"
                  alwaysMark
                  label="Total do mês: percentual indisponível"
                />
              ))}
            <ul className="budget-flags" aria-label="Situação dos orçamentos">
              {data.exceededCount > 0 && (
                <li className="budget-flag budget-flag-exceeded">
                  <AlertOctagon size={16} aria-hidden="true" />
                  {data.exceededCount} {plural(data.exceededCount, 'estourado', 'estourados')}
                </li>
              )}
              {data.warningCount > 0 && (
                <li className="budget-flag budget-flag-warning">
                  <AlertTriangle size={16} aria-hidden="true" />
                  {data.warningCount} perto do limite
                </li>
              )}
              {data.incompleteCount > 0 && (
                <li className="budget-flag budget-flag-warning">
                  <HelpCircle size={16} aria-hidden="true" />
                  {data.incompleteCount} com consumo incompleto
                </li>
              )}
              {(data.staleCount ?? 0) > 0 && (
                <li className="budget-flag budget-flag-warning">
                  <Clock size={16} aria-hidden="true" />
                  {data.staleCount} com cotação antiga
                </li>
              )}
              {/* `=== 0`, not `!staleCount`: a summary cached before exchange rates has
                  no staleCount, and an unknown count must not read as "all healthy". */}
              {data.exceededCount === 0 &&
                data.warningCount === 0 &&
                data.incompleteCount === 0 &&
                data.staleCount === 0 && (
                  <li className="budget-flag budget-flag-healthy">
                    <CheckCircle2 size={16} aria-hidden="true" />
                    Todos dentro do planejado
                  </li>
                )}
            </ul>
          </section>

          <section className="budget-section" aria-labelledby="budget-section-title">
            <h2 id="budget-section-title" className="budget-section-title">
              Por categoria
            </h2>
            <ul className="budget-list">
              {orderedRows.map(({ item: budget, pending }) => {
                const meta = STATUS_META[budget.status]
                const StatusIcon = meta.icon
                const percent = budget.percentUsed
                return (
                  <li
                    key={budget.id}
                    className={`budget-row${pending ? ' budget-row-pending' : ''}`}
                  >
                    <h3 className="budget-category">{budget.category.name}</h3>
                    <span className="budget-actions">
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        onClick={() => openEdit(budget)}
                        aria-label={`Editar orçamento de ${budget.category.name}`}
                      >
                        <Pencil size={16} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon"
                        onClick={() => deletion.open(budget)}
                        aria-label={`Excluir orçamento de ${budget.category.name}`}
                      >
                        <Trash2 size={16} aria-hidden="true" />
                      </button>
                    </span>
                    {pending ? (
                      <>
                        <div className="budget-foot">
                          <span className="budget-status">
                            <PendingBadge state={pending} />
                          </span>
                        </div>
                        <p className="budget-pending-note">
                          Limite de <Money value={budget.limitAmount} currency={budget.currency} />. O
                          consumo e o status serão calculados pelo servidor depois da sincronização.
                        </p>
                      </>
                    ) : (
                      <>
                        <span className="budget-spent">
                          <Money value={budget.consumedAmount} currency={budget.currency} />{' '}
                          <span className="budget-of">
                            de <Money value={budget.limitAmount} currency={budget.currency} />
                          </span>
                        </span>
                        {percent !== null ? (
                          <BudgetGauge
                            size="row"
                            consumed={budget.consumedAmount}
                            limit={budget.limitAmount}
                            percent={percent}
                            tone={budget.status.toLowerCase()}
                            overrun={budget.status === 'EXCEEDED'}
                            label={`${budget.category.name}: ${formatPercent(percent)} do limite consumido`}
                          />
                        ) : (
                          <BudgetGaugeUnknown size="row" />
                        )}
                        <div className="budget-foot">
                          <span className="budget-status">
                            <span className={`badge ${meta.badge}`}>
                              <StatusIcon size={13} aria-hidden="true" />
                              {meta.label}
                            </span>
                          </span>
                          <span className="budget-percent">
                            {percent === null ? (
                              'Percentual indisponível'
                            ) : (
                              <>
                                {formatPercent(percent)}
                                <span className="budget-percent-word"> usado</span>
                              </>
                            )}
                          </span>
                          {budget.remainingAmount === null ? (
                            <span className="budget-remaining">Restante indisponível</span>
                          ) : budget.remainingAmount >= 0 ? (
                            <span className="budget-remaining">
                              {budget.status === 'EXCEEDED' ? 'Limite atingido · restam ' : 'Restam '}
                              <Money value={budget.remainingAmount} currency={budget.currency} />
                            </span>
                          ) : (
                            <span className="budget-remaining budget-over">
                              Excedeu em{' '}
                              <Money
                                value={Math.abs(budget.remainingAmount)}
                                currency={budget.currency}
                              />
                            </span>
                          )}
                        </div>
                        {budget.status === 'RATE_STALE' && <StaleRateNote budget={budget} />}
                        {budget.status !== 'INCOMPLETE' && <ConvertedNote budget={budget} />}
                        {budget.status === 'INCOMPLETE' && (
                          <>
                            <p className="budget-incomplete-note" role="note">
                              Há gastos nesta categoria em {missingCurrencies(budget).join(', ')}:{' '}
                              {budget.consumedTotals.byCurrency
                                .filter((entry) => missingCurrencies(budget).includes(entry.currency))
                                .map((entry, index) => (
                                  <span key={entry.currency}>
                                    {index > 0 && ', '}
                                    <Money value={entry.amount} currency={entry.currency} />
                                  </span>
                                ))}
                              . Sem cotações, o consumo total e a porcentagem não podem ser
                              calculados — tratá-los como zero poderia mostrar como saudável um
                              orçamento já estourado.
                              {missingGaps(budget).length > 0 &&
                                ` ${missingSentence(missingGaps(budget))}`}
                            </p>
                            <RegisterRateLink gaps={missingGaps(budget)} />
                          </>
                        )}
                      </>
                    )}
                    {refusals.of(budget.id).map(refusalNote)}
                  </li>
                )
              })}
            </ul>
          </section>
        </>
      ) : null}

      <Dialog
        open={formOpen}
        title={editing ? `Editar orçamento — ${editing.category.name}` : 'Novo orçamento'}
        onClose={() => setFormOpen(false)}
      >
        <form onSubmit={handleSubmit} noValidate>
          <div className="form-grid">
            {!editing && (
              <FormField label="Categoria" hint="Apenas categorias de despesa.">
                <select
                  className="select"
                  value={form.categoryId}
                  onChange={(event) =>
                    setForm((state) => ({ ...state, categoryId: event.target.value }))
                  }
                >
                  <option value="">Selecione…</option>
                  {availableCategories.map((category) => (
                    <option key={category.id} value={category.id}>
                      {category.name}
                    </option>
                  ))}
                </select>
              </FormField>
            )}
            <FormField label={`Limite mensal (${limitCurrency})`}>
              <input
                className="input"
                inputMode={noCents ? 'numeric' : 'decimal'}
                placeholder={noCents ? '0' : '0,00'}
                value={form.limit}
                onChange={(event) =>
                  setForm((state) => ({ ...state, limit: event.target.value }))
                }
              />
            </FormField>
            {(formError || submitError) && (
              <div role="alert" className="field-error">
                {formError ?? errorMessage(submitError)}
              </div>
            )}
            <FormActions
              busy={busy}
              submitLabel={editing ? 'Salvar' : 'Criar orçamento'}
              onCancel={() => setFormOpen(false)}
            />
          </div>
        </form>
      </Dialog>

      {/* Not the shared ConfirmDialog: it has no place for a refusal, and the
          background of a modal dialog is inert, so the reason has to live here. */}
      <Dialog open={deleting !== null} title="Excluir orçamento" onClose={deletion.close}>
        <p style={{ color: 'var(--ink-secondary)', marginBottom: 'var(--space-4)' }}>
          {`Excluir o orçamento de ${deleting?.category.name} deste mês?`}
        </p>
        {deletion.error != null && (
          <div role="alert" className="field-error" style={{ marginBottom: 'var(--space-4)' }}>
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
