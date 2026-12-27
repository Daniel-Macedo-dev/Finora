import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import { queueMutation } from '../../offline/outbox/queue'
import { claimBatch, releaseClaim, REPLAY_BATCH_SIZE } from '../../offline/outbox/replay'
import { emptyPayload, unlockVault } from '../../offline/vaultCrypto'
import { deleteVault, loadVault } from '../../offline/vaultStorage'
import { VaultProvider, useVault } from '../../offline/VaultProvider'
import { AUTH_ME_KEY, useCurrentUser, useLogin } from '../auth/api'
import type { AuthUser } from '../auth/types'
import OfflineSyncPage from './OfflineSyncPage'

/**
 * "Marked as sent before it leaves" together with "nothing is sent under another
 * account": an entry that certainly did not leave is not left marked. Real
 * provider, page and transport; only the server is a double, with receipts.
 */

const storage = vi.hoisted(() => ({ afterSave: null as (() => void) | null }))

vi.mock('../../offline/vaultStorage', async (original) => {
  const real = await original<typeof import('../../offline/vaultStorage')>()
  return {
    ...real,
    saveVault: async (...args: Parameters<typeof real.saveVault>) => {
      await real.saveVault(...args)
      storage.afterSave?.()
    },
  }
})

const password = 'senha-local-segura'
const accountA: AuthUser = {
  id: 7,
  displayName: 'Ana',
  username: 'ana',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const accountB: AuthUser = { ...accountA, id: 8, displayName: 'Bia', username: 'bia' }

interface Batch {
  ownerUserId: number
  mutations: Array<{
    clientMutationId: string
    resourceType: string
    operation: string
    target: { serverId?: number }
    payload: { name?: string }
  }>
}

const server = {
  cookie: null as AuthUser | null,
  /** Runs right after `/auth/me` has been answered: another tab, mid-sync. */
  afterSessionRead: null as (() => void) | null,
  /** Runs once the first applied batch has been answered. */
  afterBatch: null as (() => void) | null,
  /** `/auth/me` and the sync endpoint answer only once these resolve. */
  holdSession: null as Promise<void> | null,
  holdBatch: null as Promise<void> | null,
  /** The next batch is applied and its answer never arrives. */
  loseAnswer: false,
  posts: [] as Batch[],
  goals: new Map<number, string>(),
  receipts: new Map<string, number>(),
  nextId: 42,
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

function apply(mutation: Batch['mutations'][number]) {
  const receipt = server.receipts.get(mutation.clientMutationId)
  let id = receipt ?? mutation.target.serverId ?? 0
  if (receipt == null) {
    if (mutation.operation === 'CREATE') id = server.nextId++
    if (mutation.operation === 'DELETE') server.goals.delete(id)
    else server.goals.set(id, mutation.payload.name ?? '')
    server.receipts.set(mutation.clientMutationId, id)
  }
  return {
    clientMutationId: mutation.clientMutationId,
    resourceType: mutation.resourceType,
    operation: mutation.operation,
    status: receipt == null ? 'APPLIED' : 'ALREADY_APPLIED',
    clientResourceId: null,
    resourceId: id,
    version: 0,
    result: { id },
    conflict: null,
    error: null,
  }
}

async function answer(input: unknown, init?: RequestInit): Promise<Response> {
  const url = String(input)
  if (url.endsWith('/auth/login')) {
    const { username } = JSON.parse(String(init?.body)) as { username: string }
    server.cookie = username === 'ana' ? accountA : accountB
    return json(server.cookie)
  }
  if (url.endsWith('/auth/me')) {
    await server.holdSession
    const response = server.cookie ? json(server.cookie) : json({}, 401)
    server.afterSessionRead?.()
    return response
  }
  if (url.endsWith('/offline-sync/mutations')) {
    const batch = JSON.parse(String(init?.body)) as Batch
    const account = server.cookie
    server.posts.push(batch)
    await server.holdBatch
    if (!account) return json({}, 401)
    if (batch.ownerUserId !== account.id) {
      return json({ code: 'SYNC_ACCOUNT_MISMATCH', detail: 'Outra conta.' }, 409)
    }
    const results = batch.mutations.map(apply)
    if (server.loseAnswer) {
      server.loseAnswer = false
      throw new TypeError('Failed to fetch')
    }
    server.afterBatch?.()
    server.afterBatch = null
    return json({ results })
  }
  return json([])
}

beforeEach(async () => {
  storage.afterSave = null
  await deleteVault()
  resetCoordination()
  Object.assign(server, {
    cookie: accountA,
    afterSessionRead: null,
    afterBatch: null,
    holdSession: null,
    holdBatch: null,
    loseAnswer: false,
    posts: [],
    goals: new Map(),
    receipts: new Map(),
    nextId: 42,
  })
  vi.stubGlobal('fetch', vi.fn(answer))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function openCopyOfA() {
  const ref = {} as { vault: ReturnType<typeof useVault>; login: ReturnType<typeof useLogin> }
  function Probe() {
    ref.vault = useVault()
    ref.login = useLogin()
    useCurrentUser()
    return null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 30_000 }, mutations: { retry: false } },
  })
  client.setQueryData(AUTH_ME_KEY, accountA)
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider>
          <Probe />
          <MemoryRouter>
            <OfflineSyncPage />
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(ref.vault.state).toBe('ABSENT'))
  await act(async () => {
    await ref.vault.enable(accountA, password)
  })
  return { client, ref }
}

type Tab = Awaited<ReturnType<typeof openCopyOfA>>

async function queueGoal({ ref }: Tab, operation: 'CREATE' | 'UPDATE' | 'DELETE', n = 1, name?: string) {
  await act(async () => {
    await ref.vault.queue({
      resourceType: 'GOAL',
      operation,
      clientResourceId: `goal-${n}`,
      baseVersion: null,
      payload: operation === 'DELETE' ? {} : { name: name ?? `Reserva ${n}` },
      label: `Reserva ${n}`,
    })
  })
}

async function sync({ ref }: Tab) {
  await act(async () => {
    await ref.vault.replay()
  })
}

/** The owner signs in again and opens the copy. */
async function comeBackAsA({ ref, client }: Tab) {
  server.afterSessionRead = null
  act(() => ref.login.mutate({ username: 'ana', password: 'x' } as never))
  await waitFor(() => expect(client.getQueryData<AuthUser>(AUTH_ME_KEY)?.id).toBe(accountA.id))
  await act(async () => {
    await ref.vault.unlock(password, true)
  })
}

async function storedQueue() {
  const { payload } = await unlockVault((await loadVault())!, password)
  return payload.outbox.filter((entry) => entry.status !== 'APPLIED')
}

function gate() {
  let open!: () => void
  const promise = new Promise<void>((resolve) => {
    open = resolve
  })
  return { promise, open }
}

/** The two places where the other account is noticed. */
const refusals = [
  {
    refusal: 'the account is read before the send',
    flip: () => {
      server.cookie = accountB
    },
    posts: 0,
  },
  {
    refusal: 'the server refuses the batch',
    flip: () => {
      server.afterSessionRead = () => {
        server.cookie = accountB
      }
    },
    posts: 1,
  },
]

describe('B1: an entry that never left is not left marked as sent', () => {
  it.each(refusals)('is simply removed when deleted afterwards, after $refusal', async (mode) => {
    const context = await openCopyOfA()
    await queueGoal(context, 'CREATE')

    mode.flip()
    await sync(context)
    expect(context.ref.vault.state).toBe('LOCKED')
    expect(server.posts).toHaveLength(mode.posts)
    expect(await storedQueue()).toMatchObject([{ status: 'PENDING', notOnServer: true }])

    await comeBackAsA(context)
    await queueGoal(context, 'DELETE')
    expect(await storedQueue()).toEqual([])
    await sync(context)

    expect(server.posts).toHaveLength(mode.posts)
    expect(server.goals.size).toBe(0)
    expect(context.ref.vault.entries).toEqual([])
  })

  it.each(refusals.map((mode, index) => ({ ...mode, posts: index + 1 })))(
    'leaves a later batch unmarked when $refusal',
    async (mode) => {
      const context = await openCopyOfA()
      for (let n = 1; n <= REPLAY_BATCH_SIZE + 1; n += 1) await queueGoal(context, 'CREATE', n)

      server.afterBatch = mode.flip
      await sync(context)

      expect(context.ref.vault.state).toBe('LOCKED')
      expect(server.posts).toHaveLength(mode.posts)
      expect(server.goals.size).toBe(REPLAY_BATCH_SIZE)
      expect(await storedQueue()).toMatchObject([{ status: 'PENDING', notOnServer: true }])
    },
  )

  it.each([
    { change: 'DELETE' as const, left: [] },
    {
      change: 'UPDATE' as const,
      left: [{ operation: 'CREATE', payload: { name: 'Viagem' }, notOnServer: true }],
    },
  ])('folds a $change made while the refused batch was on its way', async ({ change, left }) => {
    const context = await openCopyOfA()
    await queueGoal(context, 'CREATE')
    refusals[1].flip()
    const batch = gate()
    server.holdBatch = batch.promise

    let run!: Promise<unknown>
    act(() => {
      run = context.ref.vault.replay()
    })
    await waitFor(() => expect(server.posts).toHaveLength(1))
    await queueGoal(context, change, 1, 'Viagem')
    await act(async () => {
      batch.open()
      await run
    })

    expect(context.ref.vault.state).toBe('LOCKED')
    const queue = await storedQueue()
    expect(queue).toHaveLength(left.length)
    expect(queue).toMatchObject(left)
  })

  it('takes the mark back when the session ends while it is being stored', async () => {
    const context = await openCopyOfA()
    await queueGoal(context, 'CREATE')
    storage.afterSave = () => {
      storage.afterSave = null
      context.client.setQueryData(AUTH_ME_KEY, null)
    }

    await sync(context)

    expect(context.ref.vault.state).toBe('LOCKED')
    expect(server.posts).toEqual([])
    expect(await storedQueue()).toMatchObject([{ status: 'PENDING', notOnServer: true }])
  })

  it('leaves apart two changes that were already apart before the claim', () => {
    const change = {
      resourceType: 'GOAL' as const,
      operation: 'UPDATE' as const,
      clientResourceId: '42',
      serverId: 42,
      baseVersion: 0,
      label: 'Reserva',
    }
    const empty = emptyPayload(accountA, '2026-07-01T00:00:00.000Z', [])
    const refused = queueMutation(empty, { ...change, payload: { name: 'Carro' } }).payload
    refused.outbox[0].status = 'CONFLICT'
    const queued = queueMutation(refused, { ...change, payload: { name: 'Moto' } }).payload
    // "Apply local": the refused change is queued again, as never sent.
    queued.outbox[0] = { ...queued.outbox[0], status: 'PENDING', notOnServer: true }
    expect(queued.outbox).toHaveLength(2)

    expect(releaseClaim(claimBatch(queued)!, queued)).toEqual(queued)
  })

  it('locks and keeps the entry, unmarked, when the send itself answers 401', async () => {
    const context = await openCopyOfA()
    await queueGoal(context, 'CREATE')
    // The session ends between the question and the send.
    server.afterSessionRead = () => {
      server.cookie = null
    }

    await sync(context)

    expect(server.posts).toHaveLength(1)
    expect(context.ref.vault.state).toBe('LOCKED')
    expect(context.client.getQueryData(AUTH_ME_KEY)).toBeNull()
    expect(await storedQueue()).toMatchObject([
      { status: 'PENDING', attemptCount: 0, lastError: null, notOnServer: true },
    ])
  })

  it('claims nothing in a copy locked and reopened since the run began', async () => {
    const context = await openCopyOfA()
    await queueGoal(context, 'CREATE')
    const stored = await loadVault()
    const session = gate()
    server.holdSession = session.promise

    let run!: Promise<unknown>
    act(() => {
      run = context.ref.vault.replay()
    })
    act(() => context.ref.vault.lock())
    await act(async () => {
      await context.ref.vault.unlock(password, true)
    })
    await act(async () => {
      session.open()
      await run
    })

    expect(server.posts).toEqual([])
    expect(await loadVault()).toStrictEqual(stored)
  })
})

describe('B2: an entry whose answer was lost stays marked', () => {
  it.each(refusals)('asks the server before deleting, after $refusal', async (mode) => {
    const context = await openCopyOfA()
    await queueGoal(context, 'CREATE', 1)
    server.loseAnswer = true
    await sync(context)
    expect(server.goals.size).toBe(1)
    // Queued after that send: never sent, and next to one that was.
    await queueGoal(context, 'CREATE', 2)

    mode.flip()
    await sync(context)
    expect(context.ref.vault.state).toBe('LOCKED')
    const [sent, unsent] = await storedQueue()
    expect(sent).not.toHaveProperty('notOnServer')
    expect(unsent).toMatchObject({ clientResourceId: 'goal-2', notOnServer: true })

    await comeBackAsA(context)
    await queueGoal(context, 'DELETE', 1)
    await sync(context)

    expect([...server.goals.values()]).toEqual(['Reserva 2'])
    expect(await storedQueue()).toEqual([])
  })
})

describe('B3: the session closes the copy while the answer is on its way', () => {
  it('records the answer and does not send the entry again', async () => {
    const context = await openCopyOfA()
    await queueGoal(context, 'CREATE')
    const batch = gate()
    server.holdBatch = batch.promise

    let run!: Promise<unknown>
    act(() => {
      run = context.ref.vault.replay()
    })
    await waitFor(() => expect(server.posts).toHaveLength(1))
    act(() => {
      context.client.setQueryData(AUTH_ME_KEY, null)
    })
    expect(context.ref.vault.state).toBe('LOCKED')
    await act(async () => {
      batch.open()
      await run
    })
    expect(await storedQueue()).toEqual([])

    await comeBackAsA(context)
    await sync(context)

    expect(server.posts).toHaveLength(1)
    expect(server.goals.size).toBe(1)
  })
})
