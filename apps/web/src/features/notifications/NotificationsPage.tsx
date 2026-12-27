import { useState } from 'react'
import PageHeader from '../../components/PageHeader'
import { EmptyState, ErrorState, LoadingCards, writeFailure } from '../../components/states'
import { useNotifications, useReadAllNotifications, useUnreadCount } from './api'
import NotificationItem from './NotificationItem'
import type { NotificationFilter } from './types'
import './notifications.css'

const filters: Array<[NotificationFilter, string]> = [
  ['ACTIVE', 'Ativas'], ['UNREAD', 'Não lidas'], ['SNOOZED', 'Adiadas'],
  ['DISMISSED', 'Dispensadas'], ['RESOLVED', 'Resolvidas'], ['ALL', 'Todas'],
]

export default function NotificationsPage() {
  const [filter, setFilter] = useState<NotificationFilter>('ACTIVE')
  const [page, setPage] = useState(0)
  const notifications = useNotifications(filter, page, 20)
  const unread = useUnreadCount()
  const readAll = useReadAllNotifications()
  return (
    <>
      <PageHeader title="Notificações" description={`${unread.data?.count ?? 0} não lidas. O histórico não altera seus registros financeiros.`} />
      <div className="notification-toolbar">
        <div className="notification-filters" role="group" aria-label="Filtrar notificações">
          {filters.map(([value, label]) => (
            <button key={value} className={`btn ${filter === value ? 'btn-primary' : 'btn-secondary'}`}
              aria-pressed={filter === value} onClick={() => { setFilter(value); setPage(0) }}>{label}</button>
          ))}
        </div>
        <div className="notification-read-all">
          <button className="btn btn-secondary" disabled={readAll.isPending} onClick={() => readAll.mutate()}>Marcar todas como lidas</button>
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
            <button type="button" className="btn btn-secondary" onClick={() => { setFilter('ALL'); setPage(0) }}>Ver todas</button>
          ) : undefined}
        />
      ) : (
        <section className="notification-list" aria-label="Histórico de notificações">
          {notifications.data.content.map((item) => <NotificationItem key={item.id} notification={item} />)}
        </section>
      )}
      {notifications.data && notifications.data.totalPages > 1 && (
        <nav className="notification-pagination" aria-label="Paginação das notificações">
          <button className="btn btn-secondary" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Anterior</button>
          <span>Página {page + 1} de {notifications.data.totalPages}</span>
          <button className="btn btn-secondary" disabled={page + 1 >= notifications.data.totalPages} onClick={() => setPage((p) => p + 1)}>Próxima</button>
        </nav>
      )}
    </>
  )
}
