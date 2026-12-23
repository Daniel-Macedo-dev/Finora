import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_ME_KEY } from '../features/auth/api'
import { ApiError } from '../lib/api'
import { resetCoordination, withWriteLock } from './outbox/coordination'
import type { WireEnvelope, WireResult } from './outbox/replay'
import { VaultProvider, useVault } from './VaultProvider'
import { createVault, resealVault, unlockVault } from './vaultCrypto'
import { deleteVault, loadVault, saveVault } from './vaultStorage'

/** An offline copy belongs to one account and is only opened or sent under it. */

// The real modules, wrapped so a test can act in the middle of one wait.
vi.mock('./vaultStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./vaultStorage')>()
  return { ...actual, loadVault: vi.fn(actual.loadVault), saveVault: vi.fn(actual.saveVault) }
})
vi.mock('./vaultCrypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./vaultCrypto')>()
  return {
    ...actual,
    createVault: vi.fn(actual.createVault),
    resealVault: vi.fn(actual.resealVault),
  }
})
const storage = await vi.importActual<typeof import('./vaultStorage')>('./vaultStorage')
const vaultCrypto = await vi.importActual<typeof import('./vaultCrypto')>('./vaultCrypto')

const password = 'senha-local-segura'
const message =
  'A sessão aberta no Finora pertence a outra conta. A cópia offline permaneceu bloqueada e não foi mesclada.'
const accountA = {
  id: 7,
  displayName: 'Ana',
  username: 'ana', hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const accountB = {
  id: 8,
  displayName: 'Bia',
  username: 'bia', hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

function apply(envelopes: WireEnvelope[]): WireResult[] {
  return envelopes.map((envelope, index) => ({
    clientMutationId: envelope.clientMutationId,
    resourceType: envelope.resourceType,
    operation: envelope.operation,
    status: 'APPLIED',
    clientResourceId: null,
    resourceId: 100 + index,
    version: 0,
    result: { id: 100 + index },
    conflict: null,
    error: null,
  }))
}

function harness() {
  const send = vi.fn(async (envelopes: WireEnvelope[]) => apply(envelopes))
  const api = { current: null as ReturnType<typeof useVault> | null }
  function Probe() {
    api.current = useVault()
    return null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <VaultProvider send={send}>
        <Probe />
      </VaultProvider>
    </QueryClientProvider>,
  )
  return { api, client, send }
}

/** Account A with `entries` unsent changes, the copy still open. */
async function openCopyOfA(entries = 1) {
  const context = harness()
  const { api, client } = context
  await waitFor(() => expect(api.current?.state).toBe('ABSENT'))
  client.setQueryData(AUTH_ME_KEY, accountA)
  await act(async () => {
    await api.current!.enable(accountA, password)
  })
  for (let index = 0; index < entries; index += 1) {
    await act(async () => {
      await api.current!.queue({
        resourceType: 'GOAL',
        operation: 'CREATE',
        clientResourceId: `goal-${index}`,
        baseVersion: null,
        payload: { name: `Meta ${index}` },
        label: `Meta ${index}`,
      })
    })
  }
  return context
}

async function lockedCopyOfA(entries = 1) {
  const context = await openCopyOfA(entries)
  act(() => context.api.current!.lock())
  return context
}

async function storedQueue() {
  const { payload } = await unlockVault((await loadVault())!, password)
  return payload.outbox.filter((entry) => entry.status !== 'APPLIED')
}

function cacheSnapshot(client: QueryClient) {
  return client
    .getQueryCache()
    .getAll()
    .map((query) => ({
      key: query.queryKey,
      data: query.state.data,
      updatedAt: query.state.dataUpdatedAt,
    }))
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  // The browser's cookie is A's; preparing a copy asks the server to confirm it.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) =>
      new Response(JSON.stringify(String(input).endsWith('/auth/me') ? accountA : []), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.mocked(loadVault).mockReset()
  vi.mocked(saveVault).mockReset()
  vi.mocked(resealVault).mockReset()
  vi.mocked(createVault).mockReset()
  Reflect.deleteProperty(navigator, 'locks')
})

/** B stays in the cache, but the last read of the session failed. */
async function failedReadOfB(client: QueryClient) {
  client.setQueryData(AUTH_ME_KEY, accountB)
  await client
    .fetchQuery({ queryKey: AUTH_ME_KEY, queryFn: () => Promise.reject(new Error('503')) })
    .catch(() => {})
  expect(client.getQueryState(AUTH_ME_KEY)?.status).toBe('error')
  expect(client.getQueryData(AUTH_ME_KEY)).toEqual(accountB)
}

const goal = {
  resourceType: 'GOAL',
  operation: 'CREATE',
  clientResourceId: 'goal-new',
  baseVersion: null,
  payload: { name: 'Meta nova' },
  label: 'Meta nova',
} as const

/** Starts a replay whose first batch stays in flight until `release` is called. */
async function replayInFlight(context: Awaited<ReturnType<typeof openCopyOfA>>) {
  const { api, send } = context
  let release = () => {}
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  send.mockImplementationOnce(async (envelopes) => {
    await gate
    return apply(envelopes)
  })
  let run: Promise<unknown> = Promise.resolve()
  act(() => {
    run = api.current!.replay()
  })
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
  return async () => {
    await act(async () => {
      release()
      await run
    })
  }
}

describe('unlocking with another account signed in', () => {
  it('keeps the copy locked and leaves the session and the stored record untouched', async () => {
    const { api, client, send } = await lockedCopyOfA()
    client.setQueryData(AUTH_ME_KEY, accountB)
    client.setQueryData(['accounts'], [{ id: 2, name: 'Conta da Bia' }])
    const cached = cacheSnapshot(client)
    const stored = await loadVault()
    vi.mocked(fetch).mockClear()

    await act(async () => {
      await expect(api.current!.unlock(password, true)).rejects.toThrow(message)
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.error).toBe(message)
    expect(api.current!.entries).toHaveLength(0)
    expect(api.current!.owner).toBeNull()
    expect(cacheSnapshot(client)).toEqual(cached)

    // No key stayed behind: there is nothing to re-read the record with.
    await act(async () => {
      await api.current!.resync()
      await expect(api.current!.replay()).resolves.toBeNull()
    })
    expect(api.current!.entries).toHaveLength(0)
    expect(send).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(await loadVault()).toStrictEqual(stored)
  })

  it('gives the owner the complete queue afterwards and sends it once', async () => {
    const { api, client, send } = await lockedCopyOfA(2)
    client.setQueryData(AUTH_ME_KEY, accountB)
    await act(async () => {
      await api.current!.unlock(password, true).catch(() => {})
    })

    client.setQueryData(AUTH_ME_KEY, accountA)
    await act(async () => {
      await api.current!.unlock(password, true)
    })
    expect(api.current!.state).toBe('UNLOCKED_ONLINE')
    expect(api.current!.error).toBeNull()
    expect(api.current!.entries.map((entry) => entry.label)).toEqual(['Meta 0', 'Meta 1'])

    await act(async () => {
      await api.current!.replay()
    })
    await act(async () => {
      await api.current!.replay()
    })
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toHaveLength(2)
    expect(api.current!.entries).toHaveLength(0)
  })
})

describe('replaying after the session became another account', () => {
  it('sends nothing, locks and keeps the queue', async () => {
    const { api, client, send } = await openCopyOfA(2)
    client.setQueryData(AUTH_ME_KEY, accountB)

    await act(async () => {
      await expect(api.current!.replay()).resolves.toBeNull()
    })

    expect(send).not.toHaveBeenCalled()
    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.error).toBe(message)
    expect(api.current!.entries).toHaveLength(0)
    expect(api.current!.replaying).toBe(false)
    expect(await storedQueue()).toHaveLength(2)
  })

  it('stops before the next batch, keeping what the owner already sent as sent', async () => {
    const { api, client, send } = await openCopyOfA(25)
    const queued = api.current!.entries.map((entry) => entry.clientMutationId)
    send.mockImplementationOnce(async (envelopes) => {
      client.setQueryData(AUTH_ME_KEY, accountB)
      return apply(envelopes)
    })

    await act(async () => {
      await api.current!.replay()
    })

    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0][0]).toHaveLength(20)
    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.error).toBe(message)
    expect(await storedQueue()).toHaveLength(5)

    client.setQueryData(AUTH_ME_KEY, accountA)
    await act(async () => {
      await api.current!.unlock(password, true)
    })
    await act(async () => {
      await api.current!.replay()
    })
    expect(send).toHaveBeenCalledTimes(2)
    expect(send.mock.calls[1][0]).toHaveLength(5)
    // Every queued change went out, each of them once.
    const sent = send.mock.calls.flatMap(([envelopes]) =>
      envelopes.map((envelope) => envelope.clientMutationId),
    )
    expect([...sent].sort()).toEqual([...queued].sort())
  })

  it('sends one batch when the other account arrives during the first of two', async () => {
    const { api, client, send } = await openCopyOfA(21)
    send.mockImplementationOnce(async (envelopes) => {
      client.setQueryData(AUTH_ME_KEY, accountB)
      return apply(envelopes)
    })

    await act(async () => {
      await api.current!.replay()
    })

    expect(send).toHaveBeenCalledTimes(1)
    expect(api.current!.state).toBe('LOCKED')
    expect(await storedQueue()).toHaveLength(1)
  })

  it('refuses a cached other account even when its last read failed', async () => {
    const { api, client, send } = await openCopyOfA()
    await failedReadOfB(client)

    await act(async () => {
      await api.current!.replay()
    })

    expect(send).not.toHaveBeenCalled()
    expect(api.current!.state).toBe('LOCKED')
  })

  it('stops when the copy is locked during a batch, although the lock forgets the session', async () => {
    const { api, client, send } = await openCopyOfA(21)
    // Taken during the send: the batch is already marked as sent by then.
    let stored = null as Awaited<ReturnType<typeof loadVault>>
    send.mockImplementationOnce(async (envelopes) => {
      stored = await loadVault()
      client.setQueryData(AUTH_ME_KEY, accountB)
      api.current!.lock()
      return apply(envelopes)
    })

    await act(async () => {
      await api.current!.replay()
    })

    expect(send).toHaveBeenCalledTimes(1)
    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.entries).toHaveLength(0)
    expect(await loadVault()).toStrictEqual(stored)
  })

  it('ends quietly when the copy is locked during the last batch', async () => {
    const { api, send } = await openCopyOfA()
    let stored = null as Awaited<ReturnType<typeof loadVault>>
    send.mockImplementationOnce(async (envelopes) => {
      stored = await loadVault()
      api.current!.lock()
      return apply(envelopes)
    })

    await act(async () => {
      await api.current!.replay()
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.error).toBeNull()
    expect(await loadVault()).toStrictEqual(stored)
  })

  it('says why when the other account signed in after the copy was locked', async () => {
    const { api, client, send } = await openCopyOfA()
    send.mockImplementationOnce(async (envelopes) => {
      api.current!.lock()
      client.setQueryData(AUTH_ME_KEY, accountB)
      return apply(envelopes)
    })

    await act(async () => {
      await api.current!.replay().catch(() => {})
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.error).toBe(message)
    expect(await storedQueue()).toHaveLength(1)
  })

  it('leaves a copy the owner has already reopened exactly as the owner left it', async () => {
    const context = await openCopyOfA(21)
    const { api, send } = context
    const finish = await replayInFlight(context)

    act(() => api.current!.lock())
    await act(async () => {
      await api.current!.unlock(password, true)
    })
    await act(async () => {
      await api.current!.queue(goal)
    })
    const stored = await loadVault()
    await finish()

    expect(send).toHaveBeenCalledTimes(1)
    expect(await loadVault()).toStrictEqual(stored)
    expect(api.current!.state).toBe('UNLOCKED_ONLINE')
    expect(api.current!.entries).toHaveLength(22)
  })

  it('belongs to the copy that was open when asked, not to one reopened during the wait', async () => {
    let grant = () => {}
    const granted = new Promise<void>((resolve) => {
      grant = resolve
    })
    Object.defineProperty(navigator, 'locks', {
      configurable: true,
      value: {
        // Only the replay's turn is held back. A write lock is asked for
        // without options, so the callback is whatever comes last.
        request: async (name: string, ...rest: unknown[]) => {
          if (name === 'finora-offline-sync-replay') await granted
          const work = rest.at(-1) as (lock: object) => unknown
          return work({})
        },
      },
    })
    const { api, send } = await openCopyOfA()
    let run: Promise<unknown> = Promise.resolve()
    act(() => {
      run = api.current!.replay()
    })
    act(() => api.current!.lock())
    await act(async () => {
      await api.current!.unlock(password, true)
    })

    await act(async () => {
      grant()
      await run
    })

    expect(send).not.toHaveBeenCalled()
    expect(api.current!.state).toBe('UNLOCKED_ONLINE')
  })

  it('locks although storing the result failed', async () => {
    const { api, client, send } = await openCopyOfA(21)
    send.mockImplementationOnce(async (envelopes) => {
      client.setQueryData(AUTH_ME_KEY, accountB)
      vi.mocked(saveVault).mockRejectedValueOnce(new Error('quota'))
      return apply(envelopes)
    })

    await act(async () => {
      await api.current!.replay().catch(() => {})
    })

    expect(send).toHaveBeenCalledTimes(1)
    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.error).toBe(message)
    expect(api.current!.entries).toHaveLength(0)
    await act(async () => {
      await api.current!.resync()
    })
    expect(api.current!.entries).toHaveLength(0)
    expect(await storedQueue()).toHaveLength(21)
  })

  it('locks after a transport failure during which the other account arrived', async () => {
    const { api, client, send } = await openCopyOfA(21)
    send.mockImplementationOnce(async () => {
      client.setQueryData(AUTH_ME_KEY, accountB)
      throw new Error('offline')
    })

    await act(async () => {
      await api.current!.replay()
    })

    expect(send).toHaveBeenCalledTimes(1)
    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.error).toBe(message)
    expect(await storedQueue()).toHaveLength(21)
  })

  it.each([
    ['locks', 'lock'],
    ['says why when the other account arrives', 'arrive'],
  ])('stays closed and %s during the save itself', async (_name, event) => {
    const { api, client, send } = await openCopyOfA()
    send.mockImplementationOnce(async (envelopes) => {
      // Installed during the send: the save before it only marks the batch.
      vi.mocked(saveVault).mockImplementationOnce(async (record) => {
        if (event === 'lock') api.current!.lock()
        else client.setQueryData(AUTH_ME_KEY, accountB)
        await storage.saveVault(record)
      })
      return apply(envelopes)
    })

    await act(async () => {
      await api.current!.replay()
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.entries).toHaveLength(0)
    expect(api.current!.owner).toBeNull()
    expect(api.current!.error).toBe(event === 'lock' ? null : message)
    // Accepted and stored: not sent again.
    expect(await storedQueue()).toHaveLength(0)
  })

  it('writes nothing and reports nothing when locked while its result is sealed', async () => {
    const { api } = await openCopyOfA()
    const stored = await loadVault()
    vi.mocked(resealVault).mockImplementationOnce(async (payload, session) => {
      api.current!.lock()
      return vaultCrypto.resealVault(payload, session)
    })

    await act(async () => {
      await expect(api.current!.replay()).resolves.toBeNull()
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(await loadVault()).toStrictEqual(stored)
  })
})

/**
 * Whether anything the provider keeps between renders reaches a CryptoKey. A
 * key has no visible effect of its own, so this looks at what the hooks hold.
 */
function holdsKey(): boolean {
  const seen = new Set<unknown>()
  const reaches = (value: unknown, depth: number): boolean => {
    if (Object.prototype.toString.call(value) === '[object CryptoKey]') return true
    if (depth === 0 || typeof value !== 'object' || value === null || seen.has(value)) return false
    seen.add(value)
    return Object.values(value).some((child) => reaches(child, depth - 1))
  }
  type Fiber = {
    type: unknown
    memoizedState: { memoizedState: unknown; next: unknown } | null
    child: Fiber | null
    sibling: Fiber | null
  }
  const inTree = (fiber: Fiber | null): boolean => {
    if (!fiber) return false
    if (fiber.type === VaultProvider) {
      for (let hook = fiber.memoizedState; hook; hook = hook.next as Fiber['memoizedState']) {
        seen.clear()
        if (reaches(hook.memoizedState, 4)) return true
      }
      return false
    }
    return inTree(fiber.child) || inTree(fiber.sibling)
  }
  return Array.from(document.body.children).some((container) => {
    const root = Object.entries(container).find(([name]) => name.startsWith('__reactContainer$'))?.[1]
    // The container keeps the first host root; the current one is on its state node.
    return root ? inTree((root as { stateNode: { current: Fiber } }).stateNode.current) : false
  })
}

describe('the key once the copy is locked', () => {
  it.each([
    ['the session ends', null],
    ['another account signs in', accountB],
  ])('is not kept when %s with no replay running', async (_name, account) => {
    const { api, client } = await openCopyOfA()
    expect(holdsKey()).toBe(true)

    act(() => void client.setQueryData(AUTH_ME_KEY, account))

    expect(api.current!.state).toBe('LOCKED')
    expect(holdsKey()).toBe(false)
  })

  it('is not kept after a replay the session closed during the send', async () => {
    const context = await openCopyOfA()
    const { api, client } = context
    const finish = await replayInFlight(context)
    act(() => void client.setQueryData(AUTH_ME_KEY, null))

    await finish()

    expect(api.current!.state).toBe('LOCKED')
    // What was sent is still recorded with the run's own key.
    expect(await storedQueue()).toHaveLength(0)
    expect(holdsKey()).toBe(false)
  })
})

describe('a send refused while the stored copy is busy', () => {
  it.each([
    ['401', () => new ApiError(401, 'Não autenticado', 'Sessão encerrada.'), null],
    [
      'SYNC_ACCOUNT_MISMATCH',
      () => new ApiError(409, 'Conflito', 'Outra conta.', 'SYNC_ACCOUNT_MISMATCH'),
      message,
    ],
  ])('locks before the write ends, then takes the marks back (%s)', async (_name, refusal, error) => {
    const { api, send } = await openCopyOfA()
    let finishWrite = () => {}
    const writing = new Promise<void>((resolve) => {
      finishWrite = resolve
    })
    send.mockImplementationOnce(async () => {
      void withWriteLock(() => writing)
      throw refusal()
    })

    let run!: Promise<unknown>
    act(() => {
      run = api.current!.replay()
    })
    await waitFor(() => expect(send).toHaveBeenCalledTimes(1))
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20))
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.entries).toHaveLength(0)
    expect(api.current!.error).toBe(error)

    await act(async () => {
      finishWrite()
      await run
    })
    expect(await storedQueue()).toMatchObject([
      { status: 'PENDING', attemptCount: 0, notOnServer: true },
    ])
    expect(api.current!.error).toBe(error)
  })
})

describe('other changes to an open copy', () => {
  it('writes nothing when locked while the record is being sealed', async () => {
    const { api } = await openCopyOfA()
    const stored = await loadVault()
    vi.mocked(resealVault).mockImplementationOnce(async (payload, session) => {
      api.current!.lock()
      return vaultCrypto.resealVault(payload, session)
    })

    await act(async () => {
      await expect(api.current!.queue(goal)).rejects.toThrow('bloqueada')
    })

    expect(await loadVault()).toStrictEqual(stored)
    expect(api.current!.entries).toHaveLength(0)
  })

  it('does not put the data back on screen when locked during the save', async () => {
    const { api } = await openCopyOfA()
    vi.mocked(saveVault).mockImplementationOnce(async (record) => {
      api.current!.lock()
      await storage.saveVault(record)
    })

    await act(async () => {
      await api.current!.queue(goal)
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.entries).toHaveLength(0)
    expect(api.current!.owner).toBeNull()
    expect(await storedQueue()).toHaveLength(2)
  })

  it('does not put the data back on screen when locked while another tab is being read', async () => {
    const { api } = await openCopyOfA()
    vi.mocked(loadVault).mockImplementationOnce(async () => {
      const record = await storage.loadVault()
      api.current!.lock()
      return record
    })

    await act(async () => {
      await api.current!.resync()
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.entries).toHaveLength(0)
    expect(api.current!.owner).toBeNull()
  })

  it('locks instead of showing another tab changes to the other account', async () => {
    const { api, client } = await openCopyOfA()
    client.setQueryData(AUTH_ME_KEY, accountB)

    await act(async () => {
      await api.current!.resync()
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.error).toBe(message)
    expect(api.current!.entries).toHaveLength(0)
  })

  it('takes no new change from the other account', async () => {
    const { api, client } = await openCopyOfA()
    const stored = await loadVault()
    client.setQueryData(AUTH_ME_KEY, accountB)

    await act(async () => {
      await expect(api.current!.queue(goal)).rejects.toThrow(message)
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(await loadVault()).toStrictEqual(stored)
  })

  it('takes no revision from the other account', async () => {
    const { api, client } = await openCopyOfA()
    const stored = await loadVault()
    const [entry] = api.current!.entries
    client.setQueryData(AUTH_ME_KEY, accountB)

    await act(async () => {
      await expect(
        api.current!.reviseAndRetry(
          entry.clientMutationId,
          { name: 'Meta da Bia', currency: 'BRL' },
          { expectedCurrency: 'BRL' },
        ),
      ).rejects.toThrow(message)
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(await loadVault()).toStrictEqual(stored)
  })
})

describe('preparing the copy while the session changes', () => {
  /** Runs `event` when the dataset is first asked for, then answers as usual. */
  function duringTheFetch(event: () => void) {
    let done = false
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        if (!done) {
          done = true
          event()
        }
        return new Response(JSON.stringify([]), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )
  }

  it('creates no copy when the other account arrives during the fetch', async () => {
    const { api, client } = harness()
    await waitFor(() => expect(api.current?.state).toBe('ABSENT'))
    client.setQueryData(AUTH_ME_KEY, accountA)
    duringTheFetch(() => client.setQueryData(AUTH_ME_KEY, accountB))

    await act(async () => {
      await expect(api.current!.enable(accountA, password)).rejects.toThrow(message)
    })

    expect(await loadVault()).toBeNull()
    expect(api.current!.state).toBe('ABSENT')
    expect(api.current!.owner).toBeNull()
  })

  it('keeps the old record when the other account arrives during a refresh', async () => {
    const { api, client } = await openCopyOfA(0)
    const stored = await loadVault()
    duringTheFetch(() => client.setQueryData(AUTH_ME_KEY, accountB))

    await act(async () => {
      await expect(api.current!.refresh(accountA, password)).rejects.toThrow(message)
    })

    expect(await loadVault()).toStrictEqual(stored)
    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.error).toBe(message)
    expect(api.current!.owner).toBeNull()
  })

  // Locking clears the cache, which cancels a fetch still in flight.
  it('keeps the old record when the copy is locked during the fetch', async () => {
    const { api } = await openCopyOfA(0)
    const stored = await loadVault()
    duringTheFetch(() => api.current!.lock())

    await act(async () => {
      await expect(api.current!.refresh(accountA, password)).rejects.toThrow()
    })

    expect(await loadVault()).toStrictEqual(stored)
    expect(api.current!.state).toBe('LOCKED')
  })

  it.each([
    ['an open', false],
    ['a locked', true],
  ])('keeps the old record when %s copy is locked while the new one is sealed', async (_name, locked) => {
    const { api } = await openCopyOfA(0)
    if (locked) act(() => api.current!.lock())
    const stored = await loadVault()
    vi.mocked(createVault).mockImplementationOnce(async (payload, secret, createdAt) => {
      api.current!.lock()
      return vaultCrypto.createVault(payload, secret, createdAt)
    })

    await act(async () => {
      await expect(api.current!.refresh(accountA, password)).rejects.toThrow('bloqueada')
    })

    expect(await loadVault()).toStrictEqual(stored)
    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.owner).toBeNull()
  })

  it.each([
    ['the copy is locked', 'lock'],
    ['the other account arrives', 'arrive'],
  ])('does not open the new copy when %s during its save', async (_name, event) => {
    const { api, client } = harness()
    await waitFor(() => expect(api.current?.state).toBe('ABSENT'))
    client.setQueryData(AUTH_ME_KEY, accountA)
    vi.mocked(saveVault).mockImplementationOnce(async (record) => {
      if (event === 'lock') api.current!.lock()
      else client.setQueryData(AUTH_ME_KEY, accountB)
      await storage.saveVault(record)
    })

    await act(async () => {
      await api.current!.enable(accountA, password).catch(() => {})
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.owner).toBeNull()
    expect(api.current!.error).toBe(event === 'lock' ? null : message)
  })
})

describe('unlocking without a connection', () => {
  it('refuses an account the session knows to be another one', async () => {
    const { api, client } = await lockedCopyOfA()
    client.setQueryData(AUTH_ME_KEY, accountB)
    client.setQueryData(['accounts'], [{ id: 2, name: 'Conta da Bia' }])
    const cached = cacheSnapshot(client)

    await act(async () => {
      await expect(api.current!.unlock(password, false)).rejects.toThrow(message)
    })

    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.owner).toBeNull()
    expect(cacheSnapshot(client)).toEqual(cached)
  })

  it('opens and queues as before when the last read of the session failed', async () => {
    const { api, client } = await lockedCopyOfA()
    await failedReadOfB(client)

    await act(async () => {
      await api.current!.unlock(password, false)
    })
    expect(api.current!.state).toBe('UNLOCKED_OFFLINE')

    await act(async () => {
      await api.current!.queue(goal)
    })
    expect(api.current!.entries).toHaveLength(2)
  })

  it('does not relax with a connection when the last read failed', async () => {
    const { api, client } = await lockedCopyOfA()
    await failedReadOfB(client)

    await act(async () => {
      await expect(api.current!.unlock(password, true)).rejects.toThrow(message)
    })
    expect(api.current!.state).toBe('LOCKED')
  })
})

describe('when the signed-in account is not known to be another one', () => {
  const unknown: [string, (client: QueryClient) => Promise<unknown>][] = [
    ['never read', async (client) => client.removeQueries({ queryKey: AUTH_ME_KEY })],
    ['signed out', async (client) => client.setQueryData(AUTH_ME_KEY, null)],
    [
      'a failed read',
      async (client) => {
        client.removeQueries({ queryKey: AUTH_ME_KEY })
        await client
          .fetchQuery({
            queryKey: AUTH_ME_KEY,
            queryFn: () => Promise.reject(new Error('503')),
          })
          .catch(() => {})
      },
    ],
  ]

  it.each(unknown)('unlocks and syncs as before with %s', async (_name, arrange) => {
    const { api, client, send } = await lockedCopyOfA()
    await arrange(client)

    await act(async () => {
      await api.current!.unlock(password, true)
    })
    expect(api.current!.state).toBe('UNLOCKED_ONLINE')

    await act(async () => {
      await api.current!.replay()
    })
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('unlocks offline and lets the owner return online', async () => {
    const { api, client } = await lockedCopyOfA()

    await act(async () => {
      await api.current!.unlock(password, false)
    })
    expect(api.current!.state).toBe('UNLOCKED_OFFLINE')

    client.setQueryData(AUTH_ME_KEY, accountA)
    act(() => {
      api.current!.reconcileOnline(accountA)
    })
    expect(api.current!.state).toBe('UNLOCKED_ONLINE')
  })

  it.each([
    ['another account', accountB, message],
    ['no signed-in user', null, null],
  ])('still locks on reconnection with %s', async (_name, account, error) => {
    const { api } = await lockedCopyOfA()
    await act(async () => {
      await api.current!.unlock(password, false)
    })

    act(() => {
      expect(api.current!.reconcileOnline(account)).toBe(false)
    })
    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.error).toBe(error)
  })
})
