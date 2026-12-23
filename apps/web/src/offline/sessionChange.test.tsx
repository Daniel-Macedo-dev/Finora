import 'fake-indexeddb/auto'
import { QueryClientProvider, useQuery } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  AUTH_ME_KEY,
  useChangePassword,
  useLogout,
  useUpdateProfile,
} from '../features/auth/api'
import LoginPage from '../features/auth/LoginPage'
import RequireAuth from '../features/auth/RequireAuth'
import type { AuthUser } from '../features/auth/types'
import { api, ApiError } from '../lib/api'
import { createQueryClient } from './connection'
import { resetCoordination } from './outbox/coordination'
import { setOfflineUnlocked } from './session'
import { useVault, VaultProvider } from './VaultProvider'
import { createVault, unlockVault } from './vaultCrypto'
import { deleteVault, loadVault } from './vaultStorage'

/**
 * Work that began under one session publishes nothing once the session changed:
 * each writer is held until after each event, next to a control without it.
 */

vi.mock('./vaultCrypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./vaultCrypto')>()
  return {
    ...actual,
    createVault: vi.fn(actual.createVault),
    unlockVault: vi.fn(actual.unlockVault),
  }
})
const crypto = await vi.importActual<typeof import('./vaultCrypto')>('./vaultCrypto')

const password = 'senha-local-segura'
const accountA: AuthUser = {
  id: 7,
  displayName: 'Ana',
  username: 'ana',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const accountB: AuthUser = { ...accountA, id: 8, displayName: 'Bia', username: 'bia' }

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
const refused = () => json({ code: 'AUTH_UNAUTHENTICATED', detail: 'Sessão encerrada.' }, 401)

function gate() {
  let open = () => {}
  const wait = new Promise<void>((resolve) => (open = resolve))
  return { wait, open: () => open() }
}

type Answer = () => Response | Promise<Response>

const server = {
  account: accountA,
  /** What a path answers instead of the usual. */
  answers: new Map<string, Answer>(),
  asked: [] as string[],
  down: false,
}

async function answer(input: unknown, init?: RequestInit): Promise<Response> {
  const path = String(input).replace(/^\/api/, '')
  server.asked.push(path)
  if (server.down) throw new TypeError('Failed to fetch')
  const own = server.answers.get(path)
  if (own) return own()
  if (path === '/auth/me') return json(server.account)
  if (path === '/offline-sync/mutations') {
    return json(accepted(init))
  }
  return json([])
}

function accepted(init?: RequestInit) {
  const { mutations } = JSON.parse(String(init?.body)) as {
    mutations: { clientMutationId: string; resourceType: string; operation: string }[]
  }
  return {
    results: mutations.map((mutation) => ({
      ...mutation,
      status: 'APPLIED',
      clientResourceId: 'goal-1',
      resourceId: 41,
      version: 0,
      result: null,
      conflict: null,
      error: null,
    })),
  }
}

/** Holds `path` until the returned gate opens, then answers it. */
function hold(path: string, respond: Answer) {
  const held = gate()
  server.answers.set(path, async () => {
    server.answers.delete(path)
    await held.wait
    return respond()
  })
  return { asked: () => waitFor(() => expect(server.asked).toContain(path)), release: held.open }
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  setOfflineUnlocked(false)
  Object.assign(server, { account: accountA, answers: new Map(), asked: [], down: false })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal('fetch', vi.fn(answer))
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(createVault).mockReset().mockImplementation(crypto.createVault)
  vi.mocked(unlockVault).mockReset().mockImplementation(crypto.unlockVault)
})

/** As main.tsx does. */
function appClient() {
  const client = createQueryClient({
    queries: { retry: false },
    onQueryError: (error) => {
      if (error instanceof ApiError && error.isUnauthenticated) client.setQueryData(AUTH_ME_KEY, null)
    },
  })
  return client
}

function mount() {
  const ref = {} as {
    vault: ReturnType<typeof useVault>
    profile: ReturnType<typeof useUpdateProfile>
    secret: ReturnType<typeof useChangePassword>
    logout: ReturnType<typeof useLogout>
  }
  function Probe() {
    ref.vault = useVault()
    ref.profile = useUpdateProfile()
    ref.secret = useChangePassword()
    ref.logout = useLogout()
    return null
  }
  const client = appClient()
  client.setQueryData(AUTH_ME_KEY, accountA)
  render(
    <QueryClientProvider client={client}>
      <VaultProvider>
        <Probe />
      </VaultProvider>
    </QueryClientProvider>,
  )
  return { client, ref }
}

type Tab = ReturnType<typeof mount>

async function ready() {
  const tab = mount()
  await waitFor(() => expect(tab.ref.vault.state).toBe('ABSENT'))
  return tab
}

const session = ({ client }: Tab) => client.getQueryData<AuthUser | null>(AUTH_ME_KEY)

function learn({ client }: Tab, account: AuthUser | null) {
  server.account = account ?? server.account
  act(() => void client.setQueryData(AUTH_ME_KEY, account))
}

interface SessionEvent {
  name: string
  happen(tab: Tab): void
  /** The session once it has happened. */
  after: AuthUser | null
}

const E1: SessionEvent = { name: 'the session ends', happen: (tab) => learn(tab, null), after: null }
const E2: SessionEvent = {
  name: 'it ends and the same account returns',
  happen: (tab) => {
    learn(tab, null)
    learn(tab, accountA)
  },
  after: accountA,
}
const E3: SessionEvent = {
  name: 'it ends and another account signs in',
  happen: (tab) => {
    learn(tab, null)
    learn(tab, accountB)
  },
  after: accountB,
}

const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 30))
})

describe.each([
  ['the account check', '/auth/me'],
  ['the download', '/goals'],
])('a 401 on %s of a preparation, answered late', (_name, path) => {
  async function prepare(event?: SessionEvent) {
    const tab = await ready()
    const held = hold(path, refused)
    let run!: Promise<unknown>
    act(() => {
      run = tab.ref.vault.enable(accountA, password).catch((error: unknown) => error)
    })
    await held.asked()
    event?.happen(tab)
    await act(async () => {
      held.release()
      await run
    })
    return tab
  }

  it('control: ends the session that asked', async () => {
    const tab = await prepare()

    // The account check reads a 401 as nobody signed in; so does a query.
    expect(session(tab)).toBeNull()
    expect(await loadVault()).toBeNull()
  })

  it.each([E2, E3])('leaves the newer session when $name', async (event) => {
    const tab = await prepare(event)

    expect(session(tab)).toEqual(event.after)
    expect(await loadVault()).toBeNull()
  })
})

/** Holds the encryption of the next copy; `release` lets it finish. */
function holdEncryption() {
  const held = gate()
  vi.mocked(createVault).mockClear()
  vi.mocked(createVault).mockImplementation(async (...args) => {
    await held.wait
    return crypto.createVault(...args)
  })
  return { asked: () => waitFor(() => expect(createVault).toHaveBeenCalled()), release: held.open }
}

describe('a copy being encrypted', () => {
  async function prepare(how: 'enable' | 'refresh', event?: SessionEvent) {
    const tab = await ready()
    if (how === 'refresh') {
      await act(async () => {
        await tab.ref.vault.enable(accountA, password)
      })
      // Locked, so that only the preparation itself can notice the session.
      act(() => tab.ref.vault.lock())
      act(() => void tab.client.setQueryData(AUTH_ME_KEY, accountA))
    }
    const stored = await loadVault()
    const held = holdEncryption()
    let run!: Promise<unknown>
    act(() => {
      run = tab.ref.vault[how](accountA, password).catch((error: unknown) => error)
    })
    await held.asked()
    event?.happen(tab)
    await act(async () => {
      held.release()
      await run
    })
    return { tab, stored }
  }

  it.each(['enable', 'refresh'] as const)('control: %s opens the copy', async (how) => {
    const { tab } = await prepare(how)

    expect(tab.ref.vault.state).toBe('UNLOCKED_ONLINE')
  })

  it.each(
    (['enable', 'refresh'] as const).flatMap((how) => [E1, E2].map((event) => ({ how, event }))),
  )('keeps no key on $how when $event.name', async ({ how, event }) => {
    const { tab, stored } = await prepare(how, event)

    expect(tab.ref.vault.state).toBe(how === 'enable' ? 'ABSENT' : 'LOCKED')
    expect(tab.ref.vault.owner).toBeNull()
    expect(await loadVault()).toStrictEqual(stored)
    expect(session(tab)).toEqual(event.after)
  })
})

describe('a copy being unlocked', () => {
  async function unlock(event?: SessionEvent) {
    const tab = await ready()
    await act(async () => {
      await tab.ref.vault.enable(accountA, password)
    })
    act(() => tab.ref.vault.lock())
    act(() => void tab.client.setQueryData(AUTH_ME_KEY, accountA))
    const held = gate()
    vi.mocked(unlockVault).mockClear()
    vi.mocked(unlockVault).mockImplementation(async (...args) => {
      await held.wait
      return crypto.unlockVault(...args)
    })
    let run!: Promise<unknown>
    act(() => {
      run = tab.ref.vault.unlock(password, true).catch((error: unknown) => error)
    })
    await waitFor(() => expect(unlockVault).toHaveBeenCalled())
    event?.happen(tab)
    await act(async () => {
      held.open()
      await run
    })
    return tab
  }

  it('control: opens', async () => {
    const tab = await unlock()

    expect(tab.ref.vault.state).toBe('UNLOCKED_ONLINE')
  })

  it.each([E1, E3])('keeps no key when $name', async (event) => {
    const tab = await unlock(event)

    expect(tab.ref.vault.state).toBe('LOCKED')
    expect(tab.ref.vault.owner).toBeNull()
  })
})

const saves = [
  {
    name: 'the profile',
    path: '/profile',
    send: ({ ref }: Tab) => ref.profile.mutate({ displayName: 'Ana Maria' }),
  },
  {
    name: 'the password',
    path: '/profile/password',
    send: ({ ref }: Tab) =>
      ref.secret.mutate({ currentPassword: 'senha-atual', newPassword: 'nova-senha' }),
  },
]

describe.each(saves)('the answer to a save of $name, answered late', ({ path, send }) => {
  /** B as this answer has it, older than what a sign-in since then says. */
  const answered: AuthUser = { ...accountB, displayName: 'Bia de antes' }

  /** The answer names B: the cookie changed hands before the server read it. */
  async function save(event?: SessionEvent) {
    const tab = await ready()
    act(() => void tab.client.setQueryData(['goals'], ['Meta']))
    const held = hold(path, () => json(answered))
    act(() => send(tab))
    await held.asked()
    event?.happen(tab)
    act(() => void tab.client.setQueryData(['goals'], ['Meta de agora']))
    await act(async () => {
      held.release()
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    return tab
  }

  it('control: names the session, and the previous account leaves the cache', async () => {
    const tab = await save()

    expect(session(tab)).toEqual(answered)
    expect(tab.client.getQueryData(['goals'])).toBeUndefined()
  })

  it.each([E2, E3])('writes nothing when $name', async (event) => {
    const tab = await save(event)

    expect(session(tab)).toEqual(event.after)
    expect(tab.client.getQueryData(['goals'])).toEqual(['Meta de agora'])
  })
})

describe('the answer to a logout, answered late', () => {
  async function logOut(respond: Answer, event?: SessionEvent) {
    const tab = await ready()
    const held = hold('/auth/logout', respond)
    act(() => tab.ref.logout.mutate())
    await held.asked()
    event?.happen(tab)
    await act(async () => {
      held.release()
      await new Promise((resolve) => setTimeout(resolve, 30))
    })
    return tab
  }

  const answers = [
    ['accepted', () => new Response(null, { status: 204 })],
    ['refused', refused],
  ] as const

  it.each(answers)('control: signs out when %s', async (_name, respond) => {
    const tab = await logOut(respond)

    expect(session(tab)).toBeNull()
  })

  it.each(
    answers.flatMap(([name, respond]) => [E2, E3].map((event) => ({ name, respond, event }))),
  )('keeps the newer login when $name and $event.name', async ({ respond, event }) => {
    const tab = await logOut(respond, event)

    expect(session(tab)).toEqual(event.after)
  })

  it('still clears what is cached when the session ended on its own meanwhile', async () => {
    const tab = await ready()
    act(() => void tab.client.setQueryData(['goals'], ['Meta']))
    const held = hold('/auth/logout', () => new Response(null, { status: 204 }))
    act(() => tab.ref.logout.mutate())
    await held.asked()
    learn(tab, null)
    await act(async () => {
      held.release()
      await new Promise((resolve) => setTimeout(resolve, 30))
    })

    expect(session(tab)).toBeNull()
    expect(tab.client.getQueryData(['goals'])).toBeUndefined()
  })
})

describe('the answer to a queue send', () => {
  async function replay(event?: SessionEvent) {
    const tab = await ready()
    await act(async () => {
      await tab.ref.vault.enable(accountA, password)
    })
    await act(async () => {
      await tab.ref.vault.queue({
        resourceType: 'GOAL',
        operation: 'CREATE',
        clientResourceId: 'goal-1',
        baseVersion: null,
        payload: { name: 'Reserva' },
        label: 'Reserva',
      })
    })
    const held = gate()
    let posted: RequestInit | undefined
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      if (!String(input).endsWith('/offline-sync/mutations')) return answer(input, init)
      posted = init
      await held.wait
      return json(accepted(init))
    }))
    let run!: Promise<unknown>
    act(() => {
      run = tab.ref.vault.replay()
    })
    await waitFor(() => expect(posted).toBeDefined())
    event?.happen(tab)
    await act(async () => {
      held.open()
      await run
    })
    return tab
  }

  it.each([['control: no event', undefined], [E1.name, E1]])(
    'records what the server accepted: %s',
    async (_name, event) => {
      await replay(event)

      const { payload } = await crypto.unlockVault((await loadVault())!, password)
      expect(payload.outbox.filter((entry) => entry.status !== 'APPLIED')).toEqual([])
      expect(payload.resourceMappings).toMatchObject([{ serverId: 41 }])
    },
  )
})

describe('a refresh of /auth/me that names another account', () => {
  it('drops what was cached for the one before', async () => {
    const tab = await ready()
    act(() => void tab.client.setQueryData(['goals'], ['Meta da Ana']))
    server.account = accountB

    await act(async () => {
      await tab.client.fetchQuery({ queryKey: AUTH_ME_KEY, queryFn: () => api.get('/auth/me') })
    })

    expect(tab.client.getQueryData(['goals'])).toBeUndefined()
  })

  it.each([
    ['a first read', (tab: Tab) => tab.client.removeQueries({ queryKey: AUTH_ME_KEY })],
    ['a cleared cache', (tab: Tab) => tab.client.clear()],
  ])('keeps the session of a request across %s of the same account', async (_name, forget) => {
    const tab = await ready()
    const held = hold('/goals', () => json(['Meta']))
    const pending = api.get('/goals')
    await held.asked()

    act(() => {
      forget(tab)
      tab.client.setQueryData(AUTH_ME_KEY, accountA)
    })
    held.release()

    await expect(pending).resolves.toEqual(['Meta'])
  })

  it.each([500, 'network'] as const)('keeps it across a failed read (%s)', async (failure) => {
    const tab = await ready()
    const held = hold('/goals', () => json(['Meta']))
    const pending = api.get('/goals')
    await held.asked()
    server.answers.set('/auth/me', () => {
      if (failure === 'network') throw new TypeError('Failed to fetch')
      return json({}, failure)
    })

    await act(async () => {
      await tab.client
        .fetchQuery({ queryKey: AUTH_ME_KEY, queryFn: () => api.get('/auth/me'), staleTime: 0 })
        .catch(() => undefined)
    })
    held.release()

    await expect(pending).resolves.toEqual(['Meta'])
  })
})

describe('two requests answering 401 together', () => {
  function Screen() {
    useQuery({ queryKey: ['goals'], queryFn: () => api.get('/goals') })
    useQuery({ queryKey: ['accounts'], queryFn: () => api.get('/accounts') })
    return <p>Aplicativo aberto</p>
  }

  async function open() {
    const client = appClient()
    client.setQueryData(AUTH_ME_KEY, accountA)
    render(
      <QueryClientProvider client={client}>
        <VaultProvider>
          <MemoryRouter initialEntries={['/metas']}>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/metas" element={<RequireAuth><Screen /></RequireAuth>} />
            </Routes>
          </MemoryRouter>
        </VaultProvider>
      </QueryClientProvider>,
    )
    return client
  }

  /** Counts the times the session went from an account to nobody. */
  function signOuts(client: ReturnType<typeof appClient>) {
    const seen = { count: 0 }
    let signedIn = true
    client.getQueryCache().subscribe(() => {
      const account = client.getQueryData(AUTH_ME_KEY)
      if (signedIn && account === null) seen.count += 1
      signedIn = account != null
    })
    return seen
  }

  it.each([
    ['two queries', ['/goals', '/accounts']],
    ['a query before the session check', ['/goals', '/auth/me']],
    ['the session check before a query', ['/auth/me', '/goals']],
  ])('signs out once, with no error on the login page: %s', async (_name, order) => {
    const held = order.map((path) => hold(path, refused))
    const client = await open()
    const seen = signOuts(client)
    const refetch = order.includes('/auth/me')
    if (refetch) act(() => void client.refetchQueries({ queryKey: AUTH_ME_KEY }))
    for (const request of held) await request.asked()

    for (const request of held) {
      await act(async () => {
        request.release()
        await new Promise((resolve) => setTimeout(resolve, 30))
      })
    }

    await screen.findByRole('button', { name: 'Entrar' })
    await settle()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(client.getQueryState(AUTH_ME_KEY)?.status).toBe('success')
    expect(seen.count).toBe(1)
  })
})

describe('an offline start over a saved copy', () => {
  it('opens it and goes back online with the same account', async () => {
    const first = await ready()
    await act(async () => {
      await first.ref.vault.enable(accountA, password)
    })
    act(() => first.ref.vault.lock())
    server.down = true
    const tab = mount()
    act(() => tab.client.removeQueries({ queryKey: AUTH_ME_KEY }))
    await waitFor(() => expect(tab.ref.vault.state).toBe('LOCKED'))

    await act(async () => {
      await tab.ref.vault.unlock(password, false)
    })
    expect(tab.ref.vault.state).toBe('UNLOCKED_OFFLINE')

    server.down = false
    await act(async () => {
      await tab.client.fetchQuery({ queryKey: AUTH_ME_KEY, queryFn: () => api.get('/auth/me') })
    })
    act(() => void tab.ref.vault.reconcileOnline(accountA))

    expect(tab.ref.vault.state).toBe('UNLOCKED_ONLINE')
    await expect(api.get('/goals')).resolves.toEqual([])
  })
})
