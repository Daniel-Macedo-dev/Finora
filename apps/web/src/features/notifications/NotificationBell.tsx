import { useQueryClient } from '@tanstack/react-query'
import { Bell } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { deliverBrowserClaims } from './browserNotifications'
import { useSyncNotifications, useUnreadCount } from './api'
import NotificationPanel from './NotificationPanel'
import { unreadText } from './unreadText'
import './notifications.css'

export default function NotificationBell() {
  const [open, setOpen] = useState(false)
  const unread = useUnreadCount()
  const { mutate: syncNotifications } = useSyncNotifications()
  const navigate = useNavigate()
  const client = useQueryClient()
  const bell = useRef<HTMLButtonElement>(null)
  const synchronizing = useRef(false)
  const synchronize = useCallback(() => {
    if (document.hidden || synchronizing.current) return
    synchronizing.current = true
    syncNotifications(undefined, {
      // With no claim there is no alert; the inbox keeps the notification.
      onSuccess: () => void deliverBrowserClaims(navigate, client).catch(() => undefined),
      onSettled: () => { synchronizing.current = false },
    })
  }, [client, navigate, syncNotifications])
  const closePanel = useCallback(() => {
    setOpen(false)
    window.requestAnimationFrame(() => bell.current?.focus())
  }, [])
  useEffect(() => {
    synchronize()
    const interval = window.setInterval(synchronize, 5 * 60_000)
    const onFocus = () => synchronize()
    window.addEventListener('focus', onFocus)
    return () => { window.clearInterval(interval); window.removeEventListener('focus', onFocus) }
  }, [synchronize])
  // A read that failed after the count on screen: that count is no longer current.
  const failed = unread.data === undefined ? unread.isError : unread.errorUpdatedAt > unread.dataUpdatedAt
  const known = unread.data !== undefined && !failed
  const count = known ? unread.data.count : 0
  const label = count ? `Notificações: ${unreadText(count)}`
    : known ? 'Notificações: nenhuma não lida'
      : failed ? 'Notificações: a contagem não carregou' : 'Notificações'
  return (
    <div className="notification-bell-wrap">
      {/* The kit's reset is for the button alone: the panel is not on the kit. */}
      <span className="contents" data-kit="">
        <Button ref={bell} variant="ghost" size="icon" className="relative"
          aria-label={label}
          aria-expanded={open} onClick={() => setOpen((value) => !value)}>
          <Bell aria-hidden="true" />
          {count > 0 && (
            <Badge className="absolute -top-2 -right-2 min-w-5 tabular-nums" aria-hidden="true">
              {count > 99 ? '99+' : count}
            </Badge>
          )}
        </Button>
      </span>
      {open && <NotificationPanel onClose={closePanel} />}
    </div>
  )
}
