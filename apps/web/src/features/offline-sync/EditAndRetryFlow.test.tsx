import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { WireResult } from '../../offline/outbox/replay'
import type { OutboxEntry, SyncOperation, SyncResourceType } from '../../offline/outbox/types'
import { deleteVault } from '../../offline/vaultStorage'
import { followsBase, useVault, VaultProvider } from '../../offline/VaultProvider'
import OfflineSyncPage from './OfflineSyncPage'

/**
 * The whole path, with the real vault: a conflicted update is edited in the
 * dialog and comes back out of the queue as a fresh pending mutation.
 */

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

type ConflictShape = NonNullable<WireResult['conflict']>

const VERSION_MISMATCH: ConflictShape = {
  conflictType: 'VERSION_MISMATCH',
  localBaseVersion: 0,
  serverVersion: 5,
  serverSnapshot: { amount: 80, currency: 'JPY' },
  resolutionOptions: ['KEEP_SERVER', 'APPLY_LOCAL', 'EDIT_AND_RETRY', 'DISCARD_LOCAL'],
  detail: 'Alterado em outro dispositivo.',
}

/** What the server answers after the base moved: no snapshot to compare against. */
const BASE_CURRENCY_CHANGED: ConflictShape = {
  conflictType: 'BASE_CURRENCY_CHANGED',
  localBaseVersion: 0,
  serverVersion: 0,
  serverSnapshot: null,
  resolutionOptions: ['EDIT_AND_RETRY', 'DISCARD_LOCAL'],
  detail: 'A moeda base mudou desde que esta alteração foi feita.',
}

function conflictFor(
  clientMutationId: string,
  operation: 'UPDATE' | 'DELETE',
  conflict: ConflictShape,
): WireResult {
  return {
    clientMutationId,
    resourceType: 'TRANSACTION',
    operation,
    status: 'CONFLICT',
    clientResourceId: null,
    resourceId: null,
    version: null,
    result: null,
    conflict,
    error: null,
  }
}

/** What GET /settings and GET /wishlist answer; everything else is an empty list. */
let settingsBody: unknown = []
let wishlistBody: unknown = []
/** How many times GET /settings was asked. */
let settingsRequests = 0

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  settingsBody = []
  wishlistBody = []
  settingsRequests = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return new Response(JSON.stringify(user))
      if (url.includes('/settings')) settingsRequests += 1
      const body = url.includes('/settings')
        ? settingsBody
        : url.includes('/wishlist')
          ? wishlistBody
          : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

interface Envelope {
  clientMutationId: string
  resourceType: SyncResourceType
  operation: SyncOperation
  baseCurrency?: string
  payload: Record<string, unknown>
}

async function conflictedVault(conflict: ConflictShape = VERSION_MISMATCH) {
  return mountVault(
    vi.fn(async (envelopes: Envelope[]) =>
      envelopes.map((envelope) =>
        conflictFor(
          envelope.clientMutationId,
          envelope.operation as 'UPDATE' | 'DELETE',
          conflict,
        ),
      ),
    ),
  )
}

/** The real provider and sync page around an injected transport. */
async function mountVault(send: (envelopes: Envelope[]) => Promise<WireResult[]>) {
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
      <ConnectionProvider>
        <VaultProvider send={send as never}>
          <Probe />
          <MemoryRouter>
            <OfflineSyncPage />
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(api.current?.state).toBe('ABSENT'))
  await act(async () => {
    await api.current!.enable(user, password)
  })
  await waitFor(() => expect(api.current?.state).toBe('UNLOCKED_ONLINE'))
  return api
}

async function queueUpdate(
  api: Awaited<ReturnType<typeof conflictedVault>>,
  extra: { payload?: Record<string, unknown>; baseCurrency?: 'BRL' } = {},
) {
  await act(async () => {
    await api.current!.queue({
      resourceType: 'TRANSACTION',
      operation: 'UPDATE',
      clientResourceId: '11',
      serverId: 11,
      baseVersion: 0,
      payload: extra.payload ?? {
        type: 'EXPENSE',
        amount: 2500,
        description: 'Mercado',
        date: '2026-07-01',
        currency: 'JPY',
      },
      ...(extra.baseCurrency ? { baseCurrency: extra.baseCurrency } : {}),
      label: 'Mercado',
    })
  })
  await act(async () => {
    await api.current!.replay()
  })
  await waitFor(() => expect(api.current!.entries[0]?.status).toBe('CONFLICT'))
}

/**
 * The client's "follows the base" rule mirrors the server's per-handler
 * `baseSensitive` (apps/api/.../offlinesync/handler):
 * - BudgetMutationHandler.java:64-66: CREATE and UPDATE, always.
 * - GoalMutationHandler.java:65-69: CREATE without a currency.
 * - TransactionMutationHandler.java:86-92: CREATE without an account and
 *   without a currency.
 * - WishlistItemMutationHandler.java:69-73: CREATE without a currency.
 * - Purchase options, price snapshots and every DELETE: the default of
 *   MutationHandler.java:48 (false).
 */
describe('followsBase mirrors the server baseSensitive rule', () => {
  const asEntry = (
    resourceType: SyncResourceType,
    operation: SyncOperation,
    payload: Record<string, unknown>,
  ) => ({ resourceType, operation, payload, conflict: null }) as unknown as OutboxEntry

  it.each([
    ['BUDGET', 'CREATE', {}, true],
    ['BUDGET', 'UPDATE', {}, true],
    ['BUDGET', 'DELETE', {}, false],
    ['GOAL', 'CREATE', {}, true],
    ['GOAL', 'CREATE', { currency: 'USD' }, false],
    ['GOAL', 'UPDATE', {}, false],
    ['GOAL', 'DELETE', {}, false],
    ['TRANSACTION', 'CREATE', {}, true],
    ['TRANSACTION', 'CREATE', { currency: 'USD' }, false],
    ['TRANSACTION', 'CREATE', { accountId: 3 }, false],
    ['TRANSACTION', 'UPDATE', {}, false],
    ['TRANSACTION', 'DELETE', {}, false],
    ['WISHLIST_ITEM', 'CREATE', {}, true],
    ['WISHLIST_ITEM', 'CREATE', { currency: 'USD' }, false],
    ['WISHLIST_ITEM', 'UPDATE', {}, false],
    ['WISHLIST_ITEM', 'DELETE', {}, false],
    ['PURCHASE_OPTION', 'CREATE', {}, false],
    ['PURCHASE_OPTION', 'UPDATE', {}, false],
    ['PURCHASE_OPTION', 'DELETE', {}, false],
    ['PRICE_SNAPSHOT', 'CREATE', {}, false],
    ['PRICE_SNAPSHOT', 'UPDATE', {}, false],
    ['PRICE_SNAPSHOT', 'DELETE', {}, false],
  ] as const)('%s %s %j -> %s', (resourceType, operation, payload, expected) => {
    expect(followsBase(asEntry(resourceType, operation, { ...payload }), { ...payload })).toBe(
      expected,
    )
  })
})

describe('editing a conflicted entry end to end', () => {
  it('saves the edit and the entry becomes pending again under a new key', async () => {
    const person = userEvent.setup()
    const api = await conflictedVault()
    await queueUpdate(api)
    const before = api.current!.entries[0]

    await person.click(screen.getByRole('button', { name: 'Resolver conflito: Mercado' }))
    await person.click(screen.getByRole('button', { name: 'Editar e tentar de novo' }))

    // Yen: shown whole, in the resource's own currency.
    const amount = screen.getByLabelText('Valor (JPY)')
    expect(amount).toHaveValue('2500')
    await person.clear(amount)
    await person.type(amount, '3100')
    await person.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(api.current!.entries[0].status).toBe('PENDING'))
    const after = api.current!.entries[0]
    expect(after.payload).toMatchObject({ amount: 3100, description: 'Mercado', currency: 'JPY' })
    expect(after.clientMutationId).not.toBe(before.clientMutationId)
    expect(after.baseVersion).toBe(5)
    expect(after.conflict).toBeNull()
    expect(screen.getByText('Pendente')).toBeVisible()
  })

  it('leaves the entry exactly as it was when the dialog is cancelled', async () => {
    const person = userEvent.setup()
    const api = await conflictedVault()
    await queueUpdate(api)
    const before = api.current!.entries[0]

    await person.click(screen.getByRole('button', { name: 'Resolver conflito: Mercado' }))
    await person.click(screen.getByRole('button', { name: 'Editar e tentar de novo' }))
    await person.type(screen.getByLabelText('Descrição'), ' editado')
    await person.click(screen.getByRole('button', { name: 'Cancelar' }))
    await person.click(screen.getByRole('button', { name: 'Descartar' }))

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.current!.entries[0]).toEqual(before)
    expect(api.current!.entries[0].status).toBe('CONFLICT')
  })
})

describe('a conflict raised by a base currency change', () => {
  it('is edited in the new base, refuses centavos and stamps that base on save', async () => {
    // Queued while the base was reais; the server has since moved to yen. Real
    // writes carry no currency in the payload, and the refusal has no snapshot.
    settingsBody = { baseCurrency: 'JPY' }
    const person = userEvent.setup()
    const api = await conflictedVault(BASE_CURRENCY_CHANGED)
    await queueUpdate(api, {
      baseCurrency: 'BRL',
      payload: { type: 'EXPENSE', amount: 2500, description: 'Mercado', date: '2026-07-01' },
    })
    const before = api.current!.entries[0]
    expect(before.baseCurrency).toBe('BRL')
    expect(before.conflict?.conflictType).toBe('BASE_CURRENCY_CHANGED')
    expect(before.conflict?.serverSnapshot).toBeNull()

    await person.click(screen.getByRole('button', { name: 'Resolver conflito: Mercado' }))
    await person.click(screen.getByRole('button', { name: 'Editar e tentar de novo' }))

    const amount = await screen.findByLabelText('Valor (JPY)')
    expect(screen.queryByLabelText('Valor (BRL)')).not.toBeInTheDocument()

    await person.clear(amount)
    await person.type(amount, '100,50')
    await person.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))
    expect(await screen.findByText('O iene não tem centavos: informe um valor inteiro.')).toBeVisible()
    expect(api.current!.entries[0]).toEqual(before)

    await person.clear(amount)
    await person.type(amount, '1.500')
    await person.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(api.current!.entries[0].status).toBe('PENDING'))
    const after = api.current!.entries[0]
    expect(after.payload).toMatchObject({ amount: 1500, description: 'Mercado' })
    expect(after.baseCurrency).toBe('JPY')
    expect(after.clientMutationId).not.toBe(before.clientMutationId)
  })
})

/**
 * One denomination, chosen once: the currency the dialog shows and validates
 * the amounts in is the one `reviseAndRetry` stamps. Everything below goes
 * through the real provider and a transport that answers like the server.
 */
describe('the currency on screen is the currency that is saved', () => {
  const CONFLICT_NO_SNAPSHOT: ConflictShape = {
    conflictType: 'VERSION_MISMATCH',
    localBaseVersion: null,
    serverVersion: 3,
    serverSnapshot: null,
    resolutionOptions: ['KEEP_SERVER', 'EDIT_AND_RETRY', 'DISCARD_LOCAL'],
    detail: 'Alterado em outro dispositivo.',
  }

  function answer(
    envelope: Envelope,
    outcome: 'CONFLICT' | 'APPLIED',
    conflict: ConflictShape = CONFLICT_NO_SNAPSHOT,
    resourceId = 100,
  ): WireResult {
    return {
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: outcome,
      clientResourceId: null,
      resourceId: outcome === 'APPLIED' ? resourceId : null,
      version: outcome === 'APPLIED' ? 0 : null,
      result: outcome === 'APPLIED' ? { id: resourceId } : null,
      conflict: outcome === 'CONFLICT' ? conflict : null,
      error: null,
    }
  }

  type Api = Awaited<ReturnType<typeof mountVault>>
  type Request = Parameters<NonNullable<Api['current']>['queue']>[0]

  async function queueAll(api: Api, ...requests: Request[]) {
    for (const request of requests) {
      await act(async () => {
        await api.current!.queue(request)
      })
    }
  }

  async function replay(api: Api) {
    await act(async () => {
      await api.current!.replay()
    })
  }

  async function edit(person: ReturnType<typeof userEvent.setup>, label: string) {
    await person.click(screen.getByRole('button', { name: `Resolver conflito: ${label}` }))
    await person.click(screen.getByRole('button', { name: 'Editar e tentar de novo' }))
  }

  const saveButton = () => screen.getByRole('button', { name: 'Salvar e tentar de novo' })
  const entryOf = (api: Api, resourceType: SyncResourceType) =>
    api.current!.entries.find((candidate) => candidate.resourceType === resourceType)!

  const rootCreate: Request = {
    resourceType: 'TRANSACTION',
    operation: 'CREATE',
    clientResourceId: 'tx-1',
    baseVersion: null,
    baseCurrency: 'BRL',
    payload: { type: 'EXPENSE', amount: 25, description: 'Mercado', date: '2026-07-01' },
    label: 'Mercado',
  }

  it('saves nothing when the base moved between drawing the form and saving it', async () => {
    settingsBody = { baseCurrency: 'BRL' }
    const person = userEvent.setup()
    const api = await mountVault(async (envelopes) =>
      envelopes.map((envelope) => answer(envelope, 'CONFLICT')),
    )
    await queueAll(api, rootCreate)
    await replay(api)
    await waitFor(() => expect(api.current!.entries[0]?.status).toBe('CONFLICT'))
    const before = api.current!.entries[0]

    await edit(person, 'Mercado')
    const amount = await screen.findByLabelText('Valor (BRL)')
    await waitFor(() => expect(saveButton()).toBeEnabled())

    // Another device moves the account to yen; this tab has not heard yet.
    settingsBody = { baseCurrency: 'JPY' }
    await person.clear(amount)
    await person.type(amount, '1500')
    await person.click(saveButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A moeda base agora é JPY. Revise os valores e salve de novo.',
    )
    expect(api.current!.entries[0]).toEqual(before)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    // The form redraws in the base the refusal found.
    const yen = await screen.findByLabelText('Valor (JPY)')
    expect(screen.queryByLabelText('Valor (BRL)')).not.toBeInTheDocument()
    await waitFor(() => expect(saveButton()).toBeEnabled())
    await act(async () => {})

    // Reviewed in the new base, the same form saves, and the save asks the
    // server once: the dialog keeps no read of its own.
    await person.clear(yen)
    await person.type(yen, '1500')
    const asked = settingsRequests
    await person.click(saveButton())
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(settingsRequests - asked).toBe(1)
    expect(api.current!.entries[0]).toMatchObject({
      status: 'PENDING',
      baseCurrency: 'JPY',
      payload: { amount: 1500 },
    })
  })

  it('saves nothing when the base moved under a conflicted budget update', async () => {
    // The server treats a budget UPDATE as base-sensitive as well as a CREATE
    // (BudgetMutationHandler.baseSensitive), so the same fresh read applies.
    settingsBody = { baseCurrency: 'BRL' }
    const person = userEvent.setup()
    const sent: Envelope[] = []
    const api = await mountVault(async (envelopes) => {
      sent.push(...envelopes)
      return envelopes.map((envelope) => answer(envelope, 'CONFLICT'))
    })
    await queueAll(api, {
      resourceType: 'BUDGET',
      operation: 'UPDATE',
      clientResourceId: '21',
      serverId: 21,
      baseVersion: 0,
      baseCurrency: 'BRL',
      payload: { month: '2026-07', limitAmount: 400 },
      label: 'Mercado',
    })
    await replay(api)
    await waitFor(() => expect(api.current!.entries[0]?.status).toBe('CONFLICT'))
    const before = api.current!.entries[0]

    await edit(person, 'Mercado')
    const limit = await screen.findByLabelText('Limite (BRL)')
    await waitFor(() => expect(saveButton()).toBeEnabled())

    // Another device moves the account to yen; this tab has not heard yet.
    settingsBody = { baseCurrency: 'JPY' }
    await person.clear(limit)
    await person.type(limit, '1500')
    await person.click(saveButton())

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A moeda base agora é JPY. Revise os valores e salve de novo.',
    )
    expect(api.current!.entries[0]).toEqual(before)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    const yen = await screen.findByLabelText('Limite (JPY)')
    expect(screen.queryByLabelText('Limite (BRL)')).not.toBeInTheDocument()
    await waitFor(() => expect(saveButton()).toBeEnabled())
    await act(async () => {})

    await person.clear(yen)
    await person.type(yen, '1500')
    await person.click(saveButton())
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.current!.entries[0]).toMatchObject({
      status: 'PENDING',
      baseCurrency: 'JPY',
      payload: { limitAmount: 1500 },
    })

    sent.length = 0
    await replay(api)
    expect(sent).toHaveLength(1)
    expect(sent[0].baseCurrency).toBe('JPY')
  })

  it.each([
    [
      'PURCHASE_OPTION',
      { item: { serverId: 7 }, merchant: 'Loja', kind: 'CASH', basePrice: 60 },
    ],
    [
      'PRICE_SNAPSHOT',
      {
        item: { serverId: 7 },
        merchant: 'Loja',
        paymentKind: 'CASH',
        basePrice: 60,
        observedOn: '2026-07-01',
      },
    ],
  ] as const)(
    'saves a USD %s under a reais base in dollars, and the replay carries USD',
    async (resourceType, payload) => {
      settingsBody = { baseCurrency: 'BRL' }
      wishlistBody = [{ id: 7, currency: 'USD' }]
      const person = userEvent.setup()
      const sent: Envelope[] = []
      let conflicting = true
      const api = await mountVault(async (envelopes) => {
        sent.push(...envelopes)
        return envelopes.map((envelope) =>
          answer(envelope, conflicting ? 'CONFLICT' : 'APPLIED'),
        )
      })
      // Queued with the cached base (reais): the wrong denomination for a child.
      await queueAll(api, {
        resourceType,
        operation: 'CREATE',
        clientResourceId: 'child-1',
        baseVersion: null,
        baseCurrency: 'BRL',
        payload,
        label: 'Loja',
      })
      await replay(api)
      await waitFor(() => expect(api.current!.entries[0]?.status).toBe('CONFLICT'))

      await edit(person, 'Loja')
      const price = await screen.findByLabelText('Preço (USD)')
      expect(price).toHaveValue('60,00')
      await person.clear(price)
      await person.type(price, '61,50')
      await person.click(saveButton())

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(api.current!.entries[0]).toMatchObject({
        status: 'PENDING',
        baseCurrency: 'USD',
        payload: { basePrice: 61.5 },
      })

      conflicting = false
      sent.length = 0
      await replay(api)
      expect(sent).toHaveLength(1)
      expect(sent[0].baseCurrency).toBe('USD')
      expect(sent[0].payload).toMatchObject({ basePrice: 61.5 })
    },
  )

  describe('a child of an item that only exists in the queue', () => {
    const parent: Request = {
      resourceType: 'WISHLIST_ITEM',
      operation: 'CREATE',
      clientResourceId: 'item-1',
      baseVersion: null,
      baseCurrency: 'BRL',
      payload: { name: 'Fone', targetPrice: 2500 },
      label: 'Fone',
    }
    const child = (dependencies: string[]): Request => ({
      resourceType: 'PURCHASE_OPTION',
      operation: 'CREATE',
      clientResourceId: 'opt-1',
      baseVersion: null,
      baseCurrency: 'BRL',
      payload: { item: { clientResourceId: 'item-1' }, merchant: 'Loja', kind: 'CASH', basePrice: 2500 },
      dependencies,
      label: 'Loja',
    })

    it('is asked in the yen its parent was revised to, and saved as whole yen', async () => {
      settingsBody = { baseCurrency: 'JPY' }
      const person = userEvent.setup()
      const api = await mountVault(async (envelopes) =>
        envelopes.map((envelope) => answer(envelope, 'CONFLICT')),
      )
      await queueAll(api, parent, child([]))
      await replay(api)
      await waitFor(() => expect(api.current!.counts.conflicts).toBe(2))

      // The parent is revised BRL -> JPY while the base is yen; the base then
      // moves away again. The child follows its parent, not the base.
      const queuedParent = entryOf(api, 'WISHLIST_ITEM')
      await act(async () => {
        await api.current!.reviseAndRetry(queuedParent.clientMutationId, queuedParent.payload, {
          expectedCurrency: 'JPY',
        })
      })
      expect(entryOf(api, 'WISHLIST_ITEM').baseCurrency).toBe('JPY')
      settingsBody = { baseCurrency: 'BRL' }

      await edit(person, 'Loja')
      const price = await screen.findByLabelText('Preço (JPY)')
      expect(screen.queryByLabelText('Preço (BRL)')).not.toBeInTheDocument()
      expect(price).toHaveValue('2500')

      await person.clear(price)
      await person.type(price, '100,50')
      await person.click(saveButton())
      expect(await screen.findByText('O iene não tem centavos: informe um valor inteiro.')).toBeVisible()

      await person.clear(price)
      await person.type(price, '1.500')
      await person.click(saveButton())
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(entryOf(api, 'PURCHASE_OPTION')).toMatchObject({
        status: 'PENDING',
        baseCurrency: 'JPY',
        payload: { basePrice: 1500 },
      })
    })

    async function mappedParent(items: unknown[]) {
      settingsBody = { baseCurrency: 'JPY' }
      wishlistBody = items
      const api = await mountVault(async (envelopes) =>
        envelopes.map((envelope) =>
          envelope.resourceType === 'WISHLIST_ITEM'
            ? answer(envelope, 'APPLIED', undefined, 55)
            : answer(envelope, 'CONFLICT'),
        ),
      )
      await queueAll(api, parent)
      const queuedParent = entryOf(api, 'WISHLIST_ITEM')
      await act(async () => {
        await api.current!.reviseAndRetry(queuedParent.clientMutationId, queuedParent.payload, {
          expectedCurrency: 'JPY',
        })
      })
      settingsBody = { baseCurrency: 'BRL' }
      await queueAll(api, child(['item-1']))
      await replay(api)
      await waitFor(() => expect(api.current!.entries[0]?.status).toBe('CONFLICT'))
      expect(api.current!.mappings).toEqual([
        expect.objectContaining({ clientResourceId: 'item-1', serverId: 55 }),
      ])
      return api
    }

    it('is asked in the currency of the item the parent became on the server', async () => {
      const person = userEvent.setup()
      const api = await mappedParent([{ id: 55, currency: 'JPY' }])

      await edit(person, 'Loja')
      const price = await screen.findByLabelText('Preço (JPY)')
      await person.clear(price)
      await person.type(price, '1.500')
      await person.click(saveButton())

      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
      expect(api.current!.entries[0]).toMatchObject({ baseCurrency: 'JPY', status: 'PENDING' })
    })

    it('cannot be saved, and says why, while the item currency is still unknown', async () => {
      const person = userEvent.setup()
      await mappedParent([])

      await edit(person, 'Loja')
      expect(await screen.findByText('Aguardando a moeda do item para salvar.')).toBeVisible()
      expect(saveButton()).toBeDisabled()
      expect(screen.queryByLabelText(/\(BRL\)/)).not.toBeInTheDocument()
      expect(screen.getByLabelText('Preço')).toBeInTheDocument()
    })
  })

  describe('an instalment plan', () => {
    const INSTALMENTS = {
      item: { serverId: 7 },
      merchant: 'Loja',
      basePrice: 100,
      installmentCount: 3,
      installmentAmount: 40,
      currency: 'BRL',
    }

    it.each([
      ['PURCHASE_OPTION', { ...INSTALMENTS, kind: 'INSTALLMENT' }],
      [
        'PRICE_SNAPSHOT',
        { ...INSTALMENTS, paymentKind: 'INSTALLMENT', observedOn: '2026-07-01' },
      ],
    ] as const)(
      'keeps the %s dialog open when the count or the amount is cleared',
      async (resourceType, payload) => {
        wishlistBody = [{ id: 7, currency: 'BRL' }]
        const person = userEvent.setup()
        const api = await mountVault(async (envelopes) =>
          envelopes.map((envelope) => answer(envelope, 'CONFLICT')),
        )
        await queueAll(api, {
          resourceType,
          operation: 'CREATE',
          clientResourceId: 'child-1',
          baseVersion: null,
          payload,
          label: 'Loja',
        })
        await replay(api)
        await waitFor(() => expect(api.current!.entries[0]?.status).toBe('CONFLICT'))
        const before = api.current!.entries[0]

        await edit(person, 'Loja')
        await person.clear(await screen.findByLabelText('Parcelas'))
        await person.click(saveButton())
        expect(await screen.findByText('Preencha o campo "Parcelas".')).toBeVisible()
        expect(screen.getByRole('dialog')).toBeInTheDocument()
        expect(api.current!.entries[0]).toEqual(before)

        await person.type(screen.getByLabelText('Parcelas'), '3')
        await person.clear(screen.getByLabelText('Valor da parcela (BRL)'))
        await person.click(saveButton())
        expect(await screen.findByText('Informe um valor maior que zero.')).toBeVisible()
        expect(screen.getByRole('dialog')).toBeInTheDocument()
        expect(api.current!.entries[0]).toEqual(before)
      },
    )
  })
})
