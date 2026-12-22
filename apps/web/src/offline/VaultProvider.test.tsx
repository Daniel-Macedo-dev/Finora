import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { VaultProvider, useVault } from './VaultProvider'
import { deleteVault, loadVault, saveVault } from './vaultStorage'
import { unlockVault } from './vaultCrypto'
import { LEGACY_OWNER_VAULT } from './legacyOwnerVault.fixture'
import type { WireResult } from './outbox/replay'
import { resetCoordination } from './outbox/coordination'
import { BaseCurrencyChangedError } from '../features/offline-sync/BaseCurrencyChangedError'

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

/**
 * Exercises the provider the way the app does: enable, queue, persist, replay,
 * lock. Nothing here reaches into the vault's internals, so what it proves is
 * what a user would actually experience.
 */
function harness(send: (envelopes: unknown[]) => Promise<WireResult[]>) {
  const api = { current: null as ReturnType<typeof useVault> | null, client: null as unknown as QueryClient }
  function Probe() {
    api.current = useVault()
    return null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  api.client = client
  render(
    <QueryClientProvider client={client}>
      <VaultProvider send={send as never}>
        <Probe />
      </VaultProvider>
    </QueryClientProvider>,
  )
  return api
}

function appliedResult(clientMutationId: string, resourceId: number): WireResult {
  return {
    clientMutationId,
    resourceType: 'TRANSACTION',
    operation: 'CREATE',
    status: 'APPLIED',
    clientResourceId: null,
    resourceId,
    version: 0,
    result: { id: resourceId },
    conflict: null,
    error: null,
  }
}

function conflictResult(
  clientMutationId: string,
  resourceType: WireResult['resourceType'] = 'TRANSACTION',
): WireResult {
  return {
    clientMutationId,
    resourceType,
    operation: 'CREATE',
    status: 'CONFLICT',
    clientResourceId: null,
    resourceId: null,
    version: null,
    result: null,
    conflict: {
      conflictType: 'VERSION_MISMATCH',
      localBaseVersion: null,
      serverVersion: 3,
      serverSnapshot: null,
      resolutionOptions: ['KEEP_SERVER', 'EDIT_AND_RETRY', 'DISCARD_LOCAL'],
      detail: 'Alterado em outro dispositivo.',
    },
    error: null,
  }
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  // The dataset fetch is the only network the provider does while enabling.
  vi.stubGlobal(
    'fetch',
    // A fresh Response per call: a body can only be read once, and enabling
    // the vault fetches the whole prepared dataset.
    vi.fn(async () =>
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

async function enabledVault(send = async () => [] as WireResult[]) {
  const api = harness(send)
  await waitFor(() => expect(api.current?.state).toBe('ABSENT'))
  await act(async () => {
    await api.current!.enable(user, password)
  })
  await waitFor(() => expect(api.current?.state).toBe('UNLOCKED_ONLINE'))
  return api
}

describe('vault outbox lifecycle', () => {
  it('persists a queued mutation as ciphertext that reveals nothing', async () => {
    const api = await enabledVault()

    await act(async () => {
      await api.current!.queue({
        resourceType: 'TRANSACTION',
        operation: 'CREATE',
        clientResourceId: 'resource-1',
        baseVersion: null,
        payload: { amount: 1234.56, description: 'Compra sigilosa' },
        label: 'Compra sigilosa',
      })
    })

    expect(api.current!.counts.total).toBe(1)
    const stored = await loadVault()
    expect(JSON.stringify(stored)).not.toContain('Compra sigilosa')
    expect(JSON.stringify(stored)).not.toContain('1234.56')

    // It survives a reload because it really is on disk, not just in memory.
    const { payload } = await unlockVault(stored!, password)
    expect(payload.outbox).toHaveLength(1)
    expect(payload.outbox[0].label).toBe('Compra sigilosa')
  })

  it('replays a queued mutation and archives it as applied', async () => {
    const send = vi.fn(async (envelopes: { clientMutationId: string }[]) =>
      envelopes.map((envelope) => appliedResult(envelope.clientMutationId, 42)),
    )
    const api = await enabledVault(send as never)

    await act(async () => {
      await api.current!.queue({
        resourceType: 'TRANSACTION',
        operation: 'CREATE',
        clientResourceId: 'resource-1',
        baseVersion: null,
        payload: { amount: 10 },
        label: 'Mercado',
      })
    })
    await act(async () => {
      await api.current!.replay()
    })

    expect(send).toHaveBeenCalledTimes(1)
    expect(api.current!.counts.total).toBe(0)
    expect(api.current!.lastSyncAt).not.toBeNull()
  })

  it('locking clears decrypted state but keeps the encrypted queue on disk', async () => {
    const api = await enabledVault()
    await act(async () => {
      await api.current!.queue({
        resourceType: 'GOAL',
        operation: 'CREATE',
        clientResourceId: 'goal-1',
        baseVersion: null,
        payload: { name: 'Reserva' },
        label: 'Reserva',
      })
    })

    act(() => api.current!.lock())

    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.entries).toHaveLength(0)
    expect(api.current!.owner).toBeNull()

    // The work is still there — just unreadable without the password.
    const stored = await loadVault()
    const { payload } = await unlockVault(stored!, password)
    expect(payload.outbox).toHaveLength(1)
  })

  it('refuses to replay while locked', async () => {
    const send = vi.fn(async () => [] as WireResult[])
    const api = await enabledVault(send as never)
    await act(async () => {
      await api.current!.queue({
        resourceType: 'GOAL',
        operation: 'CREATE',
        clientResourceId: 'goal-1',
        baseVersion: null,
        payload: { name: 'Reserva' },
        label: 'Reserva',
      })
    })
    act(() => api.current!.lock())

    await act(async () => {
      await expect(api.current!.replay()).resolves.toBeNull()
    })
    expect(send).not.toHaveBeenCalled()
  })

  it('unlocks again and finds the queue exactly as it was', async () => {
    const api = await enabledVault()
    await act(async () => {
      await api.current!.queue({
        resourceType: 'BUDGET',
        operation: 'CREATE',
        clientResourceId: 'budget-1',
        baseVersion: null,
        payload: { limitAmount: 800 },
        label: 'Alimentação · 2026-07',
      })
    })
    act(() => api.current!.lock())

    await act(async () => {
      await api.current!.unlock(password, true)
    })
    expect(api.current!.state).toBe('UNLOCKED_ONLINE')
    expect(api.current!.entries).toHaveLength(1)
    expect(api.current!.entries[0].label).toBe('Alimentação · 2026-07')
  })

  it('reports unsynchronized work so logout can ask before deleting it', async () => {
    const api = await enabledVault()
    expect(api.current!.hasPendingWork).toBe(false)
    await act(async () => {
      await api.current!.queue({
        resourceType: 'GOAL',
        operation: 'CREATE',
        clientResourceId: 'goal-1',
        baseVersion: null,
        payload: { name: 'Reserva' },
        label: 'Reserva',
      })
    })
    expect(api.current!.hasPendingWork).toBe(true)
  })

  it('discarding an entry removes it and leaves the server view intact', async () => {
    const api = await enabledVault()
    await act(async () => {
      await api.current!.queue({
        resourceType: 'GOAL',
        operation: 'CREATE',
        clientResourceId: 'goal-1',
        baseVersion: null,
        payload: { name: 'Reserva' },
        label: 'Reserva',
      })
    })
    const [entry] = api.current!.entries

    await act(async () => {
      await api.current!.discard(entry.clientMutationId)
    })
    expect(api.current!.entries).toHaveLength(0)
    expect(api.current!.hasPendingWork).toBe(false)
  })

  it('applying local values after a conflict mints a new mutation id', async () => {
    const conflicting: WireResult = {
      clientMutationId: '',
      resourceType: 'TRANSACTION',
      operation: 'UPDATE',
      status: 'CONFLICT',
      clientResourceId: null,
      resourceId: null,
      version: null,
      result: null,
      conflict: {
        conflictType: 'VERSION_MISMATCH',
        localBaseVersion: 0,
        serverVersion: 5,
        serverSnapshot: { amount: 80 },
        resolutionOptions: ['KEEP_SERVER', 'APPLY_LOCAL', 'EDIT_AND_RETRY', 'DISCARD_LOCAL'],
        detail: 'Alterado em outro dispositivo.',
      },
      error: null,
    }
    const send = vi.fn(async (envelopes: { clientMutationId: string }[]) => [
      { ...conflicting, clientMutationId: envelopes[0].clientMutationId },
    ])
    const api = await enabledVault(send as never)

    await act(async () => {
      await api.current!.queue({
        resourceType: 'TRANSACTION',
        operation: 'UPDATE',
        clientResourceId: '11',
        serverId: 11,
        baseVersion: 0,
        payload: { amount: 25 },
        label: 'Mercado',
      })
    })
    await act(async () => {
      await api.current!.replay()
    })

    const conflicted = api.current!.entries[0]
    expect(conflicted.status).toBe('CONFLICT')
    expect(conflicted.conflict?.serverVersion).toBe(5)

    await act(async () => {
      await api.current!.resolve(conflicted.clientMutationId, 'APPLY_LOCAL')
    })

    const retried = api.current!.entries[0]
    // A new key, because the content the server refused is being replaced by a
    // different request; and the version the server just reported, because the
    // old one would simply conflict again.
    expect(retried.clientMutationId).not.toBe(conflicted.clientMutationId)
    expect(retried.baseVersion).toBe(5)
    expect(retried.status).toBe('PENDING')
    expect(retried.conflict).toBeNull()
  })

  it('keeping the server value drops the local change entirely', async () => {
    const api = await enabledVault()
    await act(async () => {
      await api.current!.queue({
        resourceType: 'TRANSACTION',
        operation: 'UPDATE',
        clientResourceId: '11',
        serverId: 11,
        baseVersion: 0,
        payload: { amount: 25 },
        label: 'Mercado',
      })
    })
    const [entry] = api.current!.entries

    await act(async () => {
      await api.current!.resolve(entry.clientMutationId, 'KEEP_SERVER')
    })
    expect(api.current!.entries).toHaveLength(0)
  })

  it('editing and retrying carries the revised payload under a new key', async () => {
    const api = await enabledVault()
    await act(async () => {
      await api.current!.queue({
        resourceType: 'TRANSACTION',
        operation: 'UPDATE',
        clientResourceId: '11',
        serverId: 11,
        baseVersion: 0,
        payload: { amount: 25 },
        label: 'Mercado',
      })
    })
    const [entry] = api.current!.entries

    await act(async () => {
      await api.current!.reviseAndRetry(
        entry.clientMutationId,
        { amount: 31 },
        { expectedCurrency: null },
      )
    })

    const revised = api.current!.entries[0]
    expect(revised.payload).toEqual({ amount: 31 })
    expect(revised.clientMutationId).not.toBe(entry.clientMutationId)
    expect(revised.status).toBe('PENDING')
  })

  describe('editing and retrying stamps the one currency the form was drawn in', () => {
    type Request = Parameters<ReturnType<typeof useVault>['queue']>[0]

    const settingsRequests = () =>
      vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('/settings')).length

    /** A root transaction created offline: it follows whatever the base is. */
    const rootCreate: Request = {
      resourceType: 'TRANSACTION',
      operation: 'CREATE',
      clientResourceId: 'tx-1',
      baseVersion: null,
      payload: { amount: 25, description: 'Mercado' },
      label: 'Mercado',
    }
    const rootUpdate: Request = {
      resourceType: 'TRANSACTION',
      operation: 'UPDATE',
      clientResourceId: '11',
      serverId: 11,
      baseVersion: 0,
      payload: { amount: 25 },
      label: 'Mercado',
    }
    const childCreate = (resourceType: 'PURCHASE_OPTION' | 'PRICE_SNAPSHOT'): Request => ({
      resourceType,
      operation: 'CREATE',
      clientResourceId: 'child-1',
      baseVersion: null,
      baseCurrency: 'BRL',
      payload: { item: { serverId: 7 }, merchant: 'Loja', basePrice: 60 },
      label: 'Loja',
    })

    async function queued(request: Request) {
      const api = await enabledVault()
      await act(async () => {
        await api.current!.queue(request)
      })
      return api
    }

    /** The server reports `baseCurrency` for settings; everything else is empty. */
    function serveBase(baseCurrency: string) {
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: unknown) => {
          const body = String(input).includes('/settings') ? { baseCurrency } : []
          return new Response(JSON.stringify(body), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }),
      )
    }

    it.each([
      ['USD', 'JPY'],
      ['JPY', 'USD'],
      ['BRL', undefined],
    ] as const)(
      'stamps exactly the %s it is given over a stale %s one, never choosing from a settings read',
      async (expected, stale) => {
        const api = await queued({ ...rootUpdate, ...(stale ? { baseCurrency: stale } : {}) })
        serveBase('EUR')
        api.client.setQueryData(['settings'], { baseCurrency: 'EUR' })
        const [entry] = api.current!.entries

        await act(async () => {
          await api.current!.reviseAndRetry(
            entry.clientMutationId,
            { amount: 31 },
            { expectedCurrency: expected },
          )
        })

        expect(api.current!.entries[0].baseCurrency).toBe(expected)
        expect(settingsRequests()).toBe(0)
      },
    )

    it.each(['JPY', undefined] as const)(
      'drops the base, with no fallback, when it is given no currency (stale %s)',
      async (stale) => {
        const api = await queued({ ...rootUpdate, ...(stale ? { baseCurrency: stale } : {}) })
        serveBase('USD')
        api.client.setQueryData(['settings'], { baseCurrency: 'USD' })
        const [entry] = api.current!.entries

        await act(async () => {
          await api.current!.reviseAndRetry(
            entry.clientMutationId,
            { amount: 31 },
            { expectedCurrency: null },
          )
        })

        expect(Object.keys(api.current!.entries[0])).not.toContain('baseCurrency')
      },
    )

    it('refuses a root create whose fresh base differs, with the fresh base, and saves nothing', async () => {
      const api = await queued({ ...rootCreate, baseCurrency: 'BRL' })
      serveBase('JPY')
      const [entry] = api.current!.entries

      let thrown: unknown
      await act(async () => {
        thrown = await api
          .current!.reviseAndRetry(entry.clientMutationId, { amount: 31 }, { expectedCurrency: 'BRL' })
          .catch((error: unknown) => error)
      })

      expect(thrown).toBeInstanceOf(BaseCurrencyChangedError)
      expect((thrown as BaseCurrencyChangedError).baseCurrency).toBe('JPY')
      expect(api.current!.entries[0]).toEqual(entry)
      expect(settingsRequests()).toBe(1)
      // The read that refused is also the one that corrects the cache.
      expect(api.client.getQueryData(['settings'])).toEqual({ baseCurrency: 'JPY' })
    })

    it('saves a root create whose fresh base is the expected one, reading it once', async () => {
      const api = await queued({ ...rootCreate, baseCurrency: 'BRL' })
      serveBase('JPY')
      const [entry] = api.current!.entries

      await act(async () => {
        await api.current!.reviseAndRetry(
          entry.clientMutationId,
          { amount: 31 },
          { expectedCurrency: 'JPY' },
        )
      })

      expect(api.current!.entries[0].baseCurrency).toBe('JPY')
      expect(api.current!.entries[0].status).toBe('PENDING')
      expect(settingsRequests()).toBe(1)
    })

    it('refuses a root create when the form knew no base and the server has one', async () => {
      const api = await queued(rootCreate)
      serveBase('JPY')
      const [entry] = api.current!.entries

      await act(async () => {
        await expect(
          api.current!.reviseAndRetry(
            entry.clientMutationId,
            { amount: 31 },
            { expectedCurrency: null },
          ),
        ).rejects.toBeInstanceOf(BaseCurrencyChangedError)
      })
      expect(api.current!.entries[0]).toEqual(entry)
    })

    it('does not read the base for a root create that carries its own currency', async () => {
      const api = await queued({
        resourceType: 'GOAL',
        operation: 'CREATE',
        clientResourceId: 'goal-1',
        baseVersion: null,
        payload: { name: 'Viagem', targetAmount: 150000, currency: 'JPY' },
        label: 'Viagem',
      })
      serveBase('BRL')
      const [entry] = api.current!.entries

      await act(async () => {
        await api.current!.reviseAndRetry(
          entry.clientMutationId,
          { name: 'Viagem', targetAmount: 200000, currency: 'JPY' },
          { expectedCurrency: 'JPY' },
        )
      })

      expect(api.current!.entries[0].baseCurrency).toBe('JPY')
      expect(settingsRequests()).toBe(0)
    })

    it.each(['PURCHASE_OPTION', 'PRICE_SNAPSHOT'] as const)(
      'stamps the parent currency on a %s create under a base in another currency, and replays it',
      async (resourceType) => {
        const sent: { baseCurrency?: string }[] = []
        let conflicting = true
        const send = vi.fn(
          async (envelopes: { clientMutationId: string; baseCurrency?: string }[]) => {
            sent.push(...envelopes)
            return envelopes.map((envelope) =>
              conflicting
                ? conflictResult(envelope.clientMutationId, resourceType)
                : { ...appliedResult(envelope.clientMutationId, 5), resourceType },
            )
          },
        )
        const api = await enabledVault(send as never)
        await act(async () => {
          await api.current!.queue(childCreate(resourceType))
        })
        await act(async () => {
          await api.current!.replay()
        })
        expect(api.current!.entries[0].status).toBe('CONFLICT')
        serveBase('BRL')
        const [entry] = api.current!.entries

        await act(async () => {
          await api.current!.reviseAndRetry(
            entry.clientMutationId,
            { ...entry.payload, basePrice: 61 },
            { expectedCurrency: 'USD' },
          )
        })

        expect(api.current!.entries[0].baseCurrency).toBe('USD')
        expect(settingsRequests()).toBe(0)

        conflicting = false
        sent.length = 0
        await act(async () => {
          await api.current!.replay()
        })
        expect(sent).toHaveLength(1)
        expect(sent[0].baseCurrency).toBe('USD')
      },
    )
  })

  it('unlocking online keeps the fresher cached settings over the vault snapshot', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const body = String(input).includes('/settings') ? { baseCurrency: 'BRL' } : []
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )
    const api = await enabledVault()
    await act(async () => {
      await api.current!.queue({
        resourceType: 'TRANSACTION',
        operation: 'CREATE',
        clientResourceId: 'tx-1',
        baseVersion: null,
        payload: { amount: 25 },
        label: 'Mercado',
      })
    })
    act(() => api.current!.lock())

    // The server's base changed since the snapshot was taken, and the app has
    // already seen it online.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: unknown) => {
        const body = String(input).includes('/settings') ? { baseCurrency: 'USD' } : []
        return new Response(JSON.stringify(body), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }),
    )
    api.client.setQueryData(['settings'], { baseCurrency: 'USD' })
    await act(async () => {
      await api.current!.unlock(password, true)
    })
    expect(api.client.getQueryData(['settings'])).toEqual({ baseCurrency: 'USD' })

    const [entry] = api.current!.entries
    await act(async () => {
      // The form was drawn from the cache the unlock left (USD), and the one
      // fresh read at save time agrees with it.
      await api.current!.reviseAndRetry(
        entry.clientMutationId,
        { amount: 31 },
        { expectedCurrency: 'USD' },
      )
    })
    expect(api.current!.entries[0].baseCurrency).toBe('USD')
  })

  describe('cofre criado antes do nome de usuário', () => {
    const oldOwner = { id: 7, displayName: 'Dona Antiga', email: 'antiga@example.test' }

    async function storedOwner() {
      return (await unlockVault((await loadVault())!, password)).payload.owner
    }

    async function unlockLegacy() {
      await saveVault(LEGACY_OWNER_VAULT)
      const api = harness(async () => [])
      await waitFor(() => expect(api.current?.state).toBe('LOCKED'))
      await act(async () => {
        await api.current!.unlock(password, true)
      })
      return api
    }

    it('o desbloqueio mantém a fila e o dono como estavam gravados', async () => {
      const api = await unlockLegacy()

      expect(api.current!.entries.map((entry) => entry.label)).toEqual(['Reserva'])
      expect(api.current!.owner).toEqual(oldOwner)

      // Queueing re-seals the record; the owner inside it is not rewritten.
      await act(async () => {
        await api.current!.queue({
          resourceType: 'GOAL',
          operation: 'CREATE',
          clientResourceId: 'goal-2',
          baseVersion: null,
          payload: { name: 'Viagem' },
          label: 'Viagem',
        })
      })
      expect(await storedOwner()).toEqual(oldOwner)
    })

    it('atualizar a cópia grava o dono novo', async () => {
      const api = await unlockLegacy()
      // A copy holding unsynchronized work is never rebuilt, so the queue goes first.
      await act(async () => {
        await api.current!.discard(api.current!.entries[0].clientMutationId)
      })

      await act(async () => {
        await api.current!.refresh(user, password)
      })

      const owner = await storedOwner()
      expect(owner).toEqual({ id: 7, displayName: 'Dona', username: 'dona.sintetica' })
      expect(owner).not.toHaveProperty('email')
    })

    it('a cópia continua sendo da mesma conta só pelo id', async () => {
      await saveVault(LEGACY_OWNER_VAULT)
      const api = harness(async () => [])
      await waitFor(() => expect(api.current?.state).toBe('LOCKED'))

      await act(async () => {
        await expect(api.current!.refresh({ ...user, id: 8 }, password)).rejects.toThrow(
          'Esta cópia offline pertence a outra conta e não será mesclada.',
        )
      })
    })
  })

  it('removing the vault deletes the encrypted record and the queue with it', async () => {
    const api = await enabledVault()
    await act(async () => {
      await api.current!.queue({
        resourceType: 'GOAL',
        operation: 'CREATE',
        clientResourceId: 'goal-1',
        baseVersion: null,
        payload: { name: 'Reserva' },
        label: 'Reserva',
      })
    })

    await act(async () => {
      await api.current!.remove()
    })
    expect(api.current!.state).toBe('ABSENT')
    expect(await loadVault()).toBeNull()
  })
})
