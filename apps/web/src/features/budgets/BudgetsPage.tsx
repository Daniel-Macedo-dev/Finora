import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type FormEvent,
  type ReactNode,
} from 'react'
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
import { EmptyState, ErrorState, LoadingCards, errorMessage, writeFailure } from '../../components/states'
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
  formatMoney,
  moneyInputText,
  isBlankAmount,
  readMoneyInput,
  type MoneyReading,
  type AppliedRate,
  type CurrencyCode,
  type MissingRate,
} from '../../lib/money'
import { useCategories } from '../shared/api'
import { useOptionalVault } from '../../offline/VaultProvider'
import { localId, projectList, type Projected } from '../../offline/outbox/projection'
import PendingBadge, { StaleTotalsWarning } from '../offline-sync/PendingBadge'
import { queuedCurrency } from '../offline-sync/queuedCurrency'
import { useBudgets, useCreateBudget, useDeleteBudget, useUpdateBudget } from './api'
import BudgetRuler, { type RulerTone } from './BudgetRuler'
import type { Budget, BudgetStatus, BudgetSummary } from './types'
import './budgets.css'

/**
 * One entry per status the API can send. The tone of a tile (word, icon, colour
 * of the bar) is read from here and never from a threshold: the WARNING limit is
 * the user's own setting and lives on the server. A new status is a new entry.
 */
const STATUS_META: Record<
  BudgetStatus,
  { label: string; tone: RulerTone; icon: typeof CheckCircle2 }
> = {
  HEALTHY: { label: 'Saudável', tone: 'healthy', icon: CheckCircle2 },
  WARNING: { label: 'Perto do limite', tone: 'warning', icon: AlertTriangle },
  EXCEEDED: { label: 'Estourado', tone: 'exceeded', icon: AlertOctagon },
  INCOMPLETE: { label: 'Consumo incompleto', tone: 'incomplete', icon: HelpCircle },
  RATE_STALE: { label: 'Cotação antiga', tone: 'rate_stale', icon: Clock },
}

type TileSize = 'large' | 'medium' | 'small'

/**
 * The lanes of the board, the most urgent first. A lane is read from the
 * server's `status`; nothing is derived from the amounts, and the tiles of a
 * lane keep the order the server sent.
 */
const LANES: { status: 'EXCEEDED' | 'WARNING' | 'HEALTHY'; size: TileSize }[] = [
  { status: 'EXCEEDED', size: 'large' },
  { status: 'WARNING', size: 'medium' },
  { status: 'HEALTHY', size: 'small' },
]

/**
 * From this many over budgets on, "Estourado" takes the whole width of the board,
 * above the other lanes, so all of them are seen at once.
 */
const STACKED_FROM = 3

/** A near lane this full draws all its tiles one size down. */
const CROWDED_NEAR = 3

/** No verdict: no status from the server, or a change still waiting in the queue. */
function hasNoVerdict({ item, pending }: Projected<Budget>): boolean {
  return pending !== null || item.status === 'INCOMPLETE' || item.status === 'RATE_STALE'
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}

/** Over its limit by the server's status, with nothing over: the whole limit was used, no more. */
function atLimit(budget: Budget): boolean {
  return budget.status === 'EXCEEDED' && budget.remainingAmount === 0
}

/** How a group of budgets with the EXCEEDED status is made up, to word it truthfully. */
function exceededKind(budgets: Budget[]): 'over' | 'at' | 'both' {
  const exceeded = budgets.filter((budget) => budget.status === 'EXCEEDED')
  const at = exceeded.filter(atLimit).length
  if (at === 0) return 'over'
  return at === exceeded.length ? 'at' : 'both'
}

const EXCEEDED_TITLES = {
  over: STATUS_META.EXCEEDED.label,
  at: 'Limite atingido',
  both: 'Estourado ou no limite',
}

/** The API's count, in the words that fit the budgets it counts. */
function exceededWords(count: number, budgets: Budget[]): string {
  const kind = exceededKind(budgets)
  if (kind === 'at') return `${count} no limite`
  if (kind === 'both') return `${count} estourados ou no limite`
  return `${count} ${plural(count, 'estourado', 'estourados')}`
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

/**
 * The month, in a band above the lanes. Every figure and count is the API's own.
 */
function MonthBand({ data, gaps }: { data: BudgetSummary; gaps: MissingRate[] }) {
  const remaining = data.totalRemaining
  // The month has no status of its own: it is over exactly when the API's own
  // remaining figure is negative.
  const over = remaining !== null && remaining < 0
  const stale = data.staleCount ?? 0
  return (
    <section className="budget-total" aria-label="Resumo do mês">
      <div className="budget-total-figures">
        <span className="budget-total-title">Total do mês</span>
        {remaining === null ? (
          <span className="budget-remaining">Restante indisponível</span>
        ) : (
          <span
            className={`budget-remaining budget-hero-figure${
              over ? ' budget-over budget-hero-figure-over' : ''
            }`}
          >
            {over ? 'Excedeu em ' : 'Restam '}
            <Money
              variant="hero"
              value={Math.abs(remaining)}
              currency={data.baseCurrency}
              tone={over ? 'negative' : undefined}
            />
          </span>
        )}
        <span className="budget-spent">
          {remaining === null && <span className="budget-floor">pelo menos </span>}
          <Money value={data.totalConsumed} currency={data.baseCurrency} />{' '}
          <span className="budget-of">
            de <Money value={data.totalLimit} currency={data.baseCurrency} />
          </span>
        </span>
        {data.totalLimit > 0 && data.percentUsed !== null && (
          <span className="budget-percent">{formatPercent(data.percentUsed)}</span>
        )}
        <ul className="budget-flags" aria-label="Situação dos orçamentos">
          {data.exceededCount > 0 && (
            <li className="budget-flag-exceeded">
              <AlertOctagon size={14} aria-hidden="true" />
              {exceededWords(data.exceededCount, data.budgets)}
            </li>
          )}
          {data.warningCount > 0 && (
            <li className="budget-flag-warning">
              <AlertTriangle size={14} aria-hidden="true" />
              {data.warningCount} perto do limite
            </li>
          )}
          {data.incompleteCount > 0 && (
            <li>
              <HelpCircle size={14} aria-hidden="true" />
              {data.incompleteCount} com consumo incompleto
            </li>
          )}
          {stale > 0 && (
            <li>
              <Clock size={14} aria-hidden="true" />
              {stale} com cotação antiga
            </li>
          )}
          {/* `=== 0`, not `!staleCount`: a summary cached before exchange rates has
              no staleCount, and an unknown count must not read as "all healthy". */}
          {data.exceededCount === 0 &&
            data.warningCount === 0 &&
            data.incompleteCount === 0 &&
            data.staleCount === 0 && (
              <li>
                <CheckCircle2 size={14} aria-hidden="true" />
                Todos dentro do planejado
              </li>
            )}
        </ul>
      </div>
      {remaining === null && (
        <div className="budget-more">
          <p role="note">{unavailableReason(data)}</p>
          {data.incompleteCount > 0 && (
            <>
              {gaps.length > 0 && <p>{missingSentence(gaps)}</p>}
              <RegisterRateLink gaps={gaps} />
            </>
          )}
          {stale > 0 && (
            <p>
              Atualize o câmbio para voltar a ver o restante e o status{' '}
              {plural(stale, 'deste orçamento', 'destes orçamentos')}.
            </p>
          )}
        </div>
      )}
      {data.totalLimit > 0 && (
        <BudgetRuler
          percent={data.percentUsed}
          tone={over ? 'exceeded' : 'healthy'}
          label={`Total do mês: ${formatPercent(data.percentUsed ?? 0)} do limite consumido`}
        />
      )}
    </section>
  )
}

interface BudgetTileProps {
  row: Projected<Budget>
  size: TileSize
  /** Delete refusals of this budget that arrived after its dialog was closed. */
  refusals: ReactNode
  onEdit: (budget: Budget) => void
  onDelete: (budget: Budget) => void
}

/** One category: its name and actions, what is left or exceeded, and the bar. */
function BudgetTile({ row: { item: budget, pending }, size, refusals, onEdit, onDelete }: BudgetTileProps) {
  const meta = STATUS_META[budget.status]
  const StatusIcon = meta.icon
  const remaining = budget.remainingAmount
  const over = remaining !== null && remaining < 0
  const noVerdict = pending !== null || meta.tone === 'incomplete' || meta.tone === 'rate_stale'
  const variant = size === 'small' ? 'list' : 'hero'
  const hasNote =
    !pending &&
    (budget.status === 'RATE_STALE' ||
      budget.status === 'INCOMPLETE' ||
      conversionQuotes(budget).length > 0)
  // The number of characters of the main figure: the stylesheet keeps a long
  // amount inside its tile with it, without measuring anything.
  const figureLength =
    remaining === null ? 0 : formatMoney(Math.abs(remaining), budget.currency).length
  return (
    <li className="budget-tile">
      <div className="budget-tile-head">
        <h3 className="budget-category">{budget.category.name}</h3>
        <span className="budget-actions">
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            data-edit-budget={budget.id}
            onClick={() => onEdit(budget)}
            aria-label={`Editar orçamento de ${budget.category.name}`}
          >
            <Pencil size={16} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => onDelete(budget)}
            aria-label={`Excluir orçamento de ${budget.category.name}`}
          >
            <Trash2 size={16} aria-hidden="true" />
          </button>
        </span>
      </div>
      <div className="budget-tile-body">
        {pending ? (
          // No bar and no figures: consumption depends on the month's
          // transactions, which may themselves be waiting in the queue.
          <>
            <span className="budget-status">
              <PendingBadge state={pending} />
            </span>
            <p className="budget-pending-note">
              Limite de <Money value={budget.limitAmount} currency={budget.currency} />. O consumo e o
              status serão calculados pelo Finora depois da sincronização.
            </p>
          </>
        ) : (
          <>
            {/* At the limit the words in sight say it: "Estourado" would not be true. */}
            {!atLimit(budget) && (
              <span
                className={
                  noVerdict ? `budget-status budget-status-${meta.tone}` : 'visually-hidden'
                }
              >
                {noVerdict && <StatusIcon size={14} aria-hidden="true" />}
                {meta.label}
              </span>
            )}
            <div
              className="budget-main"
              style={{ '--figure-length': figureLength } as CSSProperties}
            >
              {remaining === null ? (
                <span className="budget-remaining">Restante indisponível</span>
              ) : over ? (
                <span className="budget-remaining budget-over">
                  <span className="budget-verb">Excedeu em </span>
                  <Money
                    variant={variant}
                    value={Math.abs(remaining)}
                    currency={budget.currency}
                    tone="negative"
                  />
                </span>
              ) : (
                <span className="budget-remaining">
                  {budget.status === 'EXCEEDED' && (
                    <span className="budget-floor">Limite atingido </span>
                  )}
                  <span className="budget-phrase">
                    <span className="budget-verb">Restam </span>
                    <Money variant={variant} value={remaining} currency={budget.currency} />
                  </span>
                </span>
              )}
              {budget.percentUsed !== null && (
                <span className="budget-percent">{formatPercent(budget.percentUsed)}</span>
              )}
            </div>
            <p className="budget-spent">
              <Money value={budget.consumedAmount} currency={budget.currency} />{' '}
              <span className="budget-of">
                de <Money value={budget.limitAmount} currency={budget.currency} />
              </span>
            </p>
          </>
        )}
        {(hasNote || refusals) && (
          <div className="budget-more">
            {hasNote && budget.status === 'RATE_STALE' && <StaleRateNote budget={budget} />}
            {hasNote && budget.status !== 'INCOMPLETE' && <ConvertedNote budget={budget} />}
            {hasNote && budget.status === 'INCOMPLETE' && (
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
                  . Sem cotações, o consumo total não pode ser calculado.
                  {missingGaps(budget).length > 0 && ` ${missingSentence(missingGaps(budget))}`}
                </p>
                <RegisterRateLink gaps={missingGaps(budget)} />
              </>
            )}
            {refusals}
          </div>
        )}
      </div>
      {!pending && (
        <BudgetRuler
          percent={budget.percentUsed}
          tone={meta.tone}
          label={`${budget.category.name}: ${formatPercent(budget.percentUsed ?? 0)} do limite consumido`}
        />
      )}
    </li>
  )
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
      limit: moneyInputText(budget.limitAmount, budget.currency),
    })
    setFormError(null)
    createMutation.reset()
    updateMutation.reset()
    setFormOpen(true)
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const limit: MoneyReading = isBlankAmount(form.limit)
      ? { error: 'Informe um limite maior que zero.' }
      : readMoneyInput(form.limit, limitCurrency)
    if (!form.categoryId) {
      setFormError('Selecione a categoria.')
      return
    }
    if (limit.error !== undefined) {
      setFormError(limit.error)
      return
    }
    if (limit.value <= 0) {
      setFormError('Informe um limite maior que zero.')
      return
    }
    setFormError(null)
    const request = { month, categoryId: Number(form.categoryId), limitAmount: limit.value }
    const categoryName = (categories.data ?? []).find(
      (category) => category.id === request.categoryId,
    )?.name
    const onSuccess = () => {
      returnFocus.current = editing?.id ?? null
      setFormOpen(false)
    }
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
  const baseCurrency = data?.baseCurrency
  // The edited budget's own currency, else (a new budget) the summary's base.
  // Display-only fallback (label, placeholder, parsing) while it is still
  // unknown; nothing about the currency is ever sent.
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
        const currency = queuedCurrency(entry)
        return {
          id: localId(entry.clientResourceId),
          month: payload.month ?? month,
          category,
          limitAmount: Number(payload.limitAmount ?? 0),
          currency,
          consumedAmount: 0,
          consumedTotals: emptyTotals(currency),
          remainingAmount: Number(payload.limitAmount ?? 0),
          percentUsed: 0,
          status: 'HEALTHY' as const,
          version: 0,
        }
      }
      return { ...base, limitAmount: Number(payload.limitAmount ?? base.limitAmount), category }
    },
    vault?.mappings,
  )

  // A queued row has no verdict yet, so it never sits in a lane of state.
  const lanes = LANES.map((lane) => ({
    ...lane,
    rows: rows.filter((row) => !hasNoVerdict(row) && row.item.status === lane.status),
  })).filter((lane) => lane.rows.length > 0)
  const noVerdictRows = rows.filter(hasNoVerdict)
  const laneCount = (status: BudgetStatus) =>
    lanes.find((lane) => lane.status === status)?.rows.length ?? 0
  const overCount = laneCount('EXCEEDED')

  // A saved limit can move its tile to another lane, which takes the focused
  // button out of the document: focus goes to the same category's edit button.
  // Kept until the month has been read again, and dropped as soon as the person
  // is somewhere else.
  const boardRef = useRef<HTMLDivElement>(null)
  const returnFocus = useRef<number | null>(null)
  useLayoutEffect(() => {
    const id = returnFocus.current
    if (id === null || formOpen) return
    const button = boardRef.current?.querySelector<HTMLElement>(`[data-edit-budget="${id}"]`)
    const active = document.activeElement
    const lost = active === null || active === document.body
    if (!lost && active !== button) {
      returnFocus.current = null
      return
    }
    if (lost) button?.focus()
    if (!budgets.isFetching) returnFocus.current = null
  })

  // The empty month offers its one create action in the body; a second, identical
  // button in the header would only repeat it.
  const emptyMonth = !budgets.isPending && !budgets.isError && data !== undefined && rows.length === 0
  // What the month note names: the pairs the server said are missing, collected
  // from the budgets it marked INCOMPLETE. Nothing is worked out from the amounts.
  const incompleteGaps = (data?.budgets ?? [])
    .filter((budget) => budget.status === 'INCOMPLETE')
    .flatMap((budget) => budget.consumedTotals.converted?.missing ?? [])

  const refusals = placeRefusals(
    deletion.lateRefusals,
    budgets.isSuccess ? rows.map((row) => row.item.id) : [],
  )
  const refusalNote = ({ id, record, error }: Refusal<Budget>) => (
    <div key={id} role="alert" className="field-error budget-refusal">
      {writeFailure(
        `Não foi possível excluir o orçamento de “${record.category.name}”`,
        `Orçamento de “${record.category.name}”`,
        error,
      )}
    </div>
  )

  function tile(row: Projected<Budget>, size: TileSize) {
    const own = refusals.of(row.item.id)
    return (
      <BudgetTile
        key={row.item.id}
        row={row}
        size={size}
        refusals={own.length > 0 ? own.map(refusalNote) : null}
        onEdit={openEdit}
        onDelete={deletion.open}
      />
    )
  }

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
          <div className="budget-board" ref={boardRef}>
            <MonthBand data={data} gaps={incompleteGaps} />
            <div className="budget-categories" role="group" aria-label="Por categoria">
              {lanes.length > 0 && (
                <div
                  className="budget-lanes"
                  data-stacked={overCount >= STACKED_FROM || undefined}
                  // The stylesheet shares the height of the window between the
                  // rows of each lane; an absent lane counts as one row.
                  style={
                    {
                      '--over-count': Math.max(overCount, 1),
                      '--near-count': Math.max(laneCount('WARNING'), 1),
                    } as CSSProperties
                  }
                >
                  {lanes.map((lane) => {
                    const meta = STATUS_META[lane.status]
                    const LaneIcon = meta.icon
                    const size =
                      lane.status === 'WARNING' && lane.rows.length >= CROWDED_NEAR
                        ? 'small'
                        : lane.size
                    return (
                      <section
                        key={lane.status}
                        className={`budget-lane budget-lane-${meta.tone}`}
                        aria-labelledby={`budget-lane-${meta.tone}`}
                        data-size={size}
                      >
                        <h2 id={`budget-lane-${meta.tone}`} className="budget-lane-title">
                          <LaneIcon size={16} aria-hidden="true" />
                          {lane.status === 'EXCEEDED'
                            ? EXCEEDED_TITLES[exceededKind(lane.rows.map((row) => row.item))]
                            : meta.label}
                        </h2>
                        <ul
                          className="budget-tiles"
                          style={{ '--count': lane.rows.length } as CSSProperties}
                        >
                          {lane.rows.map((row) => tile(row, size))}
                        </ul>
                      </section>
                    )
                  })}
                </div>
              )}
              {noVerdictRows.length > 0 && (
                <section
                  className="budget-lane budget-lane-none"
                  aria-labelledby="budget-lane-none"
                  data-size="small"
                >
                  <h2 id="budget-lane-none" className="budget-lane-title">
                    <HelpCircle size={16} aria-hidden="true" />
                    Sem status
                  </h2>
                  <ul className="budget-tiles">
                    {noVerdictRows.map((row) => tile(row, 'small'))}
                  </ul>
                </section>
              )}
            </div>
          </div>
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
      <Dialog open={deleting !== null} title="Excluir orçamento" onClose={deletion.close} narrow>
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
