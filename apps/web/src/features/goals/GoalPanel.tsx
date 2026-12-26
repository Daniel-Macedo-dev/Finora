import { Archive, CheckCircle2, CircleAlert, Clock, Pencil, PiggyBank, Trash2 } from 'lucide-react'
import Money from '../../components/Money'
import { writeFailure } from '../../components/states'
import { formatDate, formatPercent } from '../../lib/format'
import type { PendingState } from '../../offline/outbox/projection'
import { AWAITING_SYNC_MESSAGE } from '../../offline/outbox/useOutbox'
import PendingBadge from '../offline-sync/PendingBadge'
import { contributionMonths, targetUrgency, untilTargetDate } from './goal-dates'
import type { Goal } from './types'

/** A goal as the page shows it, saved or still in the offline queue. */
export type GoalRow = Omit<Goal, 'percentAchieved'> & {
  /** The server's figure; null while a queued change waits to be applied. */
  percentAchieved: number | null
}

interface GoalPanelProps {
  goal: GoalRow
  /** The open goal that needs money first: its contribution is the main action. */
  lead: boolean
  pending: PendingState | null | undefined
  today: string
  /** Deletions of this goal that were refused after their dialog was closed. */
  refusals: Array<{ id: string | number; error: unknown }>
  onContribute: () => void
  onEdit: () => void
  onDelete: () => void
}

/**
 * One goal of the wall. Four blocks, always in this order: the date, the name,
 * the picture with its figures, the actions. Each is as tall as its content.
 */
export default function GoalPanel({
  goal,
  lead,
  pending,
  today,
  refusals,
  onContribute,
  onEdit,
  onDelete,
}: GoalPanelProps) {
  const open = goal.status === 'IN_PROGRESS'
  // Presentation only: the fill is the returned percent, held inside the gauge.
  // With no percent from the server there is no fill to draw.
  const percent = goal.percentAchieved
  const level = percent === null ? null : Math.min(Math.max(percent, 0), 100)
  // Calendar words for the target date; only while the goal is open.
  const urgency = goal.targetDate && open ? targetUrgency(goal.targetDate, today) : null
  const until = goal.targetDate && open ? untilTargetDate(goal.targetDate, today) : null
  // How many months the monthly amount covers; said only when it is more than one.
  const months =
    goal.targetDate && goal.suggestedMonthlyContribution !== null
      ? contributionMonths(goal.targetDate, today)
      : 1
  const state = goal.status === 'ARCHIVED' ? 'archived' : open ? 'open' : 'done'
  // A date that calls for money and no monthly figure from the server (long
  // past): what is left takes the large place.
  const leadsWithRemaining = urgency !== null && goal.suggestedMonthlyContribution === null

  return (
    <li className="goal-panel" data-state={state} data-urgency={urgency ?? undefined}>
      <div className="goal-date">
        {urgency === 'past' && (
          <>
            <CircleAlert size={16} aria-hidden="true" />
            <strong>Prazo encerrado</strong>{' '}
          </>
        )}
        {/* Beside the date, how long is left says by itself that it is near. */}
        {urgency === 'near' && until && (
          <>
            <Clock size={16} aria-hidden="true" />
            <strong>{until.charAt(0).toUpperCase() + until.slice(1)}</strong>{' '}
          </>
        )}
        {goal.targetDate ? (
          <span>
            Data alvo: {formatDate(goal.targetDate)}
            {/* One count of months per panel: the monthly amount's, when it has one. */}
            {urgency === null && until && months === 1 && <> · {until}</>}
          </span>
        ) : (
          open && <span>Sem data alvo</span>
        )}
      </div>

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

      <div className="goal-body">
        {/* An image whose name states the value, like the budget bars. */}
        {level === null ? (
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
            {level > 0 && <div className="goal-fill" style={{ height: `${level}%` }} />}
          </div>
        )}
        <div className="goal-figures">
          <p className="goal-percent">
            {percent === null ? (
              'Percentual depois de sincronizar'
            ) : (
              <>
                <strong>{formatPercent(percent)}</strong> alcançado
              </>
            )}
          </p>
          <p className="goal-amounts">
            <span className="goal-current">
              <Money value={goal.currentAmount} currency={goal.currency} />
            </span>{' '}
            <span className="goal-target">
              de <Money value={goal.targetAmount} currency={goal.currency} />
            </span>
          </p>
          {goal.status !== 'COMPLETED' && (
            <p className={leadsWithRemaining ? 'goal-ask' : 'goal-remaining'}>
              Faltam{' '}
              <span className={leadsWithRemaining ? 'goal-ask-value' : undefined}>
                <Money value={goal.remainingAmount} currency={goal.currency} />
              </span>
            </p>
          )}
          {goal.suggestedMonthlyContribution !== null && (
            <p className="goal-ask">
              Guarde{months > 1 && ` por ${months} meses`}{' '}
              <span className="goal-ask-value">
                <Money value={goal.suggestedMonthlyContribution} currency={goal.currency} />
                /mês
              </span>
            </p>
          )}
        </div>
      </div>

      <div className="goal-foot">
        {refusals.map(({ id, error }) => (
          <div key={id} role="alert" className="field-error">
            {writeFailure(`Não foi possível excluir “${goal.name}”`, `“${goal.name}”`, error)}
          </div>
        ))}
        <div className="goal-actions">
          {/* A contribution is a delta against the balance at the moment it
              runs, so it cannot be replayed from a queue. Once the goal is no
              longer in progress it steps back to a ghost button. */}
          <button
            type="button"
            className={`btn goal-contribute ${lead ? 'btn-primary' : open ? 'btn-secondary' : 'btn-ghost'}`}
            data-offline-blocked="true"
            // A goal that only exists in the queue has no server id to
            // contribute against, so the control stays out of reach until the
            // creation has actually been applied.
            disabled={goal.id < 0}
            aria-label={`Registrar aporte em ${goal.name}`}
            title={goal.id < 0 ? AWAITING_SYNC_MESSAGE : undefined}
            onClick={onContribute}
          >
            <PiggyBank size={16} aria-hidden="true" />
            Registrar aporte
          </button>
          <span className="goal-icon-actions">
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onEdit}
              aria-label={`Editar ${goal.name}`}
            >
              <Pencil size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              onClick={onDelete}
              aria-label={`Excluir ${goal.name}`}
            >
              <Trash2 size={16} aria-hidden="true" />
            </button>
          </span>
        </div>
      </div>
    </li>
  )
}
