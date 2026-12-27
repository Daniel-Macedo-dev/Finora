import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import NotificationPanel from './NotificationPanel'
import NotificationsPage from './NotificationsPage'
import type { FinoraNotification } from './types'

/** What the server refuses is said beside the button that asked for it. */

const base: FinoraNotification = {
  id: 1,
  sourceKey: 'note-1',
  type: 'INVOICE_DUE',
  severity: 'WARNING',
  eventDate: '2026-12-22',
  title: 'Fatura a vencer',
  amount: null,
  currency: 'BRL',
  resourceType: 'INVOICE',
  resourceId: 11,
  route: '/credit-cards/1/invoices/11',
  revision: 1,
  unread: true,
  dismissed: false,
  snoozed: false,
  snoozedUntil: null,
  firstSeenAt: '2026-12-15T09:00:00Z',
  lastSeenAt: '2026-12-18T09:00:00Z',
  resolvedAt: null,
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The first write is refused; the ones after it are never answered. */
function setup(ui: React.ReactElement, item: Partial<FinoraNotification> = {}) {
  const writes: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST') {
        writes.push(url)
        return writes.length === 1
          ? json({ detail: 'Recusado.' }, 409)
          : new Promise<Response>(() => undefined)
      }
      if (url.includes('unread-count')) return json({ count: 1 })
      if (url.includes('/notifications')) {
        return json({ content: [{ ...base, ...item }], page: 0, size: 20, totalElements: 1, totalPages: 1 })
      }
      return json({})
    }),
  )
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
  return { user: userEvent.setup(), writes }
}

const ACTIONS = [
  { button: 'Marcar como lida', item: {}, said: 'Não foi possível marcar como lida: Recusado.' },
  { button: 'Marcar como não lida', item: { unread: false }, said: 'Não foi possível marcar como não lida: Recusado.' },
  { button: 'Dispensar', item: {}, said: 'Não foi possível dispensar: Recusado.' },
  { button: 'Restaurar', item: { dismissed: true }, said: 'Não foi possível restaurar: Recusado.' },
  { button: 'Adiar Fatura a vencer por um dia', item: {}, said: 'Não foi possível adiar: Recusado.' },
]

describe('a refused notification action', () => {
  it.each(ACTIONS)('$button: is said in the item, until it is tried again', async ({ button, item, said }) => {
    const { user, writes } = setup(<NotificationsPage />, item)

    await user.click(await screen.findByRole('button', { name: button }))

    const row = screen.getByRole('article')
    expect(await within(row).findByRole('alert')).toHaveTextContent(said)

    await user.click(within(row).getByRole('button', { name: button }))

    await waitFor(() => expect(writes).toHaveLength(2))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('takes back the last refusal when another action of the item is tried', async () => {
    const { user } = setup(<NotificationsPage />)
    await user.click(await screen.findByRole('button', { name: 'Dispensar' }))
    await screen.findByRole('alert')

    await user.click(screen.getByRole('button', { name: 'Marcar como lida' }))

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument())
  })

  it('is said in the bell panel too', async () => {
    const { user } = setup(<NotificationPanel onClose={() => undefined} />)

    await user.click(await screen.findByRole('button', { name: 'Marcar como lida' }))

    expect(await within(screen.getByRole('article')).findByRole('alert')).toHaveTextContent('Recusado.')
  })

  it('"Marcar todas como lidas": is said beside the button, until it is tried again', async () => {
    const { user, writes } = setup(<NotificationsPage />)
    const all = await screen.findByRole('button', { name: 'Marcar todas como lidas' })

    await user.click(all)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Não foi possível marcar todas como lidas: Recusado.')
    expect(alert.parentElement).toContainElement(all)

    await user.click(all)

    await waitFor(() => expect(writes).toHaveLength(2))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
