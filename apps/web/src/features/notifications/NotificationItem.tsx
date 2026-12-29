import { cn } from 'cn'
import { useEffect } from 'react'
import { Link } from 'react-router-dom'
import Money from '../../components/Money'
import { writeFailure } from '../../components/states'
import { Badge } from '../../components/ui/badge'
import { Button, buttonVariants } from '../../components/ui/button'
import { formatDate } from '../../lib/format'
import { WRAPS } from '../../components/buttonClasses'
import { useDismissNotification, useReadNotification, useRestoreNotification, useSnoozeNotification, useUnreadNotification } from './api'
import type { FinoraNotification } from './types'

const severityLabel = { INFO: 'Informativa', WARNING: 'Atenção', CRITICAL: 'Crítica' }
const severityTone = {
  INFO: 'bg-(--info-soft) text-(--info)',
  WARNING: 'bg-warning-soft text-warning',
  CRITICAL: 'bg-destructive-soft text-destructive',
}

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
  // Each refusal stands until its own action is tried again (`mutate` clears
  // only that one) or the item shows it done; other buttons leave it alone.
  const refusals = actions.filter(({ mutation, done }) => mutation.isError && !done)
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
          <Badge className={severityTone[notification.severity]}>{severityLabel[notification.severity]}</Badge>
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
      <div className="notification-actions" data-kit="">
        <Link className={cn(buttonVariants({ variant: 'outline' }), WRAPS, 'no-underline')} to={notification.route} onClick={() => read.mutate(notification.id)}>{notification.type === 'RECURRING_CONFIRM_POSTED' ? 'Confirmar' : 'Ver origem'}</Link>
        <Button type="button" variant="ghost" className={WRAPS} disabled={busy} onClick={() => (notification.unread ? read : unread).mutate(notification.id)}>
          {notification.unread ? 'Marcar como lida' : 'Marcar como não lida'}
        </Button>
        {notification.dismissed ? (
          <Button type="button" variant="ghost" className={WRAPS} disabled={busy || notification.resolvedAt != null} onClick={() => restore.mutate(notification.id)}>Restaurar</Button>
        ) : (
          <Button type="button" variant="ghost" className={WRAPS} disabled={busy} onClick={() => dismiss.mutate(notification.id)}>Dispensar</Button>
        )}
        {notification.resolvedAt == null && (
          <Button type="button" variant="ghost" className={WRAPS} disabled={busy} aria-label={`Adiar ${notification.title} por um dia`}
            onClick={() => snooze.mutate({ id: notification.id, until: new Date(Date.now() + 86_400_000).toISOString() })}>
            Adiar 1 dia
          </Button>
        )}
      </div>
      {refusals.map(({ mutation, name, failed }) => (
        <p key={name} ref={reveal} className="field-error notification-refusal" role="alert">
          {writeFailure(failed, name, mutation.error)}
        </p>
      ))}
    </article>
  )
}
