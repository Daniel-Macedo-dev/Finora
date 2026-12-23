import 'fake-indexeddb/auto'
import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_ME_KEY } from '../features/auth/api'
import type { AuthUser } from '../features/auth/types'
import { createQueryClient } from './connection'
import { resetCoordination } from './outbox/coordination'
import { queueMutation } from './outbox/queue'
import type { WireEnvelope, WireResult } from './outbox/replay'
import type { OutboxEntry } from './outbox/types'
import { setOfflineUnlocked } from './session'
import { createVault, emptyPayload, unlockVault, type VaultPayload } from './vaultCrypto'
import { useVault, VaultProvider } from './VaultProvider'
import { deleteVault, loadVault, saveVault } from './vaultStorage'

/**
 * Version 1.1.0 wrote copies without `ownViews`. Refreshing one rebuilds its
 * views and must lose none of the changes it still holds.
 */

vi.mock('./vaultStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./vaultStorage')>()
  return { ...actual, saveVault: vi.fn(actual.saveVault) }
})

const ana: AuthUser = {
  id: 7,
  displayName: 'Ana',
  username: 'ana',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00Z',
}
const password = 'senha-local-segura'
const SLOW = { timeout: 10_000 }
const LONG = 60_000

const server = {
  /** A read of this path answers 500. */
  failing: null as string | null,
  /** Every read but the session's waits for this. */
  held: null as Promise<void> | null,
  waiting: 0,
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  setOfflineUnlocked(false)
  Object.assign(server, { failing: null, held: null, waiting: 0 })
  vi.mocked(saveVault).mockClear()
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal('fetch', vi.fn(async (input: unknown) => {
    const path = String(input).replace(/^\/api/, '')
    if (path === '/auth/me') return json(ana)
    if (server.held) {
      server.waiting += 1
      await server.held
    }
    if (server.failing && path.startsWith(server.failing)) return json({ detail: 'Falhou.' }, 500)
    return json(path === '/goals' ? [{ id: 1, name: 'Meta de Ana' }] : [])
  }))
})

afterEach(() => vi.unstubAllGlobals())

/** Waiting, refused, conflicting and waiting again, with a mapping and history. */
async function storeOlderCopy() {
  const at = '2026-07-20T12:00:00.000Z'
  // The owner and the entries as that version wrote them: an e-mail, no `notOnServer`.
  let payload: VaultPayload = emptyPayload(
    { id: ana.id, displayName: ana.displayName, email: 'ana@example.test' },
    at,
    [
      { queryKey: ['goals'], data: [{ id: 1, name: 'Meta antiga' }], dataUpdatedAt: Date.parse(at) },
      { queryKey: ['wishlist', 5], data: { name: 'Desejo alheio' }, dataUpdatedAt: Date.parse(at) },
    ],
  )
  for (const [minute, name] of ['esperando', 'recusada', 'conflito', 'esperando 2'].entries()) {
    // Each typed at its own time: replay sends in that order.
    payload = queueMutation(payload, {
      resourceType: 'GOAL',
      operation: 'CREATE',
      clientResourceId: `goal-${name}`,
      baseVersion: null,
      payload: { name },
      label: name,
    }, `2026-07-20T12:0${minute}:00.000Z`).payload
  }
  payload = {
    ...payload,
    outbox: payload.outbox.map((queued): OutboxEntry => {
      const entry = { ...queued }
      delete entry.notOnServer
      if (entry.label === 'recusada') {
        return {
          ...entry,
          status: 'FAILED_PERMANENT',
          attemptCount: 1,
          lastError: { code: 'VALIDATION_FAILED', detail: 'Recusada.' },
        }
      }
      if (entry.label === 'conflito') {
        return {
          ...entry,
          status: 'CONFLICT',
          attemptCount: 1,
          conflict: {
            conflictType: 'RESOURCE_ALREADY_EXISTS',
            localBaseVersion: null,
            serverVersion: 1,
            serverSnapshot: { name: 'conflito' },
            resolutionOptions: ['KEEP_SERVER'],
            detail: 'Já existe.',
          },
        }
      }
      return entry
    }),
    resourceMappings: [
      { resourceType: 'GOAL', clientResourceId: 'goal-anterior', serverId: 55, serverVersion: 1, mappedAt: at },
    ],
    syncHistory: [
      {
        clientMutationId: 'mutation-anterior',
        resourceType: 'GOAL',
        operation: 'CREATE',
        label: 'anterior',
        outcome: 'APPLIED',
        at,
      },
    ],
    syncPreferences: { autoSync: false, lastSyncAt: at },
  }
  const { encrypted } = await createVault(payload, password)
  await saveVault(encrypted)
  vi.mocked(saveVault).mockClear()
  return payload
}

const stored = async () => (await unlockVault((await loadVault())!, password)).payload

async function mountCopy() {
  const send = vi.fn(async (envelopes: WireEnvelope[]): Promise<WireResult[]> =>
    envelopes.map((envelope, index) => ({
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: 'APPLIED',
      clientResourceId: envelope.target.clientResourceId ?? null,
      resourceId: 100 + index,
      version: 0,
      result: null,
      conflict: null,
      error: null,
    })),
  )
  const client = createQueryClient({ queries: { retry: false } })
  client.setQueryData(AUTH_ME_KEY, ana)
  const ref = {} as { vault: ReturnType<typeof useVault> }
  function Probe() {
    ref.vault = useVault()
    return null
  }
  render(
    <QueryClientProvider client={client}>
      <VaultProvider send={send}>
        <Probe />
      </VaultProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(ref.vault.state).toBe('LOCKED'), SLOW)
  const sent = () =>
    send.mock.calls.flatMap(([envelopes]) => envelopes.map((envelope) => envelope.clientMutationId))
  return { ref, send, sent }
}

const idsOf = (entries: OutboxEntry[]) => entries.map((entry) => entry.clientMutationId)

describe('refreshing a copy left by version 1.1.0', () => {
  it.each([{ opened: 'unlocked first', open: true }, { opened: 'still locked', open: false }])(
    'keeps every change and sends each waiting one once, $opened',
    async ({ open }) => {
      const before = await storeOlderCopy()
      const { ref, send, sent } = await mountCopy()
      if (open) await act(() => ref.vault.unlock(password, true))

      await act(async () => {
        expect(await ref.vault.refresh(ana, password)).toBe(true)
      })

      const after = await stored()
      // The record really was rebuilt, and without the view it could not read again.
      expect(after.ownViews).toBe(true)
      expect(after.queries.map((query) => query.queryKey)).not.toContainEqual(['wishlist', 5])
      expect(after.outbox.map((entry) => `${entry.label}:${entry.status}`)).toEqual([
        'esperando:PENDING',
        'recusada:FAILED_PERMANENT',
        'conflito:CONFLICT',
        'esperando 2:PENDING',
      ])
      expect(idsOf(after.outbox)).toEqual(idsOf(before.outbox))
      expect(after.outbox).toEqual(before.outbox)
      expect(after.resourceMappings).toEqual(before.resourceMappings)
      expect(after.syncHistory).toEqual(before.syncHistory)
      expect(after.syncPreferences).toEqual(before.syncPreferences)
      expect(send).not.toHaveBeenCalled()

      await act(async () => {
        await ref.vault.replay()
      })
      await act(async () => {
        await ref.vault.replay()
      })

      const [first, refused, conflicting, last] = before.outbox
      expect(sent()).toEqual([first.clientMutationId, last.clientMutationId])
      expect((await stored()).outbox).toEqual([refused, conflicting])
    },
    LONG,
  )

  it.each([
    {
      failure: 'a view cannot be read',
      fail: () => void (server.failing = '/budgets'),
      message: 'Falhou.',
      writes: 0,
    },
    {
      failure: 'storage refuses the write',
      fail: () => void vi.mocked(saveVault).mockRejectedValueOnce(new Error('sem espaço')),
      message: 'sem espaço',
      writes: 1,
    },
  ])('leaves the stored record as it was when $failure', async ({ fail, message, writes }) => {
    const before = await storeOlderCopy()
    const { ref } = await mountCopy()
    await act(() => ref.vault.unlock(password, true))
    const record = await loadVault()
    fail()

    await act(async () => {
      await expect(ref.vault.refresh(ana, password)).rejects.toThrow(message)
    })

    expect(saveVault).toHaveBeenCalledTimes(writes)
    expect(await loadVault()).toStrictEqual(record)
    const after = await stored()
    expect(after.outbox).toEqual(before.outbox)
    expect(after.queries).toEqual(before.queries)
    act(() => ref.vault.lock())
    await act(() => ref.vault.unlock(password, true))
    expect(ref.vault.entries.map((entry) => entry.clientMutationId)).toEqual(idsOf(before.outbox))
  }, LONG)

  it('does not write the older queue over a sync that ended meanwhile', async () => {
    const before = await storeOlderCopy()
    const { ref, sent } = await mountCopy()
    await act(() => ref.vault.unlock(password, true))
    let release = () => {}
    server.held = new Promise<void>((resolve) => (release = resolve))
    let refreshing!: Promise<boolean>
    act(() => {
      refreshing = ref.vault.refresh(ana, password)
    })
    await waitFor(() => expect(server.waiting).toBeGreaterThan(0), SLOW)

    await act(async () => {
      await ref.vault.replay()
    })
    const synced = await stored()
    const [first, refused, conflicting, last] = before.outbox
    expect(synced.outbox).toEqual([refused, conflicting])
    // Still the older copy: the refresh has not written yet.
    expect(synced.ownViews).toBeUndefined()

    await act(async () => {
      release()
      await refreshing
    })

    const after = await stored()
    expect(after.ownViews).toBe(true)
    expect(after.outbox).toEqual([refused, conflicting])
    expect(after.syncHistory).toEqual(synced.syncHistory)
    expect(after.syncHistory.map((record) => record.clientMutationId).sort()).toEqual(
      [first.clientMutationId, last.clientMutationId, 'mutation-anterior'].sort(),
    )
    expect(after.resourceMappings).toEqual(synced.resourceMappings)
    await act(async () => {
      await ref.vault.replay()
    })
    expect(sent()).toEqual([first.clientMutationId, last.clientMutationId])
  }, LONG)
})
