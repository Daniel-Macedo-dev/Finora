import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { VaultProvider, useVault } from './VaultProvider'
import { deleteVault, loadVault, saveVault } from './vaultStorage'
import { resealVault, unlockVault } from './vaultCrypto'
import { LEGACY_OWNER_VAULT } from './legacyOwnerVault.fixture'
import type { WireResult } from './outbox/replay'
import { resetCoordination, withWriteLock } from './outbox/coordination'
import { BaseCurrencyChangedError } from '../features/offline-sync/BaseCurrencyChangedError'
import { AUTH_ME_KEY } from '../features/auth/api'
import { OTHER_ACCOUNT_MESSAGE } from './vaultOwner'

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
  // While enabling, the provider reads the dataset and confirms the account.
  vi.stubGlobal(
    'fetch',
    // A fresh Response per call: a body can only be read once, and enabling
    // the vault fetches the whole prepared dataset.
    vi.fn(async (input: unknown) =>
      new Response(JSON.stringify(String(input).endsWith('/auth/me') ? user : []), {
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
          if (String(input).endsWith('/auth/me')) return new Response(JSON.stringify(user))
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
        if (String(input).endsWith('/auth/me')) return new Response(JSON.stringify(user))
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

    async function unlockLegacy(send: Parameters<typeof harness>[0] = async () => []) {
      await saveVault(LEGACY_OWNER_VAULT)
      const api = harness(send)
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
      const api = await unlockLegacy(async (envelopes) =>
        (envelopes as { clientMutationId: string }[]).map(({ clientMutationId }) => ({
          ...appliedResult(clientMutationId, 1),
          resourceType: 'GOAL',
        })),
      )
      // A copy holding unsynchronized work is never rebuilt, so the queue goes
      // first. Stored without `notOnServer`, the entry may be on the server, so
      // it is not dropped: it is sent.
      await act(async () => {
        await api.current!.replay()
      })
      expect(api.current!.entries).toEqual([])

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

  describe('changes made while a sync is in flight', () => {
    type Envelope = {
      clientMutationId: string
      resourceType: WireResult['resourceType']
      operation: WireResult['operation']
      target: { serverId?: number; clientResourceId?: string }
      baseVersion?: number
    }
    type Api = ReturnType<typeof harness>

    const applyAll = (envelopes: Envelope[]): WireResult[] =>
      envelopes.map((envelope, index) => appliedResult(envelope.clientMutationId, 42 + index))

    function goalCreate(id: string): Parameters<ReturnType<typeof useVault>['queue']>[0] {
      return {
        resourceType: 'GOAL',
        operation: 'CREATE',
        clientResourceId: id,
        baseVersion: null,
        payload: { name: id },
        label: id,
      }
    }

    async function add(api: Api, ...ids: string[]) {
      for (const id of ids) {
        await act(async () => {
          await api.current!.queue(goalCreate(id))
        })
      }
    }

    const idOf = (api: Api, resource: string) =>
      api.current!.entries.find((entry) => entry.clientResourceId === resource)!.clientMutationId

    const sentIds = (send: { mock: { calls: [Envelope[]][] } }) =>
      send.mock.calls.flatMap(([envelopes]) => envelopes.map((envelope) => envelope.clientMutationId))

    async function storedPayload() {
      return (await unlockVault((await loadVault())!, password)).payload
    }

    /** Starts a replay whose next batch stays in flight until `finish` is called. */
    async function replayHeld(
      api: Api,
      send: ReturnType<typeof vi.fn<(envelopes: Envelope[]) => Promise<WireResult[]>>>,
      answer: (envelopes: Envelope[]) => WireResult[] = applyAll,
    ) {
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      send.mockImplementationOnce(async (envelopes) => {
        await gate
        return answer(envelopes)
      })
      const before = send.mock.calls.length
      let run: Promise<unknown> = Promise.resolve()
      act(() => {
        run = api.current!.replay()
        run.catch(() => {})
      })
      await waitFor(() => expect(send).toHaveBeenCalledTimes(before + 1))
      return async () => {
        await act(async () => {
          release()
          await run
        })
      }
    }

    async function setup() {
      const send = vi.fn(async (envelopes: Envelope[]) => applyAll(envelopes))
      const api = await enabledVault(send as never)
      return { api, send }
    }

    it('keeps a change queued during the send and sends every mutation once', async () => {
      const { api, send } = await setup()
      await add(api, 'first')
      const first = idOf(api, 'first')
      const finish = await replayHeld(api, send)

      await add(api, 'second')
      const second = idOf(api, 'second')
      await finish()

      expect(sentIds(send)).toEqual([first, second])
      expect(api.current!.entries).toHaveLength(0)
      const stored = await storedPayload()
      expect(stored.outbox).toHaveLength(0)
      expect(stored.syncHistory.map((record) => record.clientMutationId).sort()).toEqual(
        [first, second].sort(),
      )
      expect(stored.syncPreferences.lastSyncAt).not.toBeNull()
    })

    it('keeps an unsent entry discarded during the send', async () => {
      const { api, send } = await setup()
      send.mockImplementationOnce(async (envelopes) => [
        conflictResult(envelopes[0].clientMutationId),
      ])
      await add(api, 'conflicted')
      await act(async () => {
        await api.current!.replay()
      })
      const conflicted = idOf(api, 'conflicted')
      await add(api, 'pending')
      const pending = idOf(api, 'pending')
      const finish = await replayHeld(api, send)

      await act(async () => {
        await api.current!.discard(conflicted)
      })
      await finish()

      expect(sentIds(send)).toEqual([conflicted, pending])
      expect(api.current!.entries).toHaveLength(0)
      expect((await storedPayload()).outbox).toHaveLength(0)
    })

    it('records an entry discarded while being sent as applied, then deletes it', async () => {
      const { api, send } = await setup()
      await add(api, 'first')
      const first = idOf(api, 'first')
      const finish = await replayHeld(api, send)

      await act(async () => {
        await api.current!.discard(first)
      })
      await finish()

      expect(sentIds(send)).toEqual([first, expect.any(String)])
      expect(send.mock.calls[1][0]).toEqual([
        expect.objectContaining({ operation: 'DELETE', target: { serverId: 42 } }),
      ])
      const stored = await storedPayload()
      expect(stored.outbox).toHaveLength(0)
      expect(stored.syncHistory.map((record) => [record.operation, record.outcome])).toEqual([
        ['DELETE', 'APPLIED'],
        ['CREATE', 'APPLIED'],
      ])
    })

    it('keeps a creation discarded while a send that fails until the server answers', async () => {
      const { api, send } = await setup()
      await add(api, 'first')
      const first = idOf(api, 'first')
      const finish = await replayHeld(api, send, () => {
        throw new Error('conexão perdida')
      })

      await act(async () => {
        await api.current!.discard(first)
      })
      await finish()
      expect((await storedPayload()).outbox.map((entry) => entry.operation)).toEqual([
        'CREATE',
        'DELETE',
      ])

      await act(async () => {
        await api.current!.replay()
      })
      expect(sentIds(send).slice(0, 2)).toEqual([first, first])
      expect(send.mock.calls[2][0]).toEqual([expect.objectContaining({ operation: 'DELETE' })])
      expect((await storedPayload()).outbox).toHaveLength(0)
    })

    it.each(['KEEP_SERVER', 'APPLY_LOCAL'] as const)(
      'keeps a conflict resolved with %s during the send',
      async (action) => {
        const { api, send } = await setup()
        send.mockImplementationOnce(async (envelopes) => [
          conflictResult(envelopes[0].clientMutationId),
        ])
        await add(api, 'conflicted')
        await act(async () => {
          await api.current!.replay()
        })
        const conflicted = idOf(api, 'conflicted')
        await add(api, 'pending')
        const pending = idOf(api, 'pending')
        const finish = await replayHeld(api, send)

        await act(async () => {
          await api.current!.resolve(conflicted, action)
        })
        const retried = action === 'APPLY_LOCAL' ? [idOf(api, 'conflicted')] : []
        await finish()

        expect(sentIds(send)).toEqual([conflicted, pending, ...retried])
        expect(api.current!.entries).toHaveLength(0)
        expect((await storedPayload()).outbox).toHaveLength(0)
      },
    )

    it('keeps auto-sync switched off during the send', async () => {
      const { api, send } = await setup()
      await add(api, 'first')
      const finish = await replayHeld(api, send)

      await act(async () => {
        await api.current!.setAutoSync(false)
      })
      await finish()

      expect(api.current!.autoSync).toBe(false)
      const { syncPreferences } = await storedPayload()
      expect(syncPreferences.autoSync).toBe(false)
      expect(syncPreferences.lastSyncAt).not.toBeNull()
    })

    it('sends an edit made to a creation in flight as an update of what was created', async () => {
      const { api, send } = await setup()
      await add(api, 'first')
      const finish = await replayHeld(api, send)

      await act(async () => {
        await api.current!.queue({ ...goalCreate('first'), operation: 'UPDATE' })
      })
      // Queued behind the creation in flight, which stays as it was sent.
      const edited = api.current!.entries.find((entry) => entry.operation === 'UPDATE')!
        .clientMutationId
      await finish()

      expect(send).toHaveBeenCalledTimes(2)
      expect(send.mock.calls[1][0]).toEqual([
        expect.objectContaining({
          clientMutationId: edited,
          operation: 'UPDATE',
          target: { serverId: 42 },
          baseVersion: 0,
        }),
      ])
    })

    it('deletes on the server a creation the person deleted while it was in flight', async () => {
      const { api, send } = await setup()
      await add(api, 'first')
      const finish = await replayHeld(api, send)

      await act(async () => {
        await api.current!.queue({ ...goalCreate('first'), operation: 'DELETE', payload: {} })
      })
      // The creation may be on the server: kept, off the screens, deletion behind it.
      expect(api.current!.entries.map((entry) => [entry.operation, !!entry.withdrawn])).toEqual([
        ['CREATE', true],
        ['DELETE', false],
      ])
      await finish()

      expect(send).toHaveBeenCalledTimes(2)
      expect(send.mock.calls[1][0]).toEqual([
        expect.objectContaining({ operation: 'DELETE', target: { serverId: 42 }, baseVersion: 0 }),
      ])
      expect(api.current!.entries).toHaveLength(0)
    })

    it('deletes the option before an edited item, both deleted while being created', async () => {
      const { api, send } = await setup()
      type Request = ReturnType<typeof goalCreate>
      const item: Request = { ...goalCreate('item'), resourceType: 'WISHLIST_ITEM' }
      const option: Request = {
        ...goalCreate('option'),
        resourceType: 'PURCHASE_OPTION',
        dependencies: ['item'],
      }
      for (const request of [item, option, { ...item, operation: 'UPDATE' as const }]) {
        await act(async () => {
          await api.current!.queue(request)
        })
      }
      const finish = await replayHeld(api, send)
      // As the server does: an item takes its options along, so deleting an
      // option after its item is a conflict.
      let itemGone = false
      send.mockImplementation(async (envelopes) =>
        envelopes.map((envelope) => {
          const { clientMutationId, resourceType } = envelope
          if (resourceType === 'WISHLIST_ITEM') itemGone = true
          else if (itemGone) return conflictResult(clientMutationId, resourceType)
          return { ...appliedResult(clientMutationId, envelope.target.serverId!), resourceType }
        }),
      )

      await act(async () => {
        await api.current!.queue({ ...item, operation: 'DELETE', payload: {} })
      })
      await finish()

      expect(send.mock.calls[1][0].map((envelope) => envelope.resourceType)).toEqual([
        'PURCHASE_OPTION',
        'WISHLIST_ITEM',
      ])
      expect(api.current!.entries).toHaveLength(0)
    })

    it('keeps what another tab queued and discarded while this one was sending', async () => {
      const { api, send } = await setup()
      send.mockImplementationOnce(async (envelopes) => [
        conflictResult(envelopes[0].clientMutationId),
      ])
      await add(api, 'conflicted')
      await act(async () => {
        await api.current!.replay()
      })
      const conflicted = idOf(api, 'conflicted')
      await add(api, 'pending')
      const pending = idOf(api, 'pending')

      const other = harness(async () => [])
      await waitFor(() => expect(other.current?.state).toBe('LOCKED'))
      await act(async () => {
        await other.current!.unlock(password, true)
      })
      const finish = await replayHeld(api, send)

      await add(other, 'from-the-other-tab')
      const added = idOf(other, 'from-the-other-tab')
      await act(async () => {
        await other.current!.discard(conflicted)
      })
      await finish()

      expect(sentIds(send)).toEqual([conflicted, pending, added])
      expect((await storedPayload()).outbox).toHaveLength(0)
    })

    it('does not write over another tab changes when this tab saves its own', async () => {
      const { api } = await setup()
      const other = harness(async () => [])
      await waitFor(() => expect(other.current?.state).toBe('LOCKED'))
      await act(async () => {
        await other.current!.unlock(password, true)
      })

      await add(other, 'from-the-other-tab')
      await add(api, 'from-this-tab')

      expect((await storedPayload()).outbox.map((entry) => entry.label)).toEqual([
        'from-the-other-tab',
        'from-this-tab',
      ])
    })

    it('keeps both of two changes saved at the same moment', async () => {
      const { api } = await setup()

      await act(async () => {
        await Promise.all([
          api.current!.queue(goalCreate('one')),
          api.current!.queue(goalCreate('two')),
        ])
      })

      expect((await storedPayload()).outbox.map((entry) => entry.label)).toEqual(['one', 'two'])
    })

    it('writes under a Web Lock of its own, waiting for it', async () => {
      const { api } = await setup()
      const request = vi.fn(async (_name: string, work: () => unknown) => work())
      Object.defineProperty(navigator, 'locks', { configurable: true, value: { request } })
      try {
        await add(api, 'first')
      } finally {
        Reflect.deleteProperty(navigator, 'locks')
      }

      // Two arguments: no options, so nothing like `ifAvailable`.
      expect(request.mock.calls).toEqual([['finora-offline-vault-write', expect.any(Function)]])
    })

    it.each([
      ['deleted', false],
      ['deleted and prepared again', true],
    ])('writes nothing over a copy another tab %s during the send', async (_name, again) => {
      const { api, send } = await setup()
      await add(api, 'first')
      const other = harness(async () => [])
      await waitFor(() => expect(other.current?.state).toBe('LOCKED'))
      const finish = await replayHeld(api, send)

      await act(async () => {
        await other.current!.remove()
        if (again) await other.current!.enable(user, password)
      })
      const stored = await loadVault()
      await finish().catch(() => {})

      expect(await loadVault()).toStrictEqual(stored)
    })

    it('refuses to rebuild the copy over a change queued while it was downloading', async () => {
      const { api } = await setup()
      let queued = false
      vi.stubGlobal(
        'fetch',
        vi.fn(async (input: unknown) => {
          if (!queued) {
            queued = true
            await api.current!.queue(goalCreate('during-the-download'))
          }
          return new Response(JSON.stringify(String(input).endsWith('/auth/me') ? user : []), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        }),
      )

      await act(async () => {
        await expect(api.current!.refresh(user, password)).rejects.toThrow('pendentes')
      })

      expect((await storedPayload()).outbox).toHaveLength(1)
    })

    it('says a revision was not saved when the entry is no longer queued', async () => {
      const { api } = await setup()
      await add(api, 'first')
      const first = idOf(api, 'first')
      const other = harness(async () => [])
      await waitFor(() => expect(other.current?.state).toBe('LOCKED'))
      await act(async () => {
        await other.current!.unlock(password, true)
      })
      await act(async () => {
        await other.current!.discard(first)
      })

      await act(async () => {
        await expect(
          api.current!.reviseAndRetry(first, { name: 'Outra' }, { expectedCurrency: null }),
        ).rejects.toThrow('não está mais na fila')
      })
    })

    /**
     * Answers as the server does for the cases here: an UPDATE or DELETE names a
     * record that exists and the version it is at, or it is not applied.
     */
    /** Client resource id → the id the fake server gave it. */
    const created = new Map<string, number>()

    function fakeServer() {
      const versions = new Map<number, number>()
      let nextId = 500
      created.clear()
      return async (envelopes: Envelope[]): Promise<WireResult[]> =>
        envelopes.map((envelope) => {
          const { clientMutationId, resourceType, operation, target, baseVersion } = envelope
          const answer = (resourceId: number, version: number | null): WireResult => ({
            ...appliedResult(clientMutationId, resourceId),
            resourceType,
            operation,
            version,
          })
          if (operation === 'CREATE') {
            nextId += 1
            versions.set(nextId, 0)
            created.set(target.clientResourceId!, nextId)
            return answer(nextId, 0)
          }
          const id = target.serverId
          if (id === undefined || baseVersion === undefined) {
            return {
              ...conflictResult(clientMutationId, resourceType),
              status: 'REJECTED',
              conflict: null,
              error: { code: 'SYNC_BASE_VERSION_REQUIRED', detail: 'Informe a versão.' },
            }
          }
          const version = versions.get(id)
          if (version !== baseVersion) return conflictResult(clientMutationId, resourceType)
          if (operation === 'DELETE') {
            versions.delete(id)
            return answer(id, null)
          }
          versions.set(id, version + 1)
          return answer(id, version + 1)
        })
    }

    async function setupServer() {
      const send = vi.fn(fakeServer())
      const api = await enabledVault(send as never)
      return { api, send }
    }

    /** A second tab, showing the queue as it is stored right now. */
    async function otherTab() {
      const other = harness(async () => [])
      await waitFor(() => expect(other.current?.state).toBe('LOCKED'))
      await act(async () => {
        await other.current!.unlock(password, true)
      })
      return other
    }

    type Request = ReturnType<typeof goalCreate>

    async function queueIn(api: Api, request: Request) {
      await act(async () => {
        await api.current!.queue(request)
      })
    }

    async function replayAll(api: Api) {
      await act(async () => {
        await api.current!.replay()
      })
    }

    const edit: Request = { ...goalCreate('g0'), operation: 'UPDATE' }
    const removal: Request = { ...goalCreate('g0'), operation: 'DELETE', payload: {} }

    const sentFor = (send: { mock: { calls: [Envelope[]][] } }, operation: string) =>
      send.mock.calls
        .flatMap(([envelopes]) => envelopes)
        .filter((envelope) => envelope.operation === operation)

    const serverIdOf = (resource: string) => created.get(resource)!

    /**
     * Queues `first` and enough goals for a second batch, opens the other tab on
     * that queue, then records the first batch and holds the second in flight.
     */
    async function firstBatchRecorded(first: Request) {
      const server = fakeServer()
      const send = vi.fn(server)
      const api = await enabledVault(send as never)
      await queueIn(api, first)
      await add(api, ...Array.from({ length: 20 }, (_, index) => `filler-${index}`))
      const other = await otherTab()

      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      send.mockImplementationOnce(server).mockImplementationOnce(async (envelopes) => {
        await gate
        return server(envelopes)
      })
      let run: Promise<unknown> = Promise.resolve()
      act(() => {
        run = api.current!.replay()
      })
      await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
      const finish = async () => {
        await act(async () => {
          release()
          await run
        })
      }
      return { api, other, send, finish }
    }

    it.each([
      ['edit', edit],
      ['deletion', removal],
    ])(
      'sends a stale tab %s of a creation already recorded with its server id and version',
      async (_name, request) => {
        const { api, other, send, finish } = await firstBatchRecorded(goalCreate('g0'))

        await queueIn(other, request)
        await finish()

        expect(sentFor(send, request.operation)).toEqual([
          expect.objectContaining({
            target: { serverId: serverIdOf('g0') },
            baseVersion: 0,
          }),
        ])
        const stored = await storedPayload()
        expect(stored.outbox).toHaveLength(0)
        expect(stored.syncHistory[0]).toMatchObject({
          operation: request.operation,
          outcome: 'APPLIED',
        })
        expect(api.current!.entries).toHaveLength(0)
      },
    )

    it('sends a new option for an item recorded meanwhile under its client id', async () => {
      const item: Request = { ...goalCreate('item'), resourceType: 'WISHLIST_ITEM' }
      const { other, send, finish } = await firstBatchRecorded(item)

      await queueIn(other, {
        ...goalCreate('option'),
        resourceType: 'PURCHASE_OPTION',
        payload: { item: { clientResourceId: 'item' } },
        dependencies: ['item'],
      })
      await finish()

      expect(
        send.mock.calls
          .flatMap(([envelopes]) => envelopes)
          .filter((envelope) => envelope.resourceType === 'PURCHASE_OPTION'),
      ).toEqual([
        expect.objectContaining({ payload: { item: { clientResourceId: 'item' } } }),
      ])
      expect((await storedPayload()).outbox).toHaveLength(0)
    })

    /** `g0` created on the server while the other tab still shows it as pending. */
    async function createdBehindTheOtherTab() {
      const { api, send } = await setupServer()
      await queueIn(api, goalCreate('g0'))
      const other = await otherTab()
      await replayAll(api)
      return { api, other, send, serverId: serverIdOf('g0') }
    }

    it('gives a second stale edit the version the first one produced', async () => {
      const { api, other, send } = await createdBehindTheOtherTab()

      for (let round = 0; round < 2; round += 1) {
        await queueIn(other, edit)
        await replayAll(api)
      }

      expect(sentFor(send, 'UPDATE').map((envelope) => envelope.baseVersion)).toEqual([0, 1])
      expect((await storedPayload()).outbox).toHaveLength(0)
    })

    it('follows an update applied under the server id of that creation', async () => {
      const { api, other, send, serverId } = await createdBehindTheOtherTab()

      await queueIn(api, { ...edit, clientResourceId: String(serverId), serverId, baseVersion: 0 })
      await replayAll(api)
      await queueIn(other, edit)
      await replayAll(api)

      expect(sentFor(send, 'UPDATE').map((envelope) => envelope.baseVersion)).toEqual([0, 1])
      expect((await storedPayload()).outbox).toHaveLength(0)
    })

    async function refused(api: Api, request: Request) {
      const before = await loadVault()
      await act(async () => {
        await expect(api.current!.queue(request)).rejects.toThrow('não pode mais ser alterado')
      })
      expect(await loadVault()).toStrictEqual(before)
    }

    it('refuses a change to a record already deleted on the server through the queue', async () => {
      const { api, other, serverId } = await createdBehindTheOtherTab()
      const byServerId = { clientResourceId: String(serverId), serverId, baseVersion: 0 }

      await queueIn(api, { ...removal, ...byServerId })
      await replayAll(api)

      await refused(other, edit)
      await refused(other, removal)
      await refused(other, { ...edit, ...byServerId })
    })

    it('refuses a change to a record it knows nothing about', async () => {
      const { api } = await setupServer()

      await refused(api, edit)
      await refused(api, removal)
    })

    it.each([
      ['a conflict', 'CONFLICT', 'CONFLICT'],
      ['a refusal', 'REJECTED', 'FAILED_PERMANENT'],
    ] as const)('keeps %s recorded before a stale retry', async (_name, status, kept) => {
      const { api, send } = await setup()
      await add(api, 'first')
      send.mockImplementationOnce(async () => {
        throw new Error('conexão perdida')
      })
      await replayAll(api)
      const other = await otherTab()
      expect(other.current!.entries[0].status).toBe('FAILED_RETRYABLE')
      send.mockImplementationOnce(async (envelopes) => [
        { ...conflictResult(envelopes[0].clientMutationId, 'GOAL'), status },
      ])
      await replayAll(api)

      await act(async () => {
        await other.current!.retry(idOf(other, 'first'))
      })

      expect((await storedPayload()).outbox[0].status).toBe(kept)
      expect(other.current!.entries[0].status).toBe(kept)
    })

    it.each(['FAILED_RETRYABLE', 'BLOCKED'] as const)('retries a %s entry', async (status) => {
      const { api, send } = await setup()
      await queueIn(api, {
        ...goalCreate('first'),
        dependencies: status === 'BLOCKED' ? ['never-queued'] : [],
      })
      send.mockImplementationOnce(async () => {
        throw new Error('conexão perdida')
      })
      await replayAll(api)
      expect(api.current!.entries[0].status).toBe(status)

      await act(async () => {
        await api.current!.retry(idOf(api, 'first'))
      })

      expect(api.current!.entries[0].status).toBe('PENDING')
    })

    it('opens and syncs a copy that kept only the mappings its queue names', async () => {
      const { api, send } = await setupServer()
      await add(api, 'g0')
      await replayAll(api)
      const serverId = serverIdOf('g0')
      await queueIn(api, { ...edit, clientResourceId: 'g0', serverId, baseVersion: 0 })
      // As the older version stored it: nothing but what the queue refers to.
      const stored = (await loadVault())!
      const { payload, session } = await unlockVault(stored, password)
      await saveVault(
        await resealVault(
          {
            ...payload,
            resourceMappings: payload.resourceMappings.filter((mapping) =>
              payload.outbox.some((entry) => entry.clientResourceId === mapping.clientResourceId),
            ),
          },
          session,
        ),
      )
      act(() => api.current!.lock())
      await act(async () => {
        await api.current!.unlock(password, true)
      })

      await queueIn(api, edit)
      await replayAll(api)

      expect(sentFor(send, 'UPDATE')).toEqual([
        expect.objectContaining({ target: { serverId }, baseVersion: 0 }),
      ])
      expect(api.current!.entries).toHaveLength(0)
    })

    it('refreshes what a direct transaction write refreshes after applying', async () => {
      const { api } = await setup()
      await add(api, 'first')
      const keys = [['accounts-overview'], ['reports', 'annual', 2026], ['forecast', 30, 5]]
      keys.forEach((key) => api.client.setQueryData(key, {}))

      await act(async () => {
        await api.current!.replay()
      })

      expect(keys.map((key) => api.client.getQueryState(key)?.isInvalidated)).toEqual([
        true,
        true,
        true,
      ])
    })
  })

  describe('another account arriving while a write waits for its turn', () => {
    const goal: Parameters<ReturnType<typeof useVault>['queue']>[0] = {
      resourceType: 'GOAL',
      operation: 'CREATE',
      clientResourceId: 'goal-1',
      baseVersion: null,
      payload: { name: 'Reserva' },
      label: 'Reserva',
    }

    /** Asks for `write` behind a held write lock, then signs the other account in. */
    async function writeAcrossAccounts(
      api: Awaited<ReturnType<typeof enabledVault>>,
      write: () => Promise<unknown>,
    ) {
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const held = withWriteLock(() => gate)
      let outcome: unknown
      await act(async () => {
        const asked = write().catch((error: unknown) => error)
        api.client.setQueryData(AUTH_ME_KEY, { ...user, id: 8, displayName: 'Outra' })
        release()
        await held
        outcome = await asked
      })
      return outcome
    }

    async function expectRefused(
      api: Awaited<ReturnType<typeof enabledVault>>,
      outcome: unknown,
      stored: Awaited<ReturnType<typeof loadVault>>,
    ) {
      expect(await loadVault()).toStrictEqual(stored)
      expect(outcome).toEqual(new Error(OTHER_ACCOUNT_MESSAGE))
      expect(api.current!.state).toBe('LOCKED')
      expect(api.current!.error).toBe(OTHER_ACCOUNT_MESSAGE)
      expect(api.current!.entries).toHaveLength(0)
    }

    it('stores no new change', async () => {
      const api = await enabledVault()
      const stored = await loadVault()

      const outcome = await writeAcrossAccounts(api, () => api.current!.queue(goal))

      await expectRefused(api, outcome, stored)
    })

    it('stores no revision', async () => {
      const api = await enabledVault()
      await act(async () => {
        await api.current!.queue(goal)
      })
      const [entry] = api.current!.entries
      const stored = await loadVault()

      const outcome = await writeAcrossAccounts(api, () =>
        api.current!.reviseAndRetry(
          entry.clientMutationId,
          { name: 'Meta de outra conta', currency: 'BRL' },
          { expectedCurrency: 'BRL' },
        ),
      )

      await expectRefused(api, outcome, stored)
    })

    type Vault = ReturnType<typeof useVault>

    it.each<[string, (vault: Vault, id: string) => Promise<void>]>([
      ['retry', (vault, id) => vault.retry(id)],
      ['discard', (vault, id) => vault.discard(id)],
      ['decision to keep the server value', (vault, id) => vault.resolve(id, 'KEEP_SERVER')],
      ['decision to apply the local value', (vault, id) => vault.resolve(id, 'APPLY_LOCAL')],
      ['decision to discard the local value', (vault, id) => vault.resolve(id, 'DISCARD_LOCAL')],
      ['sync preference', (vault) => vault.setAutoSync(false)],
    ])('stores no %s', async (_name, write) => {
      const api = await enabledVault((async (envelopes: { clientMutationId: string }[]) =>
        envelopes.map((envelope) => conflictResult(envelope.clientMutationId, 'GOAL'))) as never)
      await act(async () => {
        await api.current!.queue(goal)
      })
      await act(async () => {
        await api.current!.replay()
      })
      const [entry] = api.current!.entries
      const stored = await loadVault()

      const outcome = await writeAcrossAccounts(api, () =>
        write(api.current!, entry.clientMutationId),
      )

      await expectRefused(api, outcome, stored)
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
