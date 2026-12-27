import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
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

type ItemState = Pick<FinoraNotification, 'unread' | 'dismissed'>

/**
 * `offered`: the row has the button, which is also when the item does not yet
 * show the action done. `path` and `makes` are what the server does with it.
 */
const ACTIONS = [
  { button: 'Marcar como lida', item: {}, said: 'Não foi possível marcar como lida: Recusado.',
    path: 'read', makes: { unread: false }, offered: (item: ItemState) => item.unread },
  { button: 'Marcar como não lida', item: { unread: false }, said: 'Não foi possível marcar como não lida: Recusado.',
    path: 'unread', makes: { unread: true }, offered: (item: ItemState) => !item.unread },
  { button: 'Dispensar', item: {}, said: 'Não foi possível dispensar: Recusado.',
    path: 'dismiss', makes: { dismissed: true }, offered: (item: ItemState) => !item.dismissed },
  { button: 'Restaurar', item: { dismissed: true }, said: 'Não foi possível restaurar: Recusado.',
    path: 'restore', makes: { dismissed: false }, offered: (item: ItemState) => item.dismissed },
  { button: 'Adiar Fatura a vencer por um dia', item: {}, said: 'Não foi possível adiar: Recusado.',
    path: 'snooze', makes: { snoozed: true }, offered: () => true },
]

/** Everything in a row that writes. The link reads the item, as its button does. */
const CONTROLS = [
  ...ACTIONS.map((action) => ({
    label: action.button,
    role: 'button',
    // The snooze label carries the title, which changes here with each write.
    name: action.path === 'snooze' ? /^Adiar .* por um dia$/ : action.button,
    action,
    offered: action.offered,
  })),
  { label: 'Ver origem', role: 'link', name: 'Ver origem', action: ACTIONS[0], offered: () => true },
]

const STATES: ItemState[] = [
  { unread: true, dismissed: false },
  { unread: false, dismissed: false },
  { unread: true, dismissed: true },
  { unread: false, dismissed: true },
]

/** Each control refused, then each other one a single row can offer with it. */
const PAIRS = CONTROLS.flatMap((first) =>
  CONTROLS.flatMap((then) => {
    const state = STATES.find((item) => first.action.offered(item) && then.offered(item))
    return state ? [{ first, then, state, titles: `${first.label}, then ${then.label}` }] : []
  }),
)

/** With the whole run loading the machine, a first render can outlast the default waits. */
const FIRST_RENDER = 10_000
const SLOW_START = { timeout: FIRST_RENDER + 5_000 }

/**
 * A server whose item moves on by another route. The first write is refused,
 * when `answer` is called if `held`; "Marcar todas como lidas" succeeds.
 * Returns once the list has loaded.
 */
async function movingServer(ui: React.ReactElement, initial: Partial<FinoraNotification>, { held = false } = {}) {
  let item = { ...base, ...initial }
  let refused = false
  let answer = () => undefined as void
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST') {
        if (url.endsWith('/read-all')) {
          item = { ...item, unread: false }
          return json({})
        }
        refused = true
        const refusal = () => json({ detail: 'Recusado.' }, 409)
        if (!held) return refusal()
        return new Promise<Response>((resolve) => {
          answer = () => resolve(refusal())
        })
      }
      if (url.includes('unread-count')) return json({ count: 1 })
      if (url.includes('/notifications')) {
        return json({ content: [item], page: 0, size: 20, totalElements: 1, totalPages: 1 })
      }
      return json({})
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByRole('article', undefined, { timeout: FIRST_RENDER })
  /** What a refresh brings, with a new title to tell it has been drawn. */
  let refreshes = 0
  const refresh = async (change: Partial<FinoraNotification> = {}) => {
    refreshes += 1
    item = { ...item, ...change, title: `Fatura a vencer ${refreshes}` }
    await act(() => client.invalidateQueries({ queryKey: ['notifications'] }))
    await screen.findByRole('heading', { name: item.title })
  }
  return {
    user: userEvent.setup(),
    refresh,
    answer: () => answer(),
    wasAsked: () => refused,
  }
}

/**
 * A server that refuses while `refusing`, and otherwise does what was asked.
 * Returns once the list has loaded.
 */
async function obeyingServer(ui: React.ReactElement, initial: ItemState) {
  let item = { ...base, ...initial }
  let accepted = 0
  const server = { refusing: true, refused: 0 }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST') {
        if (server.refusing) {
          server.refused += 1
          return json({ detail: 'Recusado.' }, 409)
        }
        accepted += 1
        const action = ACTIONS.find(({ path }) => url.endsWith(`/${path}`))
        // A new title tells that the answer has been drawn.
        item = { ...item, ...action?.makes, title: `Fatura a vencer ${accepted}` }
        return json(item)
      }
      if (url.includes('unread-count')) return json({ count: 1 })
      if (url.includes('/notifications')) {
        return json({ content: [item], page: 0, size: 20, totalElements: 1, totalPages: 1 })
      }
      return json({})
    }),
  )
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
  const row = await screen.findByRole('article', undefined, { timeout: FIRST_RENDER })
  const user = userEvent.setup()
  return {
    row,
    server,
    press: ({ role, name }: (typeof CONTROLS)[number]) => user.click(within(row).getByRole(role, { name })),
    drawn: () => within(row).findByRole('heading', { name: `Fatura a vencer ${accepted}` }),
    said: () => within(row).queryAllByRole('alert').map((alert) => alert.textContent),
    state: () => item,
  }
}

describe.each([
  ['the page', <NotificationsPage key="page" />],
  ['the bell panel', <NotificationPanel key="bell" onClose={() => undefined} />],
])('refusals of one row, on %s', SLOW_START, (_, ui) => {
  it.each(PAIRS)('$titles accepted: only the same action, or the item showing it done, takes the refusal', async ({ first, then, state }) => {
    const { row, server, press, drawn, said, state: now } = await obeyingServer(ui, state)
    await press(first)
    await within(row).findByRole('alert')

    server.refusing = false
    await press(then)
    await drawn()

    const stays = then.action !== first.action && first.action.offered(now())
    await waitFor(() => expect(said()).toEqual(stays ? [first.action.said] : []))
  })

  it.each(PAIRS.filter(({ first, then }) => first.action !== then.action))('$titles refused: each is said unless the item shows it done', async ({ first, then, state }) => {
    const { row, server, press, said } = await obeyingServer(ui, state)
    await press(first)
    await within(row).findByRole('alert')

    await press(then)

    // The buttons come back once the second answer is in.
    await waitFor(() => expect(server.refused).toBe(2))
    await waitFor(() => within(row).getAllByRole('button').forEach((button) => expect(button).toBeEnabled()))
    // Only the link on a read item asks for what is already so.
    const expected = [first, then].filter(({ action }) => action.offered(state)).map(({ action }) => action.said)
    await waitFor(() => expect(said().sort()).toEqual(expected.sort()))
  })
})

const OVERTAKEN = [
  { button: 'Marcar como lida', initial: { unread: true }, done: { unread: false } },
  { button: 'Marcar como não lida', initial: { unread: false }, done: { unread: true } },
  { button: 'Dispensar', initial: { dismissed: false }, done: { dismissed: true } },
  { button: 'Restaurar', initial: { dismissed: true }, done: { dismissed: false } },
]

describe.each([
  ['the page', <NotificationsPage key="page" />],
  ['the bell panel', <NotificationPanel key="bell" onClose={() => undefined} />],
])('a refusal the item may have overtaken, on %s', SLOW_START, (_, ui) => {
  it.each(OVERTAKEN)('$button: goes once the item shows it done, and stays gone', async ({ button, initial, done }) => {
    const { user, refresh } = await movingServer(ui, initial)
    await user.click(await screen.findByRole('button', { name: button }))
    await screen.findByRole('alert')

    await refresh(done)

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()

    await refresh(initial)

    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it.each(OVERTAKEN)('$button: stays through a refresh that changes nothing of it', async ({ button, initial }) => {
    const { user, refresh } = await movingServer(ui, initial)
    await user.click(await screen.findByRole('button', { name: button }))
    await screen.findByRole('alert')

    await refresh()

    expect(screen.getByRole('alert')).toHaveTextContent('Recusado.')
  })

  it.each(OVERTAKEN)('$button: is not said when the item shows it done before the answer', async ({ button, initial, done }) => {
    const { user, refresh, answer, wasAsked } = await movingServer(ui, initial, { held: true })
    await user.click(await screen.findByRole('button', { name: button }))
    await waitFor(() => expect(wasAsked()).toBe(true))
    await refresh(done)

    await act(async () => answer())

    // The buttons come back once the answer is in.
    await waitFor(() => expect(screen.getByRole('button', { name: /^Marcar como (não )?lida$/ })).toBeEnabled())
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

it('a refused "Marcar como lida" goes once "Marcar todas como lidas" reads the item', SLOW_START, async () => {
  const { user } = await movingServer(<NotificationsPage />, {})
  await user.click(await screen.findByRole('button', { name: 'Marcar como lida' }))
  await within(screen.getByRole('article')).findByRole('alert')

  await user.click(screen.getByRole('button', { name: 'Marcar todas como lidas' }))

  await screen.findByRole('button', { name: 'Marcar como não lida' })
  expect(screen.queryByRole('alert')).not.toBeInTheDocument()
})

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
