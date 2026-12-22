import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_ME_KEY } from '../features/auth/api'
import { resetCoordination } from './outbox/coordination'
import type { WireEnvelope, WireResult } from './outbox/replay'
import { VaultProvider, useVault } from './VaultProvider'
import { unlockVault } from './vaultCrypto'
import { deleteVault, loadVault } from './vaultStorage'

/** An offline copy belongs to one account and is only opened or sent under it. */

const password = 'senha-local-segura'
const message =
  'A sessão online pertence a outra conta. A cópia offline permaneceu bloqueada e não foi mesclada.'
const accountA = {
  id: 7,
  displayName: 'Ana',
  email: 'ana@example.test',
  createdAt: '2026-07-01T00:00:00.000Z',
}
const accountB = {
  id: 8,
  displayName: 'Bia',
  email: 'bia@example.test',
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
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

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
