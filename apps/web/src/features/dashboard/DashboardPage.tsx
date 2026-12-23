import { useId, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { AlertOctagon, AlertTriangle, CircleAlert, Clock } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import MonthPicker from '../../components/MonthPicker'
import Money from '../../components/Money'
import CurrencyStat, { ConvertedRateNote } from '../../components/CurrencyStat'
import { EmptyState, ErrorState, LoadingCards } from '../../components/states'
import { ArcoFechado, BussolaDePartida, MiniCard, Regua } from '../../components/signature'
import { currentMonth } from '../../lib/month'
import { formatDate, formatPercent } from '../../lib/format'
import {
  currencyName,
  type ConvertedTotal,
  type CurrencyCode,
  type CurrencyTotals,
} from '../../lib/money'
import { useDashboard, useInsights } from './api'
import TrendPanel from './TrendPanel'
import CategoryBars from './CategoryBars'
import InsightsPanel from './InsightsPanel'
import RecoveryCodeNotice from './RecoveryCodeNotice'
import ProgressBar from './ProgressBar'
import { budgetTone } from './progress'
import InvoiceStatusBadge from '../credit-cards/InvoiceStatusBadge'
import UpcomingTotals from '../commitments/UpcomingTotals'
import type { DashboardData } from './types'
import './dashboard.css'

interface SectionProps {
  title: string
  /** Accessible name of the region; defaults to the heading text. */
  label?: string
  /** A "see all" link in the header. At least 44 px high by the stylesheet. */
  link?: { to: string; text: string }
  children: ReactNode
}

/** A white panel on a hairline: a title, an optional link, then the content. */
function Section({ title, label, link, children }: SectionProps) {
  const headingId = useId()
  return (
    <section
      className="dash-section"
      aria-labelledby={label ? undefined : headingId}
      aria-label={label}
    >
      <header className="dash-section-head">
        <h2 id={headingId}>{title}</h2>
        {link && (
          <Link className="dash-link" to={link.to}>
            {link.text}
          </Link>
        )}
      </header>
      {/* The same hand on every panel: a brass cap hangs from the top edge (CSS) and
          a calibrated rule closes the header. */}
      <Regua className="dash-section-rule" />
      {children}
    </section>
  )
}

/** An invitation inside a section: one sentence and the action it points at. */
function SectionEmpty({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="dash-empty-block">
      <p className="dash-empty">{children}</p>
      {action}
    </div>
  )
}

function plural(count: number, one: string, many: string): string {
  return count === 1 ? one : many
}

function baseCurrencyName(currency: CurrencyCode): string {
  return currency === 'BRL' ? 'reais' : currency
}

/** "da libra", "do euro": the currency as it reads after "a cotação". */
const CURRENCY_OF: Record<CurrencyCode, string> = {
  BRL: 'do real',
  USD: 'do dólar',
  EUR: 'do euro',
  GBP: 'da libra',
  CAD: 'do dólar canadense',
  AUD: 'do dólar australiano',
  CHF: 'do franco suíço',
  JPY: 'do iene',
}

/**
 * A setup prompt for the balances total: which quotation is missing, in plain
 * words, with the compass motif beside it and the way out. The API's own list of
 * missing pairs decides the currencies; nothing is computed.
 */
function MissingQuotePrompt({
  converted,
  base,
}: {
  converted: ConvertedTotal
  base: CurrencyCode
}) {
  const missing = [
    ...new Set(
      converted.missing.map((gap) => (gap.from === base ? gap.to : gap.from)),
    ),
  ]
  const named = missing.map((code) => `${CURRENCY_OF[code]} (${code})`)
  const list =
    named.length > 1 ? `${named.slice(0, -1).join(', ')} e ${named[named.length - 1]}` : named[0]
  const text =
    missing.length > 1
      ? `Faltam as cotações ${list} para somar tudo em ${baseCurrencyName(base)}.`
      : `Falta a cotação ${list} para somar tudo em ${baseCurrencyName(base)}.`
  return (
    <div className="dash-setup">
      <BussolaDePartida />
      <div className="dash-setup-body">
        <p className="dash-setup-text" role="note">
          {text}
        </p>
        <Link
          to="/exchange-rates"
          className="currency-missing-link"
          aria-label={`Informar cotação de ${missing.join(', ')}`}
        >
          Informar cotação
        </Link>
      </div>
    </div>
  )
}

/**
 * Balances of the active accounts, one row per currency and never added to one
 * another. When every quotation exists the API also states the converted total,
 * and it is shown as its own row; otherwise a note says which one is missing.
 */
function Balances({ data }: { data: DashboardData }) {
  const base = data.baseCurrency
  const balances = [...data.accountBalances.byCurrency].sort((a, b) =>
    a.currency === base ? -1 : b.currency === base ? 1 : a.currency.localeCompare(b.currency),
  )
  const others = balances.filter((entry) => entry.currency !== base)
  const converted = data.accountBalances.converted ?? null
  const convertedAmount =
    others.length > 0 && converted?.status === 'COMPLETE' ? converted.amount : null

  return (
    <Section title="Saldo das contas" label="Saldo das contas">
      <dl className="dash-kv">
        {balances.length === 0 && (
          <div>
            <dt>{currencyName(base)}</dt>
            <dd>
              <Money value={0} currency={base} />
            </dd>
          </div>
        )}
        {balances.map((entry) => (
          <div key={entry.currency}>
            <dt>
              {currencyName(entry.currency)}{' '}
              <span className="currency-total-code">{entry.currency}</span>
            </dt>
            <dd>
              <Money value={entry.amount} currency={entry.currency} />
            </dd>
          </div>
        ))}
        {convertedAmount !== null && (
          <div>
            <dt>Total convertido para {baseCurrencyName(base)}</dt>
            <dd>
              <Money value={convertedAmount} currency={base} />
            </dd>
          </div>
        )}
      </dl>
      {others.length > 0 && converted && converted.status !== 'COMPLETE' && (
        <MissingQuotePrompt converted={converted} base={base} />
      )}
    </Section>
  )
}

function BudgetsSection({ data }: { data: DashboardData }) {
  const budgets = data.budgets
  if (budgets.budgetCount === 0) {
    return (
      <Section title="Orçamentos do mês" label="Orçamentos">
        <SectionEmpty
          action={
            <Link className="btn btn-secondary" to="/budgets">
              Criar orçamentos
            </Link>
          }
        >
          Nenhum orçamento definido para este mês. Defina um limite por categoria e acompanhe
          quanto já foi gasto.
        </SectionEmpty>
      </Section>
    )
  }

  const percent = budgets.percentUsed
  // The API reports exceeded and near-the-limit budgets as counts of categories,
  // not as a state of the total, and the percentage is only ever displayed. So
  // the total bar stays neutral and the category-level counts say what is wrong,
  // in words: a red bar and "limit exceeded" at 73% used would claim a state the
  // total does not have. `budgetTone` ranks the two counts for the coloured text.
  const tone = budgetTone(budgets)

  const flags: ReactNode[] = []
  const flagText: string[] = []
  if (budgets.exceededCount > 0) {
    const text = `${budgets.exceededCount} ${plural(budgets.exceededCount, 'categoria estourada', 'categorias estouradas')}`
    flagText.push(text)
    flags.push(
      <span key="exceeded" className="dash-status-over" data-tone="negative">
        <AlertOctagon size={13} aria-hidden="true" />
        {text}
      </span>,
    )
  }
  if (budgets.warningCount > 0) {
    const text = `${budgets.warningCount} ${plural(budgets.warningCount, 'categoria perto do limite', 'categorias perto do limite')}`
    flagText.push(text)
    flags.push(
      <span key="warning" className="dash-status-warn" data-tone="warning">
        <AlertTriangle size={13} aria-hidden="true" />
        {text}
      </span>,
    )
  }

  const spoken =
    percent === null
      ? 'Percentual indisponível'
      : [`${formatPercent(percent)} do limite consumido`, ...flagText].join('; ')

  return (
    <Section
      title="Orçamentos do mês"
      label="Orçamentos"
      link={{ to: '/budgets', text: 'Ver orçamentos' }}
    >
      <div className="dash-limit">
        <div className="dash-limit-head">
          <span>Gasto até agora</span>
          <span>
            <Money value={budgets.totalConsumed} currency={data.baseCurrency} />{' '}
            <span className="dash-of">
              de <Money value={budgets.totalLimit} currency={data.baseCurrency} />
            </span>
          </span>
        </div>
        <ProgressBar
          label="Consumo dos orçamentos do mês"
          percent={percent}
          valueText={spoken}
        />
        <div className="dash-limit-foot">
          <span>
            {percent !== null
              ? `${formatPercent(percent)} usado`
              : 'Percentual indisponível: há consumo em outra moeda'}
          </span>
          {flags.length > 0 && (
            <span className={`dash-limit-flags dash-limit-flags-${tone}`}>{flags}</span>
          )}
        </div>
      </div>
      <div className="dash-badges">
        {budgets.incompleteCount > 0 && (
          <span className="badge badge-warning">
            <AlertTriangle size={13} aria-hidden="true" />
            {budgets.incompleteCount} com consumo incompleto
          </span>
        )}
        {budgets.staleCount > 0 && (
          <span className="badge badge-warning">
            <Clock size={13} aria-hidden="true" />
            Cotação antiga
          </span>
        )}
        {/* `=== 0`, not `!staleCount`: a dashboard cached before exchange rates has
            no staleCount, and an unknown count must not read as "all under control". */}
        {budgets.exceededCount === 0 &&
          budgets.warningCount === 0 &&
          budgets.incompleteCount === 0 &&
          budgets.staleCount === 0 && (
            <span className="badge badge-positive">
              <ArcoFechado size={16} />
              Tudo sob controle
            </span>
          )}
      </div>
    </Section>
  )
}

function CardsSection({ cards }: { cards: NonNullable<DashboardData['cards']> }) {
  if (cards.cardCount === 0) {
    return (
      <Section title="Cartões" label="Cartões de crédito">
        <SectionEmpty
          action={
            <Link className="btn btn-secondary" to="/credit-cards">
              Cadastrar cartão
            </Link>
          }
        >
          Nenhum cartão cadastrado. Cadastre um para acompanhar fatura, limite e vencimento.
        </SectionEmpty>
      </Section>
    )
  }
  return (
    <Section
      title="Cartões"
      label="Cartões de crédito"
      link={{ to: '/credit-cards', text: 'Ver cartões' }}
    >
      <dl className="dash-kv">
        <div>
          <dt>Dívida de cartão</dt>
          <dd>
            <CurrencyStat totals={cards.outstanding} />
          </dd>
        </div>
        <div>
          <dt>Limite disponível</dt>
          <dd>
            <CurrencyStat totals={cards.availableLimit} />
          </dd>
        </div>
        <div>
          <dt>Despesa no cartão (mês)</dt>
          <dd>
            <CurrencyStat totals={cards.monthCardExpense} />
          </dd>
        </div>
      </dl>
      {cards.overdueCount > 0 && (
        <div className="dash-badges">
          <span className="badge badge-negative">
            <AlertOctagon size={13} aria-hidden="true" />
            {cards.overdueCount}{' '}
            {plural(cards.overdueCount, 'fatura vencida', 'faturas vencidas')}
          </span>
        </div>
      )}
      {cards.nextDueInvoice ? (
        <div className="dash-next">
          <p className="dash-next-head">
            <span className="dash-next-card">
              <MiniCard />
              <span className="dash-next-name">
                <span className="dash-next-kicker">Próxima fatura</span>
                <strong>{cards.nextDueInvoice.cardName}</strong>
              </span>
            </span>
            <InvoiceStatusBadge status={cards.nextDueInvoice.status} />
          </p>
          <p className="dash-next-meta">
            {cards.nextDueInvoice.status === 'OVERDUE' ? 'Venceu em' : 'Vence em'}{' '}
            {formatDate(cards.nextDueInvoice.dueDate)}, com{' '}
            <Money
              value={cards.nextDueInvoice.outstandingAmount}
              currency={cards.nextDueInvoice.currency}
            />{' '}
            em aberto
          </p>
        </div>
      ) : (
        <p className="dash-next dash-next-meta">Nenhuma fatura em aberto.</p>
      )}
    </Section>
  )
}

function FutureCashSection({ futureCash }: { futureCash: NonNullable<DashboardData['futureCash']> }) {
  const negatives = futureCash.projections.filter((projection) => projection.firstNegativeDate !== null)
  return (
    <Section
      title="Caixa futuro (30 dias)"
      label="Caixa futuro"
      link={{ to: '/forecast', text: 'Ver previsão completa' }}
    >
      <dl className="dash-kv">
        {futureCash.projections.map((projection) => (
          <div key={projection.currency}>
            <dt>
              Saldo projetado <span className="currency-total-code">{projection.currency}</span>
            </dt>
            <dd>
              <Money value={projection.balance} currency={projection.currency} />
            </dd>
          </div>
        ))}
      </dl>
      {(negatives.length > 0 || futureCash.failedOccurrences > 0) && (
        <div className="dash-badges">
          {negatives.map((projection) => (
            <span key={projection.currency} className="badge badge-negative">
              <AlertOctagon size={13} aria-hidden="true" />
              Saldo em {projection.currency} negativo previsto em{' '}
              {formatDate(projection.firstNegativeDate as string)}
            </span>
          ))}
          {futureCash.failedOccurrences > 0 && (
            <span className="badge badge-warning">
              {futureCash.failedOccurrences} recorrência(s) com falha
            </span>
          )}
        </div>
      )}
      {futureCash.nextRecurringEvent && (
        <p className="dash-note">
          Próximo recorrente:{' '}
          {futureCash.nextRecurringEvent.description.replace(/ · /g, ', ')} em{' '}
          {formatDate(futureCash.nextRecurringEvent.date)} (
          <Money
            value={Math.abs(futureCash.nextRecurringEvent.amount)}
            currency={futureCash.nextRecurringEvent.currency}
          />
          )
        </p>
      )}
      {futureCash.nextInvoiceObligation && (
        <p className="dash-note">
          Próxima fatura a pagar:{' '}
          {futureCash.nextInvoiceObligation.description.replace(/ · /g, ', ')} em{' '}
          {formatDate(futureCash.nextInvoiceObligation.date)} (
          <Money
            value={Math.abs(futureCash.nextInvoiceObligation.amount)}
            currency={futureCash.nextInvoiceObligation.currency}
          />
          )
        </p>
      )}
    </Section>
  )
}

function CommitmentsSection({ data }: { data: DashboardData }) {
  if (data.upcomingCommitments.length === 0) {
    return (
      <Section title="Próximos compromissos">
        <SectionEmpty
          action={
            <Link className="btn btn-secondary" to="/commitments">
              Cadastrar recorrentes
            </Link>
          }
        >
          Nenhum compromisso recorrente próximo. Cadastre aluguel, assinaturas e contas fixas
          para vê-los antes do vencimento.
        </SectionEmpty>
      </Section>
    )
  }
  return (
    <Section title="Próximos compromissos" link={{ to: '/commitments', text: 'Ver recorrentes' }}>
      <ul className="dash-ups">
        {data.upcomingCommitments.slice(0, 5).map((commitment) => (
          <li key={`${commitment.commitmentId}-${commitment.scheduledDate ?? commitment.dueDate}`}>
            <span className="dash-up-date">{formatDate(commitment.dueDate)}</span>
            <span className="dash-up-name">{commitment.description}</span>
            <Money
              value={commitment.category.type === 'EXPENSE' ? -commitment.amount : commitment.amount}
              currency={commitment.currency}
              plus={commitment.category.type === 'INCOME'}
            />
          </li>
        ))}
      </ul>
      <UpcomingTotals expense={data.upcomingExpenseTotals} income={data.upcomingIncomeTotals} />
    </Section>
  )
}

function GoalsSection({ data }: { data: DashboardData }) {
  if (data.goals.length === 0) {
    return (
      <Section title="Metas">
        <SectionEmpty
          action={
            <Link className="btn btn-secondary" to="/goals">
              Criar metas
            </Link>
          }
        >
          Nenhuma meta criada. Dê um nome e um valor a um objetivo e acompanhe o quanto já
          avançou.
        </SectionEmpty>
      </Section>
    )
  }
  return (
    <Section title="Metas" link={{ to: '/goals', text: 'Ver metas' }}>
      <ul className="dash-goals">
        {data.goals.slice(0, 4).map((goal) => (
          <li key={goal.id}>
            <div className="dash-goal-head">
              <span className="dash-goal-name">{goal.name}</span>
              <span className="dash-goal-percent">{formatPercent(goal.percentAchieved)}</span>
            </div>
            <ProgressBar
              label={goal.name}
              percent={goal.percentAchieved}
              valueText={`${formatPercent(goal.percentAchieved)} alcançado`}
            />
            <p className="dash-goal-foot">
              {goal.status === 'COMPLETED'
                ? 'Meta concluída'
                : goal.targetDate
                  ? `${formatPercent(goal.percentAchieved)} alcançado, até ${formatDate(goal.targetDate)}`
                  : `${formatPercent(goal.percentAchieved)} alcançado`}
            </p>
          </li>
        ))}
      </ul>
    </Section>
  )
}

/**
 * What explains the figures above without competing with the line: the
 * quotations a converted total used, and the two comparisons the API states.
 * Collapsed, so the first screen stays the chart.
 */
function Notes({ data }: { data: DashboardData }) {
  // A total is whole when it is in the base currency already or was converted
  // with every quotation in hand. Only then is "no ratio" about the data (no
  // income, no earlier month) and not about a missing rate.
  const whole = (totals: CurrencyTotals) =>
    totals.baseComplete || totals.converted?.status === 'COMPLETE'
  const savingsNote =
    data.savingsRate !== null
      ? `Taxa de poupança: ${formatPercent(data.savingsRate)}`
      : !whole(data.income) || !whole(data.expense)
        ? `Taxa de poupança indisponível: há valores fora de ${data.baseCurrency} neste mês.`
        : 'Sem receitas neste mês'
  const variationNote =
    data.expenseVariationPercent !== null
      ? `${data.expenseVariationPercent > 0 ? '+' : ''}${formatPercent(
          data.expenseVariationPercent,
        )} nas despesas em relação ao mês anterior`
      : !whole(data.expense) || !whole(data.previousMonthExpense)
        ? `Comparação indisponível: há valores fora de ${data.baseCurrency} em um dos meses.`
        : 'Sem base de comparação anterior'

  const conversions: { label: string; totals: CurrencyTotals }[] = [
    { label: 'Receitas do mês', totals: data.income },
    { label: 'Despesas do mês', totals: data.expense },
    { label: 'Resultado do mês', totals: data.monthResult },
    { label: 'Saldo das contas', totals: data.accountBalances },
  ].filter(
    ({ totals }) =>
      !totals.baseComplete &&
      totals.converted?.status === 'COMPLETE' &&
      totals.converted.appliedRates.length > 0,
  )

  return (
    <details className="dash-notes">
      <summary>Notas de conversão e comparação</summary>
      <div className="dash-notes-body">
        <p>{savingsNote}</p>
        <p>{variationNote}</p>
        {conversions.map(({ label, totals }) => (
          <div key={label} className="dash-notes-item">
            <p className="dash-notes-label">{label}</p>
            {totals.converted && <ConvertedRateNote converted={totals.converted} />}
          </div>
        ))}
      </div>
    </details>
  )
}

function DashboardLoading() {
  return (
    <div className="dash">
      <span className="visually-hidden" role="status">
        Carregando…
      </span>
      <div aria-hidden="true">
        <div className="dash-columns">
          <div className="dash-col">
            <div className="dash-section">
              <span className="skeleton dash-skel-line dash-skel-short" />
              <span className="skeleton dash-skel-chart" />
            </div>
          </div>
          <div className="dash-col">
            <div className="dash-section">
              <LoadingCards variant="rows" count={5} />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

export default function DashboardPage() {
  const [month, setMonth] = useState(currentMonth())
  const dashboard = useDashboard(month)
  const insights = useInsights(month)

  // The header, and with it the month picker, stays mounted through loading and
  // failure: someone stuck on a month that errors can move to another one.
  const header = (
    <PageHeader title="Visão geral" actions={<MonthPicker month={month} onChange={setMonth} />} />
  )

  if (dashboard.isPending) {
    return (
      <>
        {header}
        <DashboardLoading />
      </>
    )
  }

  if (dashboard.isError) {
    return (
      <>
        {header}
        <ErrorState
          error={dashboard.error}
          onRetry={() => dashboard.refetch()}
          hint="Tente novamente. Seus dados continuam guardados."
        />
      </>
    )
  }

  const data = dashboard.data
  const hasAnyData =
    data.income.byCurrency.length > 0 ||
    data.expense.byCurrency.length > 0 ||
    data.recentTransactions.length > 0 ||
    data.accountBalances.byCurrency.length > 0

  // A column of dashes says nothing: show the account only when one is set.
  const showAccount = data.recentTransactions.some((transaction) => transaction.account !== null)

  return (
    <>
      {header}
      <RecoveryCodeNotice />

      {!hasAnyData ? (
        <EmptyState
          title="Registre sua primeira transação para ver a linha do mês"
          description="Com uma receita ou uma despesa registrada, o saldo, o resumo do mês e o gráfico aparecem aqui."
          action={
            <Link className="btn btn-primary" to="/transactions">
              Registrar primeira transação
            </Link>
          }
        />
      ) : (
        <div className="dash">
          {/* Two independent stacks, not rows of a grid: a tall section in one column
              never leaves a void under its neighbour in the other. The wide column
              leads with the line; the narrow one is lists. On a narrow screen they
              become one column, the line first. */}
          <div className="dash-columns">
            <div className="dash-col">
              <TrendPanel data={data} />
              <Balances data={data} />
              <BudgetsSection data={data} />
              {data.cards && <CardsSection cards={data.cards} />}
              {data.futureCash && <FutureCashSection futureCash={data.futureCash} />}
              <GoalsSection data={data} />
            </div>

            <div className="dash-col">
              <Section
                title="Para onde foi o dinheiro"
                label="Principais categorias"
                link={{ to: '/transactions', text: 'Ver extrato' }}
              >
                {data.topCategories.length === 0 ? (
                  <p className="dash-empty">Nenhuma despesa registrada neste mês.</p>
                ) : (
                  <CategoryBars categories={data.topCategories} baseCurrency={data.baseCurrency} />
                )}
              </Section>
              <CommitmentsSection data={data} />
              <Section title="Observações">
                {insights.isPending ? (
                  <p className="dash-empty">Analisando dados…</p>
                ) : insights.isError ? (
                  <div className="dash-inline-error">
                    <CircleAlert className="dash-inline-error-icon" aria-hidden="true" />
                    <div className="dash-inline-error-body">
                      <p className="dash-inline-error-title">
                        Não foi possível gerar as observações agora.
                      </p>
                      <p className="dash-empty">O restante da página continua valendo.</p>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        onClick={() => insights.refetch()}
                      >
                        Tentar novamente
                      </button>
                    </div>
                  </div>
                ) : (
                  <InsightsPanel data={insights.data} />
                )}
              </Section>
            </div>
          </div>

          <Section
            title="Transações recentes"
            link={{ to: '/transactions', text: 'Ver todas' }}
          >
            {data.recentTransactions.length === 0 ? (
              <p className="dash-empty">Nenhuma transação registrada ainda.</p>
            ) : (
              <div className="table-wrap">
                <table className="data reflow dash-tx">
                  <caption className="visually-hidden">Transações recentes</caption>
                  <thead>
                    <tr>
                      <th scope="col">Data</th>
                      <th scope="col">Descrição</th>
                      {showAccount && (
                        <th scope="col" className="dash-hide-narrow">
                          Conta
                        </th>
                      )}
                      <th scope="col" className="num">
                        Valor
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.recentTransactions.slice(0, 8).map((transaction) => (
                      <tr key={transaction.id}>
                        <td data-secondary data-label="Data">
                          {formatDate(transaction.date)}
                        </td>
                        <td data-label="Descrição">
                          <div className="dash-tx-main">
                            <span className="dash-tx-desc">{transaction.description}</span>
                            <span className="dash-tx-cat">{transaction.category.name}</span>
                          </div>
                        </td>
                        {showAccount && (
                          <td className="dash-hide-narrow" data-label="Conta">
                            {transaction.account?.name ?? '—'}
                          </td>
                        )}
                        <td className="num" data-label="Valor">
                          <span className="dash-tx-amount">
                            <Money
                              value={
                                transaction.type === 'EXPENSE'
                                  ? -transaction.amount
                                  : transaction.amount
                              }
                              currency={transaction.currency}
                              signed={transaction.type === 'INCOME'}
                              plus
                            />
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Section>

          <Notes data={data} />
        </div>
      )}
    </>
  )
}
