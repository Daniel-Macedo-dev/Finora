import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import Money from '../../components/Money'
import { writeFailure } from '../../components/states'
import { formatDate } from '../../lib/format'
import { useDismissNotification, useReadNotification, useRestoreNotification, useSnoozeNotification, useUnreadNotification } from './api'
import type { FinoraNotification } from './types'

const severityLabel = { INFO: 'Informativa', WARNING: 'Atenção', CRITICAL: 'Crítica' }
const severityBadge = { INFO: 'badge-info', WARNING: 'badge-warning', CRITICAL: 'badge-negative' }

/** The bell panel scrolls: a refusal under the last row is brought into view. */
function reveal(node: HTMLElement | null) {
  node?.scrollIntoView?.({ block: 'nearest' })
}

/**
 * One row of the inbox: a ruled line, not a card. The severity and the unread
 * state are said in words; the colour of the badge only repeats them.
 */
export default function NotificationItem({ notification }: { notification: FinoraNotification }) {
  const read = useReadNotification()
  const unread = useUnreadNotification()
  const dismiss = useDismissNotification()
  const restore = useRestoreNotification()
  const snooze = useSnoozeNotification()
  const busy = read.isPending || unread.isPending || dismiss.isPending || restore.isPending || snooze.isPending
  // `done`: the item already shows what was asked, by whatever route it got there.
  // A snooze is for a given time, which the item's state does not answer.
  const actions = [
    { mutation: read, done: !notification.unread, name: 'Marcar como lida', failed: 'Não foi possível marcar como lida' },
    { mutation: unread, done: notification.unread, name: 'Marcar como não lida', failed: 'Não foi possível marcar como não lida' },
    { mutation: dismiss, done: notification.dismissed, name: 'Dispensar', failed: 'Não foi possível dispensar' },
    { mutation: restore, done: !notification.dismissed, name: 'Restaurar', failed: 'Não foi possível restaurar' },
    { mutation: snooze, done: false, name: 'Adiar 1 dia', failed: 'Não foi possível adiar' },
  ]
  const refused = actions.find(({ mutation, done }) => mutation.isError && !done)
  /** A new attempt takes back what the last one said, whichever button made it. */
  const forget = () => actions.forEach(({ mutation }) => mutation.reset())
  // An overtaken refusal is dropped, not hidden: it must not return with the old state.
  useEffect(() => {
    actions.forEach(({ mutation, done }) => {
      if (mutation.isError && done) mutation.reset()
    })
  })
  return (
    <article className={`notification-item severity-${notification.severity.toLowerCase()} ${notification.unread ? 'is-unread' : ''}`}>
      <div className="notification-copy">
        <span className="notification-flags">
          <span className={`badge ${severityBadge[notification.severity]}`}>{severityLabel[notification.severity]}</span>
          {notification.unread && <span className="notification-flag">Não lida</span>}
        </span>
        <h3>{notification.title}</h3>
        <p>
          {formatDate(notification.eventDate)}
          {notification.amount != null && (
            <>
              {' · '}
              <Money value={notification.amount} currency={notification.currency} />
            </>
          )}
        </p>
      </div>
      <div className="notification-actions">
        <Link className="btn btn-secondary" to={notification.route} onClick={() => { forget(); read.mutate(notification.id) }}>{notification.type === 'RECURRING_CONFIRM_POSTED' ? 'Confirmar' : 'Ver origem'}</Link>
        <button className="btn btn-ghost" disabled={busy} onClick={() => { forget(); (notification.unread ? read : unread).mutate(notification.id) }}>
          {notification.unread ? 'Marcar como lida' : 'Marcar como não lida'}
        </button>
        {notification.dismissed ? (
          <button className="btn btn-ghost" disabled={busy || notification.resolvedAt != null} onClick={() => { forget(); restore.mutate(notification.id) }}>Restaurar</button>
        ) : (
          <button className="btn btn-ghost" disabled={busy} onClick={() => { forget(); dismiss.mutate(notification.id) }}>Dispensar</button>
        )}
        {notification.resolvedAt == null && (
          <button className="btn btn-ghost" disabled={busy} aria-label={`Adiar ${notification.title} por um dia`}
            onClick={() => { forget(); snooze.mutate({ id: notification.id, until: new Date(Date.now() + 86_400_000).toISOString() }) }}>
            Adiar 1 dia
          </button>
        )}
      </div>
      {refused && (
        <p ref={reveal} className="field-error notification-refusal" role="alert">
          {writeFailure(refused.failed, refused.name, refused.mutation.error)}
        </p>
      )}
    </article>
  )
}
