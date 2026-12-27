import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../lib/api'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import { setOfflineUnlocked } from '../../offline/session'
import { unlockVault } from '../../offline/vaultCrypto'
import { deleteVault, loadVault } from '../../offline/vaultStorage'
import { VaultProvider, useVault } from '../../offline/VaultProvider'
import { AUTH_ME_KEY, useCurrentUser, useLogin } from '../auth/api'
import type { AuthUser } from '../auth/types'
import OfflineSyncPage from './OfflineSyncPage'
import { useReplayTriggers } from './useReplayTriggers'

/**
 * The offline copy and the session cookie of a shared computer. The cookie is
 * the browser's, not the tab's: it can end or become another account while this
 * tab still remembers the previous one. Real provider, page and transport; only
 * the server is a double.
 */

const password = 'senha-local-segura'
const message =
  'A sessão aberta no Finora pertence a outra conta. A cópia offline permaneceu bloqueada e não foi mesclada.'
const accountA: AuthUser = {
  id: 7,
  displayName: 'Ana',
  username: 'ana',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const accountB: AuthUser = { ...accountA, id: 8, displayName: 'Bia', username: 'bia' }

interface Batch {
  ownerUserId?: number
  mutations: Array<{ clientMutationId: string; resourceType: string; operation: string }>
}

const server = {
  cookie: null as AuthUser | null,
  /** How `/auth/me` fails, when it does. */
  sessionFailure: null as 'network' | 500 | null,
  /** Runs right after `/auth/me` has been answered: another tab, mid-sync. */
  afterSessionRead: null as (() => void) | null,
  /** The sync endpoint answers 500, applying nothing. */
  mutationsDown: false,
  posts: [] as Batch[],
  created: [] as Array<{ account: number; clientMutationId: string }>,
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

async function answer(input: unknown, init?: RequestInit): Promise<Response> {
  const url = String(input)
  if (url.endsWith('/auth/login')) {
    const { username } = JSON.parse(String(init?.body)) as { username: string }
    server.cookie = username === 'ana' ? accountA : accountB
    return json(server.cookie)
  }
  if (url.endsWith('/auth/me')) {
    if (server.sessionFailure === 'network') throw new TypeError('Failed to fetch')
    if (server.sessionFailure === 500) return json({}, 500)
    const response = server.cookie ? json(server.cookie) : json({}, 401)
    server.afterSessionRead?.()
    return response
  }
  if (url.endsWith('/offline-sync/mutations')) {
    const batch = JSON.parse(String(init?.body)) as Batch
    server.posts.push(batch)
    if (server.mutationsDown) return json({}, 500)
    const account = server.cookie
    if (!account) return json({}, 401)
    if (batch.ownerUserId != null && batch.ownerUserId !== account.id) {
      return json({ code: 'SYNC_ACCOUNT_MISMATCH', detail: 'Outra conta.' }, 409)
    }
    return json({
      results: batch.mutations.map((mutation) => {
        server.created.push({ account: account.id, clientMutationId: mutation.clientMutationId })
        return {
          clientMutationId: mutation.clientMutationId,
          resourceType: mutation.resourceType,
          operation: mutation.operation,
          status: 'APPLIED',
          clientResourceId: null,
          resourceId: 42,
          version: 0,
          result: { id: 42 },
          conflict: null,
          error: null,
        }
      }),
    })
  }
  // The reads that tell whose cookie they were made with: one of the dataset,
  // and views only a screen asks for.
  if (url.endsWith('/goals') || url.includes('/wishlist/') || url.includes('month=2025-01')) {
    return json([{ of: server.cookie?.username }])
  }
  return json([])
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  Object.assign(server, {
    cookie: accountA,
    sessionFailure: null,
    afterSessionRead: null,
    mutationsDown: false,
    posts: [],
    created: [],
  })
  vi.stubGlobal('fetch', vi.fn(answer))
})

afterEach(() => {
  // Module state: a failed offline case must not leave the next one refusing writes.
  setOfflineUnlocked(false)
  vi.unstubAllGlobals()
})

function Triggers() {
  useReplayTriggers()
  return null
}

/** One browser tab: its own query cache over the shared cookie and storage. */
function tab({ automatic = false, page = true } = {}) {
  const ref = {} as { vault: ReturnType<typeof useVault>; login: ReturnType<typeof useLogin> }
  function Probe() {
    ref.vault = useVault()
    ref.login = useLogin()
    useCurrentUser()
    return null
  }
  // The staleTime of the application; `/auth/me` keeps its own five minutes.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 }, mutations: { retry: false } },
  })
  client.setQueryData(AUTH_ME_KEY, accountA)
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider>
          <Probe />
          {automatic && <Triggers />}
          {page && (
            <MemoryRouter>
              <OfflineSyncPage />
            </MemoryRouter>
          )}
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  return { client, ref }
}

type Tab = ReturnType<typeof tab>

async function openCopyOfA(options?: Parameters<typeof tab>[0]) {
  const context = tab(options)
  await waitFor(() => expect(context.ref.vault.state).toBe('ABSENT'))
  await act(async () => {
    await context.ref.vault.enable(accountA, password)
  })
  return context
}

async function queueGoal({ ref }: Tab) {
  await act(async () => {
    await ref.vault.queue({
      resourceType: 'GOAL',
      operation: 'CREATE',
      clientResourceId: 'goal-1',
      baseVersion: null,
      payload: { name: 'Reserva da Ana' },
      label: 'Reserva da Ana',
    })
  })
}

async function withPendingGoal() {
  const context = await openCopyOfA()
  await queueGoal(context)
  return context
}

async function signIn({ ref, client }: Tab, account: AuthUser) {
  act(() => ref.login.mutate({ username: account.username, password: 'x' } as never))
  await waitFor(() =>
    expect(client.getQueryData<AuthUser>(AUTH_ME_KEY)?.id).toBe(account.id),
  )
}

async function storedQueue() {
  const { payload } = await unlockVault((await loadVault())!, password)
  return payload.outbox.filter((entry) => entry.status !== 'APPLIED')
}

const untouched = { status: 'PENDING', attemptCount: 0, lastError: null, conflict: null }

async function unlockAndSyncAsA(context: Tab) {
  await act(async () => {
    await context.ref.vault.unlock(password, true)
  })
  await act(async () => {
    await context.ref.vault.replay()
  })
  await act(async () => {
    await context.ref.vault.replay()
  })
}

/** Every way a copy can be open. */
const openCopies = [
  { connection: 'online', autoSync: false },
  { connection: 'online', autoSync: true },
  { connection: 'offline', autoSync: false },
  { connection: 'offline', autoSync: true },
]

const sessionChanges = [
  { change: 'ends and the other account signs in', endsFirst: true },
  { change: 'becomes the other account at once', endsFirst: false },
]

describe('A1: the session changes on the same tab while the copy is open', () => {
  it.each(openCopies.flatMap((copy) => sessionChanges.map((change) => ({ ...copy, ...change }))))(
    'locks an $connection copy, automatic sync $autoSync, when the session $change',
    async ({ connection, autoSync, endsFirst }) => {
      const offline = connection === 'offline'
      // Online with automatic sync, an entry only stays queued when sending it failed.
      const failedSend = !offline && autoSync
      // No RequireAuth here: nothing asks the copy to reconcile.
      const context = await openCopyOfA({ automatic: true })
      const { client, ref } = context
      await act(async () => {
        await ref.vault.setAutoSync(autoSync)
      })
      if (offline) {
        act(() => ref.vault.lock())
        client.setQueryData(AUTH_ME_KEY, accountA)
        await act(async () => {
          await ref.vault.unlock(password, false)
        })
      }
      server.mutationsDown = failedSend
      await queueGoal(context)
      if (failedSend) {
        await waitFor(() => expect(ref.vault.counts.retryable).toBe(1))
        await waitFor(() => expect(ref.vault.replaying).toBe(false))
      }
      expect(ref.vault.state).toBe(offline ? 'UNLOCKED_OFFLINE' : 'UNLOCKED_ONLINE')
      expect(ref.vault.autoSync).toBe(autoSync)
      expect(server.posts).toHaveLength(failedSend ? 1 : 0)
      const [entry] = ref.vault.entries
      const queued = await storedQueue()
      expect(queued).toHaveLength(1)

      if (endsFirst) {
        // What the application does on a 401 of any protected query.
        server.cookie = null
        act(() => {
          client.setQueryData(AUTH_ME_KEY, null)
        })
        expect(ref.vault.state).toBe('LOCKED')
        await signIn(context, accountB)
      } else if (offline) {
        // A copy open offline lets no sign-in out: the session is read again.
        server.cookie = accountB
        await act(async () => {
          await client.refetchQueries({ queryKey: AUTH_ME_KEY })
        })
      } else {
        await signIn(context, accountB)
      }

      expect(ref.vault.state).toBe('LOCKED')
      expect(ref.vault.entries).toHaveLength(0)
      expect(ref.vault.owner).toBeNull()
      expect(screen.queryByText('Reserva da Ana')).not.toBeInTheDocument()
      if (!endsFirst) expect(screen.getByRole('alert')).toHaveTextContent(message)
      await act(async () => {
        await expect(ref.vault.discard(entry.clientMutationId)).rejects.toThrow()
      })
      expect(await storedQueue()).toEqual(queued)
      expect(server.posts).toHaveLength(failedSend ? 1 : 0)
      // The answer about the account that is signed in now stays.
      expect(client.getQueryData(AUTH_ME_KEY)).toEqual(accountB)

      server.mutationsDown = false
      await signIn(context, accountA)
      await unlockAndSyncAsA(context)
      await waitFor(async () => expect(await storedQueue()).toHaveLength(0))
      expect(server.created).toEqual([{ account: 7, clientMutationId: entry.clientMutationId }])
    },
  )

  it('leaves no typed password in the unlock form for the next account', async () => {
    const user = userEvent.setup()
    const { client, ref } = await withPendingGoal()
    act(() => ref.vault.lock())
    client.setQueryData(AUTH_ME_KEY, accountA)
    await user.type(screen.getByLabelText('Senha offline'), password)
    await user.click(screen.getByRole('button', { name: 'Desbloquear cópia offline' }))
    await screen.findByRole('button', { name: 'Sincronizar agora' }, { timeout: 10_000 })

    server.cookie = null
    act(() => {
      client.setQueryData(AUTH_ME_KEY, null)
    })

    expect(await screen.findByLabelText('Senha offline')).toHaveValue('')
  })
})

describe('A2: another account signed in on another tab', () => {
  it('sends nothing on "Sincronizar agora" and keeps the entry pending', async () => {
    const user = userEvent.setup()
    const { ref } = await withPendingGoal()
    server.cookie = accountB

    await user.click(screen.getByRole('button', { name: 'Sincronizar agora' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(ref.vault.state).toBe('LOCKED')
    expect(server.posts).toEqual([])
    expect(await storedQueue()).toMatchObject([untouched])
  })

  it('sends nothing through automatic sync either', async () => {
    const context = await openCopyOfA({ automatic: true })
    server.cookie = accountB

    await queueGoal(context)

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(context.ref.vault.state).toBe('LOCKED')
    expect(server.posts).toEqual([])
    expect(await storedQueue()).toMatchObject([untouched])
  })

  it.each([
    ['manual', false],
    ['automatic', true],
  ])(
    'keeps the queue as it was when the server refuses the %s batch',
    async (_name, automatic) => {
      const user = userEvent.setup()
      const context = await openCopyOfA({ automatic })
      // The account changes between the question and the send.
      server.afterSessionRead = () => {
        server.cookie = accountB
      }

      await queueGoal(context)
      if (!automatic) {
        await user.click(screen.getByRole('button', { name: 'Sincronizar agora' }))
      }

      expect(await screen.findByRole('alert')).toHaveTextContent(message)
      expect(context.ref.vault.state).toBe('LOCKED')
      expect(server.posts).toHaveLength(1)
      expect(server.posts[0].ownerUserId).toBe(7)
      expect(server.created).toEqual([])
      expect(await storedQueue()).toMatchObject([untouched])
    },
  )

  it('locks without sending when the session has ended meanwhile', async () => {
    const user = userEvent.setup()
    const { ref, client } = await withPendingGoal()
    server.cookie = null

    await user.click(screen.getByRole('button', { name: 'Sincronizar agora' }))

    await waitFor(() => expect(ref.vault.state).toBe('LOCKED'))
    expect(client.getQueryData(AUTH_ME_KEY)).toBeNull()
    expect(server.posts).toEqual([])
    expect(await storedQueue()).toMatchObject([untouched])
  })
})

describe('A3: a failed /auth/me is not an account change', () => {
  it.each([
    ['a network error', 'network' as const],
    ['a 500', 500 as const],
  ])('leaves the copy and the queue as they were after %s', async (_name, failure) => {
    const { client, ref } = await withPendingGoal()
    server.sessionFailure = failure

    await act(async () => {
      await client.refetchQueries({ queryKey: AUTH_ME_KEY })
    })
    expect(client.getQueryState(AUTH_ME_KEY)?.status).toBe('error')
    expect(ref.vault.state).toBe('UNLOCKED_ONLINE')
    expect(await storedQueue()).toMatchObject([untouched])

    await act(async () => {
      await ref.vault.replay()
    })
    expect(ref.vault.state).toBe('UNLOCKED_ONLINE')
    expect(server.created).toHaveLength(1)
  })
})

describe('A4: the same account again', () => {
  it('keeps the queue when the owner signs in again and sends it once', async () => {
    const context = await withPendingGoal()

    await signIn(context, accountA)

    expect(context.ref.vault.state).toBe('UNLOCKED_ONLINE')
    await act(async () => {
      await context.ref.vault.replay()
    })
    await act(async () => {
      await context.ref.vault.replay()
    })
    expect(server.created).toHaveLength(1)
  })

  it('sends the queue once from two tabs of the same account', async () => {
    const first = await withPendingGoal()
    const second = tab({ page: false })
    await waitFor(() => expect(second.ref.vault.state).toBe('LOCKED'))
    await act(async () => {
      await second.ref.vault.unlock(password, true)
    })
    expect(second.ref.vault.entries).toHaveLength(1)

    await act(async () => {
      await first.ref.vault.replay()
    })
    await act(async () => {
      await second.ref.vault.replay()
    })

    expect(server.posts).toHaveLength(1)
    expect(server.created).toHaveLength(1)
    expect(second.ref.vault.state).toBe('UNLOCKED_ONLINE')
    expect(second.ref.vault.entries).toHaveLength(0)
  })
})

describe('preparing a copy when the account cannot be confirmed', () => {
  const unconfirmed =
    'Não foi possível confirmar a conta conectada, então nada foi salvo. Tente novamente.'
  const failures: Array<[string, 'network' | 500]> = [
    ['a network error', 'network'],
    ['a 500', 500],
  ]

  it.each(failures)('creates none after %s', async (_name, failure) => {
    const context = tab()
    await waitFor(() => expect(context.ref.vault.state).toBe('ABSENT'))
    server.cookie = accountB
    server.sessionFailure = failure

    await act(async () => {
      await expect(context.ref.vault.enable(accountA, password)).rejects.toThrow(unconfirmed)
    })

    expect(await loadVault()).toBeNull()
    expect(context.ref.vault.state).toBe('ABSENT')
    expect(context.client.getQueryData(AUTH_ME_KEY)).toEqual(accountA)
  })

  it.each(failures)(
    'leaves the stored record and the open copy as they were on a refresh after %s',
    async (_name, failure) => {
      const { ref } = await openCopyOfA()
      const stored = await loadVault()
      server.cookie = accountB
      server.sessionFailure = failure

      await act(async () => {
        await expect(ref.vault.refresh(accountA, password)).rejects.toThrow(unconfirmed)
      })

      expect(await loadVault()).toStrictEqual(stored)
      expect(ref.vault.state).toBe('UNLOCKED_ONLINE')
      expect(ref.vault.owner?.id).toBe(accountA.id)
    },
  )

  it('does not store on the next try what the unconfirmed one had read', async () => {
    const context = tab()
    await waitFor(() => expect(context.ref.vault.state).toBe('ABSENT'))
    server.cookie = accountB
    server.sessionFailure = 500
    await act(async () => {
      await expect(context.ref.vault.enable(accountA, password)).rejects.toThrow(unconfirmed)
    })

    server.cookie = accountA
    server.sessionFailure = null
    await act(async () => {
      await context.ref.vault.enable(accountA, password)
    })

    const { payload } = await unlockVault((await loadVault())!, password)
    expect(payload.queries.find((query) => query.queryKey[0] === 'goals')?.data).toEqual([
      { of: 'ana' },
    ])
  })
})

describe('preparing a copy over what screens had cached', () => {
  /** Views the preparation does not ask for by itself. */
  const views: Array<[readonly unknown[], string]> = [
    [['wishlist', 5], '/wishlist/5'],
    [['wishlist', 5, 'price-history', 0], '/wishlist/5/price-history?page=0'],
    [['budgets', '2025-01'], '/budgets?month=2025-01'],
  ]

  it.each(['enable', 'refresh'] as const)(
    'stores on %s nothing another account cookie had answered',
    async (how) => {
      const context = how === 'refresh' ? await openCopyOfA() : tab()
      const { client, ref } = context
      if (how === 'enable') await waitFor(() => expect(ref.vault.state).toBe('ABSENT'))
      server.cookie = accountB
      await act(async () => {
        for (const [queryKey, path] of views) {
          await client.fetchQuery({ queryKey, queryFn: () => api.get(path) })
        }
        // Put there with no way to ask for it again.
        client.setQueryData(['dashboard', '2025-01'], [{ of: 'bia' }])
      })
      server.cookie = accountA

      await act(async () => {
        await ref.vault[how](accountA, password)
      })

      const { payload } = await unlockVault((await loadVault())!, password)
      expect(JSON.stringify(payload.queries)).not.toContain('bia')
      // The views are still prepared, read again as the owner's.
      for (const [queryKey] of views) {
        expect(
          payload.queries.find((query) => JSON.stringify(query.queryKey) === JSON.stringify(queryKey))
            ?.data,
        ).toEqual([{ of: 'ana' }])
      }
    },
  )

  it('keeps on refresh the saved views that it cannot read again', async () => {
    const { client, ref } = tab()
    await waitFor(() => expect(ref.vault.state).toBe('ABSENT'))
    await act(async () => {
      for (const [queryKey, path] of views) {
        await client.fetchQuery({ queryKey, queryFn: () => api.get(path) })
      }
      await ref.vault.enable(accountA, password)
    })
    act(() => ref.vault.lock())
    client.setQueryData(AUTH_ME_KEY, accountA)
    await act(async () => {
      await ref.vault.unlock(password, true)
    })
    // What the app holds for them now is not the copy's: one has no reader, and
    // the reader of another fails when asked again.
    client.setQueryData(['wishlist', 5], [{ of: 'bia' }])
    let asked = 0
    await act(async () => {
      await client.fetchQuery({
        queryKey: ['budgets', '2025-01'],
        queryFn: async () => {
          if (asked++) throw new Error('unreachable')
          return [{ of: 'bia' }]
        },
        staleTime: 0,
      })
      await ref.vault.refresh(accountA, password)
    })

    expect(asked).toBe(2)
    const { payload } = await unlockVault((await loadVault())!, password)
    for (const [queryKey] of views) {
      expect(
        payload.queries.find((query) => JSON.stringify(query.queryKey) === JSON.stringify(queryKey))
          ?.data,
      ).toEqual([{ of: 'ana' }])
    }
  })
})

describe('preparing a copy when the cached account is no longer the session', () => {
  it('creates none with what the other account was answered', async () => {
    const context = tab()
    await waitFor(() => expect(context.ref.vault.state).toBe('ABSENT'))
    server.cookie = accountB

    await act(async () => {
      await expect(context.ref.vault.enable(accountA, password)).rejects.toThrow(message)
    })

    expect(await loadVault()).toBeNull()
    expect(context.ref.vault.state).toBe('ABSENT')
    expect(context.client.getQueryData(AUTH_ME_KEY)).toEqual(accountB)
  })

  it('leaves the stored record alone on a refresh', async () => {
    const { ref } = await openCopyOfA()
    const stored = await loadVault()
    server.cookie = accountB

    await act(async () => {
      await expect(ref.vault.refresh(accountA, password)).rejects.toThrow(message)
    })

    expect(await loadVault()).toStrictEqual(stored)
    expect(ref.vault.state).toBe('LOCKED')
    expect(ref.vault.owner).toBeNull()
  })
})
