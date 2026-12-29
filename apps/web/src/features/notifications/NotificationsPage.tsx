import { useState } from 'react'
import PageHeader from '../../components/PageHeader'
import Pagination from '../../components/Pagination'
import Segmented, { type SegmentedOption } from '../../components/Segmented'
import { EmptyState, ErrorState, LoadingCards, writeFailure } from '../../components/states'
import { Button } from '../../components/ui/button'
import { WRAPS } from '../../components/buttonClasses'
import { useNotifications, useReadAllNotifications, useUnreadCount } from './api'
import NotificationItem from './NotificationItem'
import type { NotificationFilter } from './types'
import { unreadText } from './unreadText'
import './notifications.css'

const filters: Array<SegmentedOption<NotificationFilter>> = [
  { value: 'ACTIVE', label: 'Ativas' }, { value: 'UNREAD', label: 'Não lidas' }, { value: 'SNOOZED', label: 'Adiadas' },
  { value: 'DISMISSED', label: 'Dispensadas' }, { value: 'RESOLVED', label: 'Resolvidas' }, { value: 'ALL', label: 'Todas' },
]

export default function NotificationsPage() {
  const [filter, setFilter] = useState<NotificationFilter>('ACTIVE')
  const [page, setPage] = useState(0)
  const notifications = useNotifications(filter, page, 20)
  const unread = useUnreadCount()
  const readAll = useReadAllNotifications()
  const choose = (value: NotificationFilter) => { setFilter(value); setPage(0) }
  return (
    <>
      <PageHeader title="Notificações" description={`${unreadText(unread.data?.count ?? 0)}. O histórico não altera seus registros financeiros.`} />
      <div className="notification-toolbar">
        {/* Each option as wide as its label: stretched alike, the long ones spill out. */}
        <Segmented label="Filtrar notificações" options={filters} value={filter} onChange={choose} className="[&>button]:flex-none" />
        <div className="notification-read-all" data-kit="">
          <Button type="button" variant="outline" className={WRAPS} disabled={readAll.isPending} onClick={() => readAll.mutate()}>Marcar todas como lidas</Button>
          {readAll.isError && (
            <p className="field-error notification-refusal" role="alert">
              {writeFailure('Não foi possível marcar todas como lidas', 'Marcar todas como lidas', readAll.error)}
            </p>
          )}
        </div>
      </div>
      {notifications.isPending ? <LoadingCards variant="rows" count={4} /> : notifications.isError ? (
        <ErrorState error={notifications.error} onRetry={() => notifications.refetch()} />
      ) : notifications.data.content.length === 0 ? (
        <EmptyState
          title="Nenhuma notificação neste filtro"
          description="Quando algo pedir a sua atenção, como uma conta recorrente vencida, aparece aqui."
          action={filter !== 'ALL' ? (
            <span className="contents" data-kit="">
              <Button type="button" variant="outline" className={WRAPS} onClick={() => choose('ALL')}>Ver todas</Button>
            </span>
          ) : undefined}
        />
      ) : (
        <section className="notification-list" aria-label="Histórico de notificações">
          {notifications.data.content.map((item) => <NotificationItem key={item.id} notification={item} />)}
        </section>
      )}
      {notifications.data && (
        <Pagination page={page} totalPages={notifications.data.totalPages} onChange={setPage} />
      )}
    </>
  )
}
