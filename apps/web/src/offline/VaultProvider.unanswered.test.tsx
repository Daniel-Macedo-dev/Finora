import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AUTH_ME_KEY } from '../features/auth/api'
import { localItemDetail, projectOptions } from '../features/wishlist/offlineDetail'
import { resetCoordination } from './outbox/coordination'
import { localId, projectList } from './outbox/projection'
import type { QueueRequest } from './outbox/queue'
import { isDue, RETRY_POLICY, type WireEnvelope, type WireResult } from './outbox/replay'
import type { OutboxEntry } from './outbox/types'
import { VaultProvider, useVault } from './VaultProvider'
import { resealVault, unlockVault } from './vaultCrypto'
import { deleteVault, loadVault, saveVault } from './vaultStorage'

/**
 * A change that was sent and got no answer may already be on the server. These
 * check where the server ends after the person changes their mind about it.
 */

// The real module, wrapped so a test can act in the middle of one write.
vi.mock('./vaultStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./vaultStorage')>()
  return { ...actual, saveVault: vi.fn(actual.saveVault) }
})
const storage = await vi.importActual<typeof import('./vaultStorage')>('./vaultStorage')
vi.mock('./vaultCrypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./vaultCrypto')>()
  return { ...actual, resealVault: vi.fn(actual.resealVault) }
})
const vaultCrypto = await vi.importActual<typeof import('./vaultCrypto')>('./vaultCrypto')

const password = 'senha-local-segura'
const owner = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}
const stranger = { ...owner, id: 8, displayName: 'Outra', username: 'outra.sintetica' }

interface ServerRecord {
  id: number
  resourceType: WireEnvelope['resourceType']
  clientResourceId: string | null
  payload: Record<string, unknown>
  version: number
  parentId: number | null
}

type Delivery = 'answered' | 'lost-before' | 'lost-after'

/**
 * The rules of `offlinesync` that matter here: receipts only for what was
 * applied, matched by content; one record per client id; a version on every
 * update and delete; an item takes its options and observations along.
 */
function fakeServer() {
  const records = new Map<number, ServerRecord>()
  const receipts = new Map<string, { hash: string; result: WireResult }>()
  const deliveries: Delivery[] = []
  const answers: WireResult[] = []
  let nextId = 100

  const base = (envelope: WireEnvelope): WireResult => ({
    clientMutationId: envelope.clientMutationId,
    resourceType: envelope.resourceType,
    operation: envelope.operation,
    status: 'APPLIED',
    clientResourceId: envelope.target.clientResourceId ?? null,
    resourceId: envelope.target.serverId ?? null,
    version: null,
    result: null,
    conflict: null,
    error: null,
  })
  const conflict = (
    envelope: WireEnvelope,
    conflictType: NonNullable<WireResult['conflict']>['conflictType'],
  ): WireResult => ({
    ...base(envelope),
    status: 'CONFLICT',
    conflict: {
      conflictType,
      localBaseVersion: envelope.baseVersion ?? null,
      serverVersion: null,
      serverSnapshot: null,
      resolutionOptions: ['KEEP_SERVER', 'DISCARD_LOCAL'],
      detail: conflictType,
    },
  })
  const refusal = (
    envelope: WireEnvelope,
    status: 'REJECTED' | 'DEPENDENCY_MISSING',
    code: string,
  ): WireResult => ({ ...base(envelope), status, error: { code, detail: code } })

  const find = (type: WireEnvelope['resourceType'], target: WireEnvelope['target']) =>
    [...records.values()].find(
      (record) =>
        record.resourceType === type
        && (target.serverId != null
          ? record.id === target.serverId
          : record.clientResourceId === target.clientResourceId),
    )

  function apply(envelope: WireEnvelope): WireResult {
    const hash = JSON.stringify([
      envelope.resourceType,
      envelope.operation,
      envelope.target.serverId ?? null,
      envelope.target.clientResourceId ?? null,
      envelope.baseVersion ?? null,
      envelope.baseCurrency ?? null,
      envelope.payload,
    ])
    const receipt = receipts.get(envelope.clientMutationId)
    if (receipt) {
      return receipt.hash === hash
        ? { ...receipt.result, status: 'ALREADY_APPLIED' }
        : conflict(envelope, 'IDEMPOTENCY_KEY_REUSED')
    }
    const applied = (record: ServerRecord, version: number | null): WireResult => {
      const result = {
        ...base(envelope),
        clientResourceId: record.clientResourceId,
        resourceId: record.id,
        version,
      }
      receipts.set(envelope.clientMutationId, { hash, result })
      return result
    }

    if (envelope.operation === 'CREATE') {
      if (find(envelope.resourceType, envelope.target)) {
        return conflict(envelope, 'RESOURCE_ALREADY_EXISTS')
      }
      const parent = envelope.payload.item as WireEnvelope['target'] | undefined
      const item = parent ? find('WISHLIST_ITEM', parent) : undefined
      if (parent && !item) {
        return parent.clientResourceId
          ? refusal(envelope, 'DEPENDENCY_MISSING', 'SYNC_DEPENDENCY_MISSING')
          : refusal(envelope, 'REJECTED', 'SYNC_DEPENDENCY_NOT_FOUND')
      }
      if (envelope.payload.name === 'recusada') {
        return refusal(envelope, 'REJECTED', 'SYNC_REFERENCE_NOT_FOUND')
      }
      nextId += 1
      const record: ServerRecord = {
        id: nextId,
        resourceType: envelope.resourceType,
        clientResourceId: envelope.target.clientResourceId!,
        payload: envelope.payload,
        version: 0,
        parentId: item?.id ?? null,
      }
      records.set(record.id, record)
      return applied(record, 0)
    }

    if (envelope.baseVersion === undefined) {
      return refusal(envelope, 'REJECTED', 'SYNC_BASE_VERSION_REQUIRED')
    }
    const record = find(envelope.resourceType, envelope.target)
    if (!record) return conflict(envelope, 'REMOTE_DELETED')
    if (record.version !== envelope.baseVersion) return conflict(envelope, 'VERSION_MISMATCH')
    if (envelope.operation === 'DELETE') {
      records.delete(record.id)
      for (const child of [...records.values()]) {
        if (child.parentId === record.id) records.delete(child.id)
      }
      return applied(record, null)
    }
    record.version += 1
    record.payload = envelope.payload
    return applied(record, record.version)
  }

  const send = vi.fn(async (envelopes: WireEnvelope[]): Promise<WireResult[]> => {
    const delivery = deliveries.shift() ?? 'answered'
    if (delivery === 'lost-before') throw new Error('conexão perdida')
    const results = envelopes.map(apply)
    if (delivery === 'lost-after') throw new Error('conexão perdida')
    answers.push(...results)
    return results
  })

  return {
    send,
    records,
    answers,
    lose(...next: Delivery[]) {
      deliveries.push(...next)
    },
    names: () => [...records.values()].map((record) => record.payload.name),
    /** Another device's write. */
    seed(record: Omit<ServerRecord, 'parentId'>) {
      records.set(record.id, { ...record, parentId: null })
    },
  }
}

type Server = ReturnType<typeof fakeServer>
type Api = { current: ReturnType<typeof useVault> | null; client: QueryClient }

function harness(server: Server): Api {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const api: Api = { current: null, client }
  function Probe() {
    api.current = useVault()
    return null
  }
  render(
    <QueryClientProvider client={client}>
      <VaultProvider send={server.send}>
        <Probe />
      </VaultProvider>
    </QueryClientProvider>,
  )
  return api
}

async function enabled(server: Server) {
  const api = harness(server)
  await waitFor(() => expect(api.current?.state).toBe('ABSENT'))
  api.client.setQueryData(AUTH_ME_KEY, owner)
  await act(async () => {
    await api.current!.enable(owner, password)
  })
  return api
}

async function unlocked(server: Server, online = true) {
  const api = harness(server)
  await waitFor(() => expect(api.current?.state).toBe('LOCKED'))
  await act(async () => {
    await api.current!.unlock(password, online)
  })
  return api
}

async function queue(api: Api, request: QueueRequest) {
  await act(async () => {
    await api.current!.queue(request)
  })
}

async function sync(api: Api) {
  await act(async () => {
    await api.current!.replay()
  })
}

async function discard(api: Api, id: string) {
  await act(async () => {
    await api.current!.discard(id)
  })
}

async function stored() {
  return (await unlockVault((await loadVault())!, password)).payload
}

const create = (id = 'g0', name = 'Mercado'): QueueRequest => ({
  resourceType: 'GOAL',
  operation: 'CREATE',
  clientResourceId: id,
  baseVersion: null,
  payload: { name },
  label: name,
})
const edit = (name: string, id = 'g0'): QueueRequest => ({
  ...create(id, name),
  operation: 'UPDATE',
})
const removal = (id = 'g0'): QueueRequest => ({
  ...create(id),
  operation: 'DELETE',
  payload: {},
})
/** A record the server already had, as a screen would name it. */
const onServer = (operation: 'UPDATE' | 'DELETE', name = 'Mercado'): QueueRequest => ({
  resourceType: 'GOAL',
  operation,
  clientResourceId: '5',
  serverId: 5,
  baseVersion: 0,
  payload: operation === 'DELETE' ? {} : { name },
  label: name,
})
const seeded = (server: Server) =>
  server.seed({
    id: 5,
    resourceType: 'GOAL',
    clientResourceId: null,
    payload: { name: 'Antiga' },
    version: 0,
  })

const rowsOf = (server: Server) =>
  [...server.records.values()].map((record) => ({
    id: record.id,
    name: String(record.payload.name),
  }))

/**
 * The names a list shows: the rows the screen holds with the queue laid over
 * them. A creation whose answer was lost has no row there: its id never arrived.
 */
function listed(api: Api, rows: { id: number; name: string }[] = []) {
  return projectList(rows, api.current!.entries, 'GOAL', (row, entry) => ({
    id: row?.id ?? localId(entry.clientResourceId),
    name: String(entry.payload.name),
  })).map((projected) => projected.item.name)
}

/** Nothing left to send, and nothing the person has to resolve. */
async function expectSettled(api: Api) {
  expect(api.current!.entries).toEqual([])
  expect((await stored()).outbox).toEqual([])
}

beforeEach(async () => {
  vi.mocked(saveVault).mockReset()
  vi.mocked(resealVault).mockReset()
  await deleteVault()
  resetCoordination()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown) =>
      new Response(JSON.stringify(String(input).endsWith('/auth/me') ? owner : []), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

describe('a creation whose send got no answer', () => {
  it.each([
    ['A1: deleted after the server had applied it', 'lost-after'],
    ['A2: deleted although the server had not applied it', 'lost-before'],
  ] as const)('%s ends without the record', async (_name, delivery) => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    server.lose(delivery)
    await sync(api)

    await queue(api, removal())
    expect(listed(api)).toEqual([])
    await sync(api)

    expect(server.records.size).toBe(0)
    await expectSettled(api)
    expect(server.answers.map((answer) => answer.status)).not.toContain('CONFLICT')
    expect(server.answers.map((answer) => answer.status)).not.toContain('REJECTED')
  })

  it.each([
    ['lost-after'],
    ['lost-before'],
  ] as const)('A3: an edit after %s ends as one record with the edited values', async (delivery) => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    server.lose(delivery)
    await sync(api)

    await queue(api, edit('Feira'))
    expect(listed(api)).toEqual(['Feira'])
    await sync(api)

    expect(server.names()).toEqual(['Feira'])
    await expectSettled(api)
  })

  it.each([
    ['delete', removal(), []],
    ['edit', edit('Feira'), ['Feira']],
  ] as const)('A5: app closed before the answer, reopened, then %s', async (_name, change, names) => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    // The server applies it, and the page is gone before the answer arrives.
    const apply = server.send.getMockImplementation()!
    server.send.mockImplementationOnce(async (envelopes) => {
      await apply(envelopes)
      return new Promise<WireResult[]>(() => {})
    })
    act(() => {
      void api.current!.replay()
    })
    await waitFor(() => expect(server.records.size).toBe(1))
    cleanup()
    resetCoordination()

    const reopened = await unlocked(server, false)
    await queue(reopened, change)
    act(() => {
      reopened.current!.reconcileOnline(owner)
    })
    await sync(reopened)

    expect(server.names()).toEqual(names)
    await expectSettled(reopened)
  })

  it('A6: created and deleted offline, never sent, sends nothing', async () => {
    const server = fakeServer()
    const first = await enabled(server)
    act(() => first.current!.lock())
    cleanup()
    const api = await unlocked(server, false)

    await queue(api, create())
    await queue(api, removal())

    await expectSettled(api)
    expect(server.send).not.toHaveBeenCalled()
  })

  it('asks again with the same id and the exact same content', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    server.lose('lost-after')
    await sync(api)
    await queue(api, edit('Feira'))
    await sync(api)

    expect(server.send.mock.calls[1][0]).toEqual(server.send.mock.calls[0][0])
  })

  it('treats an entry stored without the field, as v0.0.1 wrote it, as maybe sent', async () => {
    const server = fakeServer()
    const first = await enabled(server)
    await queue(first, create())
    // Applied by a send this copy never heard back from: PENDING, no attempts.
    await server.send([
      {
        clientMutationId: first.current!.entries[0].clientMutationId,
        resourceType: 'GOAL',
        operation: 'CREATE',
        target: { clientResourceId: 'g0' },
        payload: { name: 'Mercado' },
      },
    ])
    const { payload, session } = await unlockVault((await loadVault())!, password)
    const old = payload.outbox.map((entry) => {
      const { notOnServer: _field, ...rest } = entry
      void _field
      return rest as OutboxEntry
    })
    await saveVault(await resealVault({ ...payload, outbox: old }, session))
    cleanup()

    const api = await unlocked(server)
    await queue(api, removal())
    await sync(api)

    expect(server.records.size).toBe(0)
    await expectSettled(api)
  })

  it('S1: deleted, then still unanswered once more, never shows again', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    server.lose('lost-after')
    await sync(api)

    await queue(api, removal())
    expect(listed(api)).toEqual([])
    server.lose('lost-after')
    await sync(api)
    expect(listed(api)).toEqual([])
    await sync(api)

    expect(server.records.size).toBe(0)
    expect(listed(api)).toEqual([])
    await expectSettled(api)
  })

  it('S1: does not show the record while only its deletion is unanswered', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    server.lose('lost-after')
    await sync(api)
    await queue(api, removal())

    server.lose('answered', 'lost-before')
    await sync(api)

    // The server still holds it, a refetched list carries it, and the person
    // already deleted it.
    expect(server.records.size).toBe(1)
    expect(listed(api, rowsOf(server))).toEqual([])
    await sync(api)
    expect(server.records.size).toBe(0)
    await expectSettled(api)
  })

  it.each([
    ['lost-after'],
    ['lost-before'],
  ] as const)('S2: edited then deleted before any sync, after %s', async (delivery) => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    server.lose(delivery)
    await sync(api)

    await queue(api, edit('Feira'))
    await queue(api, removal())
    expect(listed(api)).toEqual([])
    await sync(api)

    expect(server.records.size).toBe(0)
    await expectSettled(api)
  })

  it.each([
    ['A1', removal(), []],
    ['A3', edit('Feira'), ['Feira']],
  ] as const)('S3: finishes as %s after another account came and went', async (_name, change, names) => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    server.lose('lost-after')
    await sync(api)
    act(() => api.current!.lock())

    api.client.setQueryData(AUTH_ME_KEY, stranger)
    await act(async () => {
      await api.current!.unlock(password, true).catch(() => {})
    })
    await sync(api)
    expect(server.send).toHaveBeenCalledTimes(1)

    api.client.setQueryData(AUTH_ME_KEY, owner)
    await act(async () => {
      await api.current!.unlock(password, true)
    })
    await queue(api, change)
    await sync(api)

    expect(server.names()).toEqual(names)
    await expectSettled(api)
  })

  it('collapses an edit into a new creation when the server refuses the first one', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create('g0', 'recusada'))
    server.lose('lost-before')
    await sync(api)

    await queue(api, edit('Feira'))
    await sync(api)
    await sync(api)

    expect(server.names()).toEqual(['Feira'])
    await expectSettled(api)
  })

  it('drops a refused creation and its deletion without an error', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create('g0', 'recusada'))
    server.lose('lost-before')
    await sync(api)

    await queue(api, removal())
    await sync(api)

    expect(server.records.size).toBe(0)
    await expectSettled(api)
  })

  // What the automatic triggers ask of the queue before they replay.
  it.each([
    ['its backoff runs', 1],
    ['its retries ran out', RETRY_POLICY.maxAttempts],
  ])('does not make due what waits behind an entry while %s', async (_name, attempts) => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      server.lose('lost-before')
      await sync(api)
    }
    await queue(api, edit('Feira'))

    const due = (at?: number) =>
      api.current!.entries.filter((entry) => isDue(entry, at)).map((entry) => entry.operation)
    expect(due()).toEqual([])
    expect(due(Date.now() + 2 * RETRY_POLICY.maxDelayMs)).toEqual(
      attempts < RETRY_POLICY.maxAttempts ? ['CREATE'] : [],
    )
  })

  it('keeps what waits behind an entry out of retries, in order', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    for (let attempt = 0; attempt < RETRY_POLICY.maxAttempts; attempt += 1) {
      server.lose('lost-before')
      await sync(api)
    }
    expect(api.current!.entries[0].nextAttemptAt).toBeNull()

    await queue(api, edit('Feira'))
    server.lose('lost-after')
    await sync(api)
    expect(server.send.mock.lastCall![0]).toHaveLength(1)
    expect(server.send.mock.lastCall![0][0].operation).toBe('CREATE')
    expect(api.current!.entries.map((entry) => entry.operation)).toEqual(['CREATE', 'UPDATE'])
    await sync(api)

    expect(server.names()).toEqual(['Feira'])
    await expectSettled(api)
  })
})

describe('an update or deletion whose send got no answer', () => {
  it.each(['lost-after', 'lost-before'] as const)(
    'ends with the second edit after %s',
    async (delivery) => {
      const server = fakeServer()
      seeded(server)
      const api = await enabled(server)
      await queue(api, onServer('UPDATE', 'Primeira'))
      server.lose(delivery)
      await sync(api)

      await queue(api, onServer('UPDATE', 'Segunda'))
      expect(listed(api, rowsOf(server))).toEqual(['Segunda'])
      await sync(api)

      expect(server.names()).toEqual(['Segunda'])
      await expectSettled(api)
    },
  )

  it.each(['lost-after', 'lost-before'] as const)(
    'ends deleted when deleted after the edit got %s',
    async (delivery) => {
      const server = fakeServer()
      seeded(server)
      const api = await enabled(server)
      await queue(api, onServer('UPDATE', 'Primeira'))
      server.lose(delivery)
      await sync(api)

      await queue(api, onServer('DELETE'))
      await sync(api)

      expect(server.records.size).toBe(0)
      await expectSettled(api)
    },
  )

  it('takes no edit of a record whose deletion may have happened, and no second one', async () => {
    const server = fakeServer()
    seeded(server)
    const api = await enabled(server)
    await queue(api, onServer('DELETE'))
    server.lose('lost-after')
    await sync(api)

    await act(async () => {
      await expect(api.current!.queue(onServer('UPDATE', 'Nova'))).rejects.toThrow(
        'marcado para exclusão',
      )
    })
    await queue(api, onServer('DELETE'))
    expect(api.current!.entries).toHaveLength(1)
    await sync(api)
    await expectSettled(api)
  })
})

describe('records that depend on an unanswered creation', () => {
  const item: QueueRequest = { ...create('item', 'Notebook'), resourceType: 'WISHLIST_ITEM' }
  const option: QueueRequest = {
    resourceType: 'PURCHASE_OPTION',
    operation: 'CREATE',
    clientResourceId: 'option',
    baseVersion: null,
    payload: { item: { clientResourceId: 'item' }, merchant: 'Loja', basePrice: 10 },
    dependencies: ['item'],
    label: 'Loja',
  }
  const snapshot: QueueRequest = {
    resourceType: 'PRICE_SNAPSHOT',
    operation: 'CREATE',
    clientResourceId: 'snapshot',
    baseVersion: null,
    payload: {
      item: { clientResourceId: 'item' },
      purchaseOption: { clientResourceId: 'option' },
      merchant: 'Loja',
      basePrice: 10,
    },
    dependencies: ['item', 'option'],
    label: 'Observação',
  }
  const remove = (request: QueueRequest): QueueRequest => ({
    ...request,
    operation: 'DELETE',
    payload: {},
    dependencies: undefined,
  })

  it.each(['lost-after', 'lost-before'] as const)(
    'leaves nothing when the item is deleted after all three got %s',
    async (delivery) => {
      const server = fakeServer()
      const api = await enabled(server)
      for (const request of [item, option, snapshot]) await queue(api, request)
      server.lose(delivery)
      await sync(api)

      await queue(api, remove(item))
      await sync(api)

      expect(server.records.size).toBe(0)
      await expectSettled(api)
      expect(server.answers.map((answer) => answer.status)).not.toContain('CONFLICT')
    },
  )

  it('cancels an option never sent along with its unanswered item', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, item)
    server.lose('lost-after')
    await sync(api)
    await queue(api, option)

    await queue(api, remove(item))
    await sync(api)

    expect(server.records.size).toBe(0)
    await expectSettled(api)
    const sent = server.send.mock.calls.flatMap(([envelopes]) => envelopes)
    expect(sent.map((envelope) => envelope.resourceType)).not.toContain('PURCHASE_OPTION')
  })

  it('drops the edit of an option when its unanswered item is deleted', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    for (const request of [item, option]) await queue(api, request)
    server.lose('lost-after')
    await sync(api)
    await queue(api, { ...option, operation: 'UPDATE', dependencies: undefined })

    await queue(api, remove(item))
    await sync(api)

    expect(server.records.size).toBe(0)
    await expectSettled(api)
  })

  it('stops listing a deleted option while its creation is being asked', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    for (const request of [item, option]) await queue(api, request)
    server.lose('lost-after')
    await sync(api)

    await queue(api, remove(option))
    const parent = api.current!.entries.find((entry) => entry.clientResourceId === 'item')!
    expect(localItemDetail(api.current!.entries, parent, 'BRL').options).toEqual([])
    await sync(api)

    expect(server.names()).toEqual(['Notebook'])
    await expectSettled(api)
  })

  it('stops listing, on a server item, a deleted option still being asked', async () => {
    const server = fakeServer()
    server.seed({
      id: 9,
      resourceType: 'WISHLIST_ITEM',
      clientResourceId: null,
      payload: { name: 'Notebook' },
      version: 0,
    })
    const api = await enabled(server)
    await queue(api, {
      ...option,
      payload: { item: { serverId: 9 }, merchant: 'Loja', basePrice: 10 },
      dependencies: undefined,
    })
    server.lose('lost-after')
    await sync(api)

    await queue(api, remove(option))

    expect(projectOptions([], api.current!.entries, 9)).toEqual([])
    await sync(api)
    expect([...server.records.values()].map((record) => record.resourceType)).toEqual([
      'WISHLIST_ITEM',
    ])
  })
})

describe('discarding', () => {
  const outcomes = async () => (await stored()).syncHistory.map((record) => record.outcome)
  const entryOf = (api: Api, operation: string) =>
    api.current!.entries.find((entry) => entry.operation === operation)!

  it('A4: drops a change that was never sent', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())

    await discard(api, entryOf(api, 'CREATE').clientMutationId)

    await expectSettled(api)
    expect(await outcomes()).toEqual(['DISCARDED'])
    expect(server.send).not.toHaveBeenCalled()
  })

  it('A4: removes from the server a discarded creation that may be on it', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    server.lose('lost-after')
    await sync(api)
    const { clientMutationId } = entryOf(api, 'CREATE')

    await discard(api, clientMutationId)
    await discard(api, clientMutationId)

    // Still queued, and says why; nothing claims it was dropped.
    expect(entryOf(api, 'CREATE').lastError?.detail).toContain('pode estar no Finora')
    expect(await outcomes()).toEqual([])
    expect(listed(api)).toEqual([])
    await sync(api)

    expect(server.records.size).toBe(0)
    expect(await outcomes()).not.toContain('DISCARDED')
    await expectSettled(api)
  })

  it.each(['UPDATE', 'DELETE'] as const)(
    'A4: keeps an unanswered %s, which cannot be taken back',
    async (operation) => {
      const server = fakeServer()
      seeded(server)
      const api = await enabled(server)
      await queue(api, onServer(operation, 'Primeira'))
      server.lose('lost-after')
      await sync(api)

      await discard(api, entryOf(api, operation).clientMutationId)

      expect(entryOf(api, operation).lastError?.detail).toContain('não pode ser descartada')
      expect(await outcomes()).toEqual([])
      await sync(api)
      expect(await outcomes()).toEqual(['APPLIED'])
      await expectSettled(api)
    },
  )

  it('A4: applies the same rule to "Descartar minha alteração"', async () => {
    const server = fakeServer()
    seeded(server)
    const api = await enabled(server)
    await queue(api, onServer('UPDATE', 'Primeira'))
    server.lose('lost-after')
    await sync(api)

    await act(async () => {
      await api.current!.resolve(entryOf(api, 'UPDATE').clientMutationId, 'DISCARD_LOCAL')
    })

    expect(api.current!.entries).toHaveLength(1)
    expect(await outcomes()).toEqual([])
  })

  it.each(['answered', 'lost-after', 'lost-before'] as const)(
    'S4: discarded while being sent, the send %s',
    async (delivery) => {
      const server = fakeServer()
      const api = await enabled(server)
      await queue(api, create())
      const apply = server.send.getMockImplementation()!
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      server.send.mockImplementationOnce(async (envelopes) => {
        await gate
        return apply(envelopes)
      })
      server.lose(delivery)
      let run: Promise<unknown> = Promise.resolve()
      act(() => {
        run = api.current!.replay()
      })
      await waitFor(() => expect(server.send).toHaveBeenCalledTimes(1))

      await discard(api, entryOf(api, 'CREATE').clientMutationId)
      expect(await outcomes()).toEqual([])
      await act(async () => {
        release()
        await run
      })
      await sync(api)

      expect(server.records.size).toBe(0)
      expect(await outcomes()).not.toContain('DISCARDED')
      await expectSettled(api)
    },
  )

  it('refuses to rewrite an entry that may be on the server', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    server.lose('lost-after')
    await sync(api)
    const before = await loadVault()

    await act(async () => {
      await expect(
        api.current!.reviseAndRetry(
          entryOf(api, 'CREATE').clientMutationId,
          { name: 'Outra' },
          { expectedCurrency: 'BRL' },
        ),
      ).rejects.toThrow('pode estar no Finora')
      await api.current!.resolve(entryOf(api, 'CREATE').clientMutationId, 'APPLY_LOCAL')
    })

    expect(await loadVault()).toStrictEqual(before)
  })
})

describe('lock or another account around the write that marks a batch as sent', () => {
  const message = 'A sessão aberta no Finora pertence a outra conta.'
  const queued = async (entries: number) => {
    const server = fakeServer()
    const api = await enabled(server)
    for (let index = 0; index < entries; index += 1) await queue(api, create(`g${index}`))
    return { server, api }
  }
  const arrive = (api: Api, event: 'lock' | 'account') => {
    if (event === 'lock') api.current!.lock()
    else api.client.setQueryData(AUTH_ME_KEY, stranger)
  }
  const expectClosed = (api: Api, event: 'lock' | 'account') => {
    expect(api.current!.state).toBe('LOCKED')
    expect(api.current!.entries).toEqual([])
    if (event === 'lock') expect(api.current!.error).toBeNull()
    else expect(api.current!.error).toContain(message)
  }

  it.each(['lock', 'account'] as const)('sends nothing when %s arrives during it', async (event) => {
    const { server, api } = await queued(1)
    vi.mocked(saveVault).mockImplementationOnce(async (record) => {
      arrive(api, event)
      await storage.saveVault(record)
    })

    await sync(api)

    expect(server.send).not.toHaveBeenCalled()
    expectClosed(api, event)
    expect((await stored()).outbox).toHaveLength(1)
  })

  it.each(['lock', 'account'] as const)(
    'does not send the next batch when %s arrives while it is marked',
    async (event) => {
      const { server, api } = await queued(21)
      const apply = server.send.getMockImplementation()!
      server.send.mockImplementationOnce(async (envelopes) => {
        // The first write from here is the result, the second marks the rest.
        vi.mocked(saveVault)
          .mockImplementationOnce(storage.saveVault)
          .mockImplementationOnce(async (record) => {
            arrive(api, event)
            await storage.saveVault(record)
          })
        return apply(envelopes)
      })

      await sync(api)

      expect(server.send).toHaveBeenCalledTimes(1)
      expectClosed(api, event)
      expect((await stored()).outbox).toHaveLength(1)
    },
  )

  it.each([1, 21])('writes nothing more when locked during a batch of %i entries', async (count) => {
    const { server, api } = await queued(count)
    const apply = server.send.getMockImplementation()!
    let marked = null as Awaited<ReturnType<typeof loadVault>>
    server.send.mockImplementationOnce(async (envelopes) => {
      marked = await loadVault()
      api.current!.lock()
      return apply(envelopes)
    })

    await sync(api)

    expect(server.send).toHaveBeenCalledTimes(1)
    expectClosed(api, 'lock')
    expect(await loadVault()).toStrictEqual(marked)
  })

  it('writes nothing more when locked while the result is sealed', async () => {
    const { server, api } = await queued(1)
    const apply = server.send.getMockImplementation()!
    let marked = null as Awaited<ReturnType<typeof loadVault>>
    server.send.mockImplementationOnce(async (envelopes) => {
      marked = await loadVault()
      vi.mocked(resealVault).mockImplementationOnce(async (payload, session) => {
        api.current!.lock()
        return vaultCrypto.resealVault(payload, session)
      })
      return apply(envelopes)
    })

    await sync(api)

    expectClosed(api, 'lock')
    expect(await loadVault()).toStrictEqual(marked)
  })

  it.each(['lock', 'account'] as const)(
    'keeps an accepted result when %s arrives while it is stored',
    async (event) => {
      const { server, api } = await queued(1)
      const apply = server.send.getMockImplementation()!
      server.send.mockImplementationOnce(async (envelopes) => {
        vi.mocked(saveVault).mockImplementationOnce(async (record) => {
          arrive(api, event)
          await storage.saveVault(record)
        })
        return apply(envelopes)
      })

      await sync(api)

      expectClosed(api, event)
      expect((await stored()).outbox).toEqual([])
    },
  )
})

describe('removing an entry whose retries ran out', () => {
  async function exhaust(api: Api, server: Server) {
    for (let attempt = 0; attempt < RETRY_POLICY.maxAttempts; attempt += 1) {
      server.lose('lost-before')
      await sync(api)
    }
  }
  /** What the screen asks for once its dialog said the entry would be removed. */
  async function remove(api: Api, id: string) {
    await act(async () => {
      await api.current!.discard(id, { removeUnconfirmed: true })
    })
  }
  const idOfEntry = (api: Api, resource: string, operation = 'CREATE') =>
    api.current!.entries.find(
      (entry) => entry.clientResourceId === resource && entry.operation === operation,
    )!.clientMutationId
  const record = async () =>
    (await stored()).syncHistory.map((entry) => `${entry.label} ${entry.outcome}`).sort()
  const resourcesSent = (server: Server, from: number) =>
    server.send.mock.calls
      .slice(from)
      .flatMap(([envelopes]) => envelopes.map((envelope) => envelope.resourceType))

  const item: QueueRequest = { ...create('item', 'Notebook'), resourceType: 'WISHLIST_ITEM' }
  const option: QueueRequest = {
    resourceType: 'PURCHASE_OPTION',
    operation: 'CREATE',
    clientResourceId: 'option',
    baseVersion: null,
    payload: { item: { clientResourceId: 'item' }, merchant: 'Loja', basePrice: 10 },
    dependencies: ['item'],
    label: 'Loja',
  }

  it.each(['UPDATE', 'DELETE'] as const)('removes the %s and queues nothing', async (operation) => {
    const server = fakeServer()
    seeded(server)
    const api = await enabled(server)
    await queue(api, onServer(operation, 'Primeira'))
    await exhaust(api, server)

    await remove(api, api.current!.entries[0].clientMutationId)

    await expectSettled(api)
    expect(await record()).toEqual(['Primeira REMOVED_UNCONFIRMED'])
    await sync(api)
    expect(server.send).toHaveBeenCalledTimes(RETRY_POLICY.maxAttempts)
  })

  it('removes a later edit waiting behind the edit, as discarded', async () => {
    const server = fakeServer()
    seeded(server)
    const api = await enabled(server)
    await queue(api, onServer('UPDATE', 'Primeira'))
    await exhaust(api, server)
    await queue(api, onServer('UPDATE', 'Segunda'))

    await remove(api, api.current!.entries[0].clientMutationId)

    await expectSettled(api)
    expect(await record()).toEqual(['Primeira REMOVED_UNCONFIRMED', 'Segunda DISCARDED'])
  })

  it('removes what depends on the creation or waits behind it, and nothing else', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, item)
    await queue(api, option)
    await exhaust(api, server)
    await queue(api, { ...item, operation: 'UPDATE', label: 'Notebook novo' })
    await queue(api, create('g1', 'Viagem'))

    await remove(api, idOfEntry(api, 'item'))

    expect(api.current!.entries.map((entry) => entry.label)).toEqual(['Viagem'])
    expect(await record()).toEqual([
      'Loja REMOVED_UNCONFIRMED',
      'Notebook REMOVED_UNCONFIRMED',
      'Notebook novo DISCARDED',
    ])
    await sync(api)
    expect(resourcesSent(server, RETRY_POLICY.maxAttempts)).toEqual(['GOAL'])
    await expectSettled(api)
  })

  it('removes only the dependent record when that is the one chosen', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, item)
    await queue(api, option)
    await exhaust(api, server)

    await remove(api, idOfEntry(api, 'option'))

    expect(api.current!.entries.map((entry) => entry.label)).toEqual(['Notebook'])
    await sync(api)
    expect(server.names()).toEqual(['Notebook'])
    await expectSettled(api)
  })

  it.each([
    ['retries have not run out', RETRY_POLICY.maxAttempts - 1, false],
    ['it was asked to be tried again meanwhile', RETRY_POLICY.maxAttempts, true],
  ])('changes nothing when %s', async (_name, attempts, retried) => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      server.lose('lost-before')
      await sync(api)
    }
    const { clientMutationId } = api.current!.entries[0]
    if (retried) {
      // In another tab, say, while this one still shows the removal dialog.
      await act(async () => {
        await api.current!.retry(clientMutationId)
      })
    }
    const before = await loadVault()

    await remove(api, clientMutationId)

    expect(await loadVault()).toStrictEqual(before)
  })

  it.each(['answered', 'lost-before'] as const)(
    'stays removed when it is being sent again and the send is %s',
    async (delivery) => {
      const server = fakeServer()
      const api = await enabled(server)
      await queue(api, create())
      await exhaust(api, server)
      const apply = server.send.getMockImplementation()!
      let release = () => {}
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      server.send.mockImplementationOnce(async (envelopes) => {
        await gate
        return apply(envelopes)
      })
      server.lose(delivery)
      let run: Promise<unknown> = Promise.resolve()
      act(() => {
        run = api.current!.replay()
      })
      await waitFor(() =>
        expect(server.send).toHaveBeenCalledTimes(RETRY_POLICY.maxAttempts + 1),
      )

      await remove(api, api.current!.entries[0].clientMutationId)
      await act(async () => {
        release()
        await run
      })

      await expectSettled(api)
      // An answer that arrives after all is the better record of what happened.
      expect(await record()).toEqual([
        `Mercado ${delivery === 'answered' ? 'APPLIED' : 'REMOVED_UNCONFIRMED'}`,
      ])
    },
  )

  it('removes nothing under another account', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    await exhaust(api, server)
    const { clientMutationId } = api.current!.entries[0]
    const before = await loadVault()
    api.client.setQueryData(AUTH_ME_KEY, stranger)

    await act(async () => {
      await expect(
        api.current!.discard(clientMutationId, { removeUnconfirmed: true }),
      ).rejects.toThrow('outra conta')
    })

    expect(await loadVault()).toStrictEqual(before)
  })
})

describe('two tabs', () => {
  it('S5: the sender locks before the answer to a creation the other tab deleted', async () => {
    const server = fakeServer()
    const api = await enabled(server)
    await queue(api, create())
    const other = await unlocked(server, false)
    const apply = server.send.getMockImplementation()!
    let release = () => {}
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    server.send.mockImplementationOnce(async (envelopes) => {
      const results = await apply(envelopes)
      await gate
      return results
    })
    let run: Promise<unknown> = Promise.resolve()
    act(() => {
      run = api.current!.replay()
    })
    await waitFor(() => expect(server.records.size).toBe(1))

    await queue(other, removal())
    act(() => api.current!.lock())
    await act(async () => {
      release()
      await run
    })
    await act(async () => {
      await api.current!.unlock(password, true)
    })
    await sync(api)

    expect(server.records.size).toBe(0)
    await expectSettled(api)
  })
})
