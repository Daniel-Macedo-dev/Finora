import 'fake-indexeddb/auto'
import { onlineManager, QueryClientProvider, useMutation, useQuery } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_ME_KEY } from '../features/auth/api'
import RequireAuth from '../features/auth/RequireAuth'
import type { AuthUser } from '../features/auth/types'
import { api, ApiError } from '../lib/api'
import { createQueryClient } from './connection'
import { resetCoordination } from './outbox/coordination'
import { setOfflineUnlocked } from './session'
import { useVault, VaultProvider } from './VaultProvider'
import { createVault, unlockVault } from './vaultCrypto'
import { deleteVault, loadVault, saveVault } from './vaultStorage'

/**
 * Locking the copy of a connected, still valid session keeps the screen the
 * person is on, while what only the copy held leaves the app. Any doubt about
 * the session empties the cache instead.
 */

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

const server = {
  account: accountA,
  /** What every read of the app's data answers, told apart per path. */
  figure: 'da cópia',
  down: false,
  posts: [] as string[],
  /** A save waits for this before it is answered. */
  savesAfter: Promise.resolve(),
}

async function answer(input: unknown, init?: RequestInit): Promise<Response> {
  const path = String(input).replace(/^\/api/, '')
  if (server.down) throw new TypeError('Failed to fetch')
  if (path === '/auth/me') return json(server.account)
  if (init?.method === 'POST') {
    server.posts.push(`${path} ${String(init.body)}`)
    await server.savesAfter
    return json({ id: 1 })
  }
  return json([`${path.split('?')[0]} ${server.figure}`])
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  setOfflineUnlocked(false)
  Object.assign(server, {
    account: accountA,
    figure: 'da cópia',
    down: false,
    posts: [],
    savesAfter: Promise.resolve(),
  })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal('fetch', vi.fn(answer))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

/** A page with a figure from the API and a form being filled. */
function Page() {
  const vault = useVault()
  const accounts = useQuery({ queryKey: ['accounts'], queryFn: () => api.get<string[]>('/accounts') })
  // Read by the screen, but not asked for by it.
  const goals = useQuery({
    queryKey: ['goals'],
    queryFn: () => api.get<string[]>('/goals'),
    enabled: false,
  })
  const [name, setName] = useState('')
  const save = useMutation({ mutationFn: () => api.post('/goals', { name }) })
  if (accounts.isPending) return <p>Carregando a página</p>
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        save.mutate()
      }}
    >
      <p data-testid="figure">{accounts.data?.join()}</p>
      <p data-testid="unasked">{goals.data?.join()}</p>
      <label>
        Nome
        <input value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <button type="submit">Salvar</button>
      <button type="button" onClick={vault.lock}>Bloquear dados offline</button>
      {save.isSuccess && <p>Salvo</p>}
      {save.isError && <p>Não salvou</p>}
    </form>
  )
}

/** As main.tsx does. */
function mount() {
  const ref = {} as { vault: ReturnType<typeof useVault> }
  function Probe() {
    ref.vault = useVault()
    return null
  }
  const client = createQueryClient({
    queries: { retry: false, staleTime: 30_000 },
    onQueryError: (error) => {
      if (error instanceof ApiError && error.isUnauthenticated) client.setQueryData(AUTH_ME_KEY, null)
    },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <VaultProvider>
        <Probe />
        <MemoryRouter initialEntries={['/contas']}>
          <Routes>
            <Route path="/login" element={<p>Tela de entrada</p>} />
            <Route path="/contas" element={<RequireAuth><Page /></RequireAuth>} />
          </Routes>
        </MemoryRouter>
      </VaultProvider>
    </QueryClientProvider>,
  )
  return { client, ref, view }
}

type Tab = ReturnType<typeof mount>

const figure = () => screen.getByTestId('figure')
const unasked = () => screen.getByTestId('unasked')
const field = () => screen.getByLabelText<HTMLInputElement>('Nome')

/** The copy open and connected, its figures on screen, the form half filled. */
async function filling() {
  const tab = mount()
  await waitFor(() => expect(tab.ref.vault.state).toBe('ABSENT'))
  await screen.findByLabelText('Nome')
  await act(async () => {
    await tab.ref.vault.enable(accountA, password)
  })
  await waitFor(() => expect(figure()).toHaveTextContent('/accounts da cópia'))
  await waitFor(() => expect(unasked()).toHaveTextContent('/goals da cópia'))
  fireEvent.change(field(), { target: { value: 'Reserva de emerg' } })
  // From here on the server answers something the copy never held.
  server.figure = 'da API'
  return { ...tab, input: field() }
}

const settle = () => act(async () => {
  await new Promise((resolve) => setTimeout(resolve, 30))
})

/** Runs the timer `start` arms, without waiting for it. */
async function after(minutes: number, start: () => void) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  act(start)
  await act(async () => {
    await vi.advanceTimersByTimeAsync(minutes * 60_000)
  })
  vi.useRealTimers()
}

const locks = {
  'the background lock': () =>
    after(5, () => {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
    }),
  'the inactivity lock': () => after(15, () => void fireEvent.keyDown(window, { key: 'a' })),
  'the lock button': async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Bloquear dados offline' }))
  },
}

/** Every answer the cache holds, the session aside. */
function cached({ client }: Tab): string {
  return JSON.stringify(
    client
      .getQueryCache()
      .getAll()
      .filter((query) => query.queryKey[0] !== AUTH_ME_KEY[0])
      .map((query) => query.state.data ?? null),
  )
}

describe('a connected session whose copy locks', () => {
  it.each(Object.entries(locks))(
    'keeps the form and what was typed: %s',
    async (_name, lock) => {
      const tab = await filling()

      await lock()

      expect(tab.ref.vault.state).toBe('LOCKED')
      expect(screen.getByLabelText('Nome')).toBe(tab.input)
      expect(tab.input).toHaveValue('Reserva de emerg')
      await waitFor(() => expect(figure()).toHaveTextContent('/accounts da API'))
      expect(screen.getByLabelText('Nome')).toBe(tab.input)
    },
  )

  it('keeps the form past the inactivity limit armed before the background lock', async () => {
    const tab = await filling()

    // The key press arms the inactivity timer under the same clock as the other.
    await after(20, () => {
      fireEvent.keyDown(window, { key: 'a' })
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
      document.dispatchEvent(new Event('visibilitychange'))
    })

    expect(tab.ref.vault.state).toBe('LOCKED')
    expect(screen.getByLabelText('Nome')).toBe(tab.input)
    expect(tab.input).toHaveValue('Reserva de emerg')
  })

  it('saves the form filled before the lock exactly once', async () => {
    await filling()
    await locks['the background lock']()

    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))

    await screen.findByText('Salvo')
    await settle()
    expect(server.posts).toEqual(['/goals {"name":"Reserva de emerg"}'])
  })

  it('takes the answer to a save that was on its way', async () => {
    let release = () => {}
    server.savesAfter = new Promise((resolve) => (release = resolve))
    const tab = await filling()
    fireEvent.click(screen.getByRole('button', { name: 'Salvar' }))
    await waitFor(() => expect(server.posts).toHaveLength(1))

    await locks['the lock button']()
    expect(tab.client.getMutationCache().getAll()).toHaveLength(1)
    await act(async () => release())

    await screen.findByText('Salvo')
    await settle()
    expect(server.posts).toHaveLength(1)
    expect(screen.queryByText('Não salvou')).not.toBeInTheDocument()
  })

  it('waits for a read already on its way instead of asking twice', async () => {
    const tab = await filling()
    let release = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    const asked = vi.fn(async (input: unknown, init?: RequestInit) => {
      if (String(input) === '/api/accounts') await held
      return answer(input, init)
    })
    vi.stubGlobal('fetch', asked)
    act(() => void tab.client.refetchQueries({ queryKey: ['accounts'] }))

    await locks['the lock button']()
    await act(async () => release())

    await waitFor(() => expect(figure()).toHaveTextContent('/accounts da API'))
    expect(asked.mock.calls.filter(([input]) => input === '/api/accounts')).toHaveLength(1)
    expect(screen.getByLabelText('Nome')).toBe(tab.input)
  })

  it('leaves no key and nothing that only the copy held', async () => {
    const tab = await filling()
    // Read from the API after the copy was: one key the copy also has, one not.
    act(() => {
      tab.client.setQueryData(['commitments'], ['lido depois'], { updatedAt: Date.now() + 1_000 })
      tab.client.setQueryData(['reports'], ['relatório'])
    })
    expect(tab.client.getQueryData(['wishlist'])).toEqual(['/wishlist da cópia'])
    expect(tab.client.getQueryData(['settings'])).toEqual(['/settings da cópia'])

    await locks['the lock button']()
    await waitFor(() => expect(unasked()).toHaveTextContent('/goals da API'))
    await waitFor(() => expect(figure()).toHaveTextContent('/accounts da API'))

    expect(cached(tab)).not.toContain('da cópia')
    expect(tab.client.getQueryData(['wishlist'])).toBeUndefined()
    expect(tab.client.getQueryData(['settings'])).toBeUndefined()
    expect(tab.client.getQueryData(['commitments'])).toEqual(['lido depois'])
    expect(tab.client.getQueryData(['reports'])).toEqual(['relatório'])
    expect(tab.ref.vault.owner).toBeNull()
    expect(tab.ref.vault.entries).toEqual([])
    await act(async () => {
      await tab.ref.vault.resync()
      await expect(tab.ref.vault.replay()).resolves.toBeNull()
    })
    expect(tab.ref.vault.owner).toBeNull()
    await act(async () => {
      await expect(tab.ref.vault.unlock('senha-errada-mesmo', true)).rejects.toThrow()
    })
    expect(tab.ref.vault.owner).toBeNull()
  })
})

describe('a lock in doubt about the session empties the cache', () => {
  async function emptied(tab: Tab) {
    await locks['the lock button']()
    expect(tab.ref.vault.state).toBe('LOCKED')
    expect(tab.ref.vault.owner).toBeNull()
    expect(cached(tab)).not.toContain('da cópia')
    expect(tab.client.getQueryData(AUTH_ME_KEY)).toBeUndefined()
  }

  it('with the copy opened offline, asking for the offline password again', async () => {
    const first = await filling()
    act(() => first.ref.vault.lock())
    first.view.unmount()
    server.down = true
    const tab = mount()
    await screen.findByLabelText('Senha offline')
    await act(async () => {
      await tab.ref.vault.unlock(password, false)
    })
    await waitFor(() => expect(figure()).toHaveTextContent('/accounts da cópia'))

    fireEvent.click(screen.getByRole('button', { name: 'Bloquear dados offline' }))

    expect(await screen.findByLabelText('Senha offline')).toBeInTheDocument()
    expect(screen.queryByText(/da cópia/)).not.toBeInTheDocument()
    expect(cached(tab)).not.toContain('da cópia')
  })

  it('with the browser offline', async () => {
    const tab = await filling()
    act(() => onlineManager.setOnline(false))

    await emptied(tab)
  })

  it('after a failed read of the account', async () => {
    const tab = await filling()
    await act(async () => {
      await tab.client
        .fetchQuery({
          queryKey: AUTH_ME_KEY,
          queryFn: () => Promise.reject(new Error('503')),
          staleTime: 0,
        })
        .catch(() => {})
    })
    expect(tab.client.getQueryState(AUTH_ME_KEY)?.status).toBe('error')

    await emptied(tab)
  })

  it('with a copy an older version prepared', async () => {
    const first = await filling()
    act(() => first.ref.vault.lock())
    first.view.unmount()
    const { payload } = await unlockVault((await loadVault())!, password)
    const older = { ...payload }
    delete older.ownViews
    await saveVault((await createVault(older, password)).encrypted)
    server.figure = 'da cópia'
    const tab = mount()
    await waitFor(() => expect(tab.ref.vault.state).toBe('LOCKED'))
    await act(async () => {
      await tab.ref.vault.unlock(password, true)
    })

    await emptied(tab)
  })
})

describe('a session that changed without this tab having heard', () => {
  it('empties the cache when the server refuses the queue of another account', async () => {
    const tab = await filling()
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
    act(() => void tab.client.setQueryData(['reports'], ['relatório da Ana']))
    // The account check still names the owner; the batch is what is refused.
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) =>
      String(input).endsWith('/offline-sync/mutations')
        ? json({ code: 'SYNC_ACCOUNT_MISMATCH', detail: 'Outra conta.' }, 409)
        : answer(input, init),
    ))

    await act(async () => {
      await tab.ref.vault.replay()
    })
    await settle()

    expect(tab.ref.vault.state).toBe('LOCKED')
    expect(tab.client.getQueryData(['reports'])).toBeUndefined()
  })

  const ended = () => json({ code: 'AUTH_UNAUTHENTICATED' }, 401)
  const onSessionCheck = (path: string) => path === '/api/auth/me'

  it.each([
    ['another account signed in elsewhere', onSessionCheck, () => json(accountB), accountB],
    ['the session ended elsewhere', onSessionCheck, ended, null],
    ['the session ended on the server', () => true, ended, null],
  ])('learns it after a lock and keeps nothing: %s', async (_name, refuses, respond, account) => {
    const tab = await filling()
    act(() => void tab.client.setQueryData(['reports'], ['relatório da Ana']))
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) =>
      refuses(String(input)) ? respond() : answer(input, init),
    ))

    await locks['the lock button']()
    await settle()

    expect(tab.client.getQueryData(AUTH_ME_KEY)).toEqual(account)
    expect(tab.client.getQueryData(['reports'])).toBeUndefined()
    expect(cached(tab)).not.toContain('da cópia')
  })

  it('keeps the screen when the server cannot say whose session it is', async () => {
    const tab = await filling()
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) =>
      String(input) === '/api/auth/me' ? json({}, 503) : answer(input, init),
    ))

    await locks['the lock button']()
    await settle()

    expect(screen.getByLabelText('Nome')).toBe(tab.input)
    expect(tab.client.getQueryData(AUTH_ME_KEY)).toEqual(accountA)
  })
})

describe('after the session ended or changed hands, a lock keeps nothing', () => {
  it.each([
    ['the session ended', null],
    ['another account signed in', accountB],
  ])('%s', async (_name, account) => {
    const tab = await filling()
    server.account = account ?? accountA
    act(() => void tab.client.setQueryData(AUTH_ME_KEY, account))
    await settle()

    act(() => tab.ref.vault.lock())
    await settle()

    expect(tab.ref.vault.state).toBe('LOCKED')
    expect(tab.ref.vault.owner).toBeNull()
    expect(cached(tab)).not.toContain('da cópia')
    expect(screen.queryByText(/da cópia/)).not.toBeInTheDocument()
  })
})
