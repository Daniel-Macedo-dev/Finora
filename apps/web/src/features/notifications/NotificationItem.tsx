import { Link } from 'react-router-dom'
import Money from '../../components/Money'
import { formatDate } from '../../lib/format'
import { useDismissNotification, useReadNotification, useRestoreNotification, useSnoozeNotification, useUnreadNotification } from './api'
import type { FinoraNotification } from './types'

const severityLabel = { INFO: 'Informativa', WARNING: 'Atenção', CRITICAL: 'Crítica' }
const severityBadge = { INFO: 'badge-info', WARNING: 'badge-warning', CRITICAL: 'badge-negative' }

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
        <Link className="btn btn-secondary" to={notification.route} onClick={() => read.mutate(notification.id)}>{notification.type === 'RECURRING_CONFIRM_POSTED' ? 'Confirmar' : 'Ver origem'}</Link>
        <button className="btn btn-ghost" disabled={busy} onClick={() => (notification.unread ? read : unread).mutate(notification.id)}>
          {notification.unread ? 'Marcar como lida' : 'Marcar como não lida'}
        </button>
        {notification.dismissed ? (
          <button className="btn btn-ghost" disabled={busy || notification.resolvedAt != null} onClick={() => restore.mutate(notification.id)}>Restaurar</button>
        ) : (
          <button className="btn btn-ghost" disabled={busy} onClick={() => dismiss.mutate(notification.id)}>Dispensar</button>
        )}
        {notification.resolvedAt == null && (
          <button className="btn btn-ghost" disabled={busy} aria-label={`Adiar ${notification.title} por um dia`}
            onClick={() => snooze.mutate({ id: notification.id, until: new Date(Date.now() + 86_400_000).toISOString() })}>
            Adiar 1 dia
          </button>
        )}
      </div>
    </article>
  )
}
