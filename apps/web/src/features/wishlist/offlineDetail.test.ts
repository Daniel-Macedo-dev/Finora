import { describe, expect, it } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import { queueMutation } from '../../offline/outbox/queue'
import { replayOnce, type WireEnvelope } from '../../offline/outbox/replay'
import { emptyPayload } from '../../offline/vaultCrypto'
import type { OutboxEntry } from '../../offline/outbox/types'
import type { PurchaseOption } from './types'
import {
  findLocalItemEntry,
  localItemDetail,
  mappedServerId,
  projectOptions,
  settingsBaseCurrency,
} from './offlineDetail'

function entry(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    clientMutationId: 'mutation-1',
    resourceType: 'WISHLIST_ITEM',
    operation: 'CREATE',
    target: { clientResourceId: 'item-1' },
    clientResourceId: 'item-1',
    baseVersion: null,
    payload: { name: 'Notebook', priority: 'HIGH' },
    dependencies: [],
    status: 'PENDING',
    createdAt: '2026-07-01T00:00:00.000Z',
    updatedAt: '2026-07-01T00:00:00.000Z',
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: 'Notebook',
    ...overrides,
  }
}

const optionEntry = entry({
  clientMutationId: 'mutation-2',
  resourceType: 'PURCHASE_OPTION',
  clientResourceId: 'option-1',
  target: { clientResourceId: 'option-1' },
  dependencies: ['item-1'],
  payload: {
    item: { clientResourceId: 'item-1' },
    merchant: 'Loja A',
    kind: 'CASH',
    basePrice: 100,
    shipping: 20,
    fees: 5,
  },
  label: 'Loja A',
})

const serverOptions: PurchaseOption[] = [
  {
    id: 7,
    merchant: 'Loja do servidor',
    kind: 'CASH',
    basePrice: 500,
    shipping: 0,
    fees: 0,
    nominalCost: 500,
    installmentCount: null,
    installmentAmount: null,
    creditCardId: null,
    creditCardName: null,
    notes: null,
    version: 3,
  },
]

describe('a refused option change and a later accepted one', () => {
  it('leaves the server option as it is', async () => {
    let vault = emptyPayload(
      { id: 1, displayName: 'Dona', email: 'owner@example.test' },
      '2026-07-01T00:00:00.000Z',
      [],
    )
    const change = async (merchant: string, status: 'APPLIED' | 'REJECTED', at: string) => {
      vault = queueMutation(vault, {
        resourceType: 'PURCHASE_OPTION',
        operation: 'UPDATE',
        clientResourceId: '7',
        serverId: 7,
        baseVersion: 3,
        payload: { merchant, kind: 'CASH', basePrice: 500 },
        label: merchant,
      }).payload
      const send = async (envelopes: WireEnvelope[]) =>
        envelopes.map((envelope) => ({
          clientMutationId: envelope.clientMutationId,
          resourceType: envelope.resourceType,
          operation: envelope.operation,
          status,
          clientResourceId: null,
          resourceId: 7,
          version: 3,
          result: null,
          conflict: null,
          error: null,
        }))
      vault = (await replayOnce(vault, send, () => at)).payload
    }

    await change('Loja recusada', 'REJECTED', '2026-07-01T00:00:00.000Z')
    await change('Loja do servidor', 'APPLIED', '2026-07-02T00:00:00.000Z')

    const rows = projectOptions(serverOptions, vault.outbox, 1, vault.resourceMappings)
    expect(rows).toEqual([{ item: serverOptions[0], pending: null, entry: null }])
    expect(vault.outbox).toMatchObject([{ status: 'FAILED_PERMANENT' }])
  })
})

describe('the options of an item that was sent while they waited', () => {
  const sent = (serverId: number) => ({
    resourceType: 'WISHLIST_ITEM' as const,
    clientResourceId: 'item-1',
    serverId,
    serverVersion: 0,
    mappedAt: '2026-07-01T00:00:00.000Z',
  })

  it('keeps an option that names the item by the client id it was created with', () => {
    const rows = projectOptions(serverOptions, [optionEntry], 42, [sent(42)])

    expect(rows.map((row) => row.item.merchant)).toEqual(['Loja A', 'Loja do servidor'])
  })

  it('leaves out an option of another item', () => {
    expect(projectOptions(serverOptions, [optionEntry], 42, [sent(43)])).toHaveLength(1)
  })
})

describe('offline wishlist item detail', () => {
  it('finds the queued creation a negative list id stands for', () => {
    const item = entry()
    const found = findLocalItemEntry([item], localId('item-1'))
    expect(found).toBe(item)
  })

  it('ignores positive ids, which belong to the server', () => {
    expect(findLocalItemEntry([entry()], 42)).toBeNull()
  })

  it('builds a detail view out of the queued payload', () => {
    const detail = localItemDetail([entry()], entry(), 'BRL')
    expect(detail.name).toBe('Notebook')
    expect(detail.priority).toBe('HIGH')
    expect(detail.id).toBeLessThan(0)
    expect(detail.options).toHaveLength(0)
  })

  it.each(['BRL', 'USD', 'JPY'] as const)('carries the currency it is given (%s)', (currency) => {
    expect(localItemDetail([entry()], entry(), currency).currency).toBe(currency)
  })

  it('shows a queued item in the currency it was created with, not the base', () => {
    const queued = entry({ payload: { name: 'Camera', priority: 'HIGH', currency: 'USD' } })
    expect(localItemDetail([queued], queued, 'BRL').currency).toBe('USD')
    const yen = entry({ payload: { name: 'Console', priority: 'HIGH', currency: 'JPY' } })
    expect(localItemDetail([yen], yen, 'BRL').currency).toBe('JPY')
  })

  it('keeps the base for a queued item created without a chosen currency', () => {
    expect(localItemDetail([entry()], entry(), 'EUR').currency).toBe('EUR')
  })

  it('falls back to the base when the queued currency is not a known one', () => {
    const queued = entry({ payload: { name: 'Camera', priority: 'HIGH', currency: 'XXX' } })
    expect(localItemDetail([queued], queued, 'BRL').currency).toBe('BRL')
    const numeric = entry({ payload: { name: 'Camera', priority: 'HIGH', currency: 5 } })
    expect(localItemDetail([numeric], numeric, 'BRL').currency).toBe('BRL')
  })

  it('attaches options queued against the item client id', () => {
    const detail = localItemDetail([entry(), optionEntry], entry(), 'BRL')
    expect(detail.options).toHaveLength(1)
    expect(detail.options[0].merchant).toBe('Loja A')
    // Base price plus shipping plus fees — the three numbers the user typed.
    expect(detail.options[0].nominalCost).toBe(125)
    expect(detail.options[0].id).toBe(localId('option-1'))
  })

  it('does not attach an option queued against a different item', () => {
    const foreign = { ...optionEntry, dependencies: ['item-2'] }
    expect(localItemDetail([entry(), foreign], entry(), 'BRL').options).toHaveLength(0)
  })
})

describe('the base currency a locally projected item is denominated in', () => {
  it('reads the base currency out of the cached settings', () => {
    expect(settingsBaseCurrency({ baseCurrency: 'USD', minimumCashBuffer: 500 })).toBe('USD')
    expect(settingsBaseCurrency({ baseCurrency: 'JPY' })).toBe('JPY')
  })

  it('falls back to BRL when the settings are not cached yet', () => {
    expect(settingsBaseCurrency(undefined)).toBe('BRL')
    expect(settingsBaseCurrency(null)).toBe('BRL')
  })

  it('falls back to BRL when the cached value is not a known currency', () => {
    expect(settingsBaseCurrency({})).toBe('BRL')
    expect(settingsBaseCurrency({ baseCurrency: 'XXX' })).toBe('BRL')
    expect(settingsBaseCurrency({ baseCurrency: 42 })).toBe('BRL')
    expect(settingsBaseCurrency('USD')).toBe('BRL')
  })
})

describe('following an item once the server accepts it', () => {
  const mapping = {
    resourceType: 'WISHLIST_ITEM' as const,
    clientResourceId: 'item-1',
    serverId: 91,
    serverVersion: 0,
    mappedAt: '2026-07-01T00:00:00.000Z',
  }

  it('resolves the local id to the id replay assigned', () => {
    expect(mappedServerId([mapping], localId('item-1'))).toBe(91)
  })

  it('returns nothing while the creation is still unmapped', () => {
    expect(mappedServerId([], localId('item-1'))).toBeNull()
  })

  it('never redirects a server id', () => {
    expect(mappedServerId([mapping], 5)).toBeNull()
  })

  it('ignores a mapping for a different resource type', () => {
    const budget = { ...mapping, resourceType: 'BUDGET' as const }
    expect(mappedServerId([budget], localId('item-1'))).toBeNull()
  })
})

describe('purchase option projection', () => {
  it('keeps untouched server options as they are', () => {
    const rows = projectOptions(serverOptions, [], 7)
    expect(rows).toHaveLength(1)
    expect(rows[0].pending).toBeNull()
  })

  it('adds an option created offline under this server item', () => {
    const created = {
      ...optionEntry,
      dependencies: [],
      payload: { ...optionEntry.payload, item: { serverId: 7 } },
    }
    const rows = projectOptions(serverOptions, [created], 7)
    expect(rows).toHaveLength(2)
    expect(rows[0].pending).toBe('CREATED')
    expect(rows[0].item.merchant).toBe('Loja A')
  })

  it('never shows an option created offline under a different item', () => {
    const other = {
      ...optionEntry,
      dependencies: [],
      payload: { ...optionEntry.payload, item: { serverId: 99 } },
    }
    expect(projectOptions(serverOptions, [other], 7)).toHaveLength(1)
  })

  const editBehind = (create: OutboxEntry, payload: Record<string, unknown>): OutboxEntry => ({
    ...create,
    clientMutationId: `${create.clientMutationId}-edit`,
    operation: 'UPDATE',
    payload,
  })

  it('shows the edits waiting behind an unanswered local item and its option', () => {
    const item = entry()
    const detail = localItemDetail(
      [
        item,
        optionEntry,
        editBehind(item, { name: 'Notebook novo', priority: 'LOW' }),
        editBehind(optionEntry, { merchant: 'Loja B', basePrice: 90 }),
      ],
      item,
      'BRL',
    )

    expect([detail.name, detail.priority]).toEqual(['Notebook novo', 'LOW'])
    expect(detail.options.map((option) => [option.merchant, option.nominalCost]))
      .toEqual([['Loja B', 90]])
  })

  it('shows the edit waiting behind an unanswered option of a server item', () => {
    const created = {
      ...optionEntry,
      dependencies: [],
      payload: { ...optionEntry.payload, item: { serverId: 7 } },
    }
    const edit = editBehind(created, { merchant: 'Loja B', basePrice: 90 })

    const rows = projectOptions(serverOptions, [created, edit], 7)

    expect(rows.map((row) => row.item.merchant)).toEqual(['Loja B', 'Loja do servidor'])
  })

  it('lays a queued edit over the server option and keeps its id', () => {
    const edit = entry({
      resourceType: 'PURCHASE_OPTION',
      operation: 'UPDATE',
      target: { serverId: 7 },
      clientResourceId: '7',
      baseVersion: 3,
      payload: { merchant: 'Loja renomeada', basePrice: 450, shipping: 0, fees: 0 },
    })
    const rows = projectOptions(serverOptions, [edit], 7)
    expect(rows).toHaveLength(1)
    expect(rows[0].pending).toBe('UPDATED')
    expect(rows[0].item.id).toBe(7)
    expect(rows[0].item.merchant).toBe('Loja renomeada')
    expect(rows[0].item.nominalCost).toBe(450)
  })

  it('reads what a queued edit no longer carries as cleared', () => {
    const full: PurchaseOption = { ...serverOptions[0], shipping: 30, fees: 8, notes: 'Antiga' }
    // What "edit and try again" leaves after the person empties these fields.
    const edit = entry({
      resourceType: 'PURCHASE_OPTION',
      operation: 'UPDATE',
      target: { serverId: 7 },
      clientResourceId: '7',
      baseVersion: 3,
      payload: { merchant: 'Loja do servidor', kind: 'CASH', basePrice: 500 },
    })
    const [row] = projectOptions([full], [edit], 7)
    expect(row.item).toMatchObject({ shipping: 0, fees: 0, notes: null, nominalCost: 500 })
  })

  it('keeps a queued deletion visible rather than hiding the row', () => {
    const removal = entry({
      resourceType: 'PURCHASE_OPTION',
      operation: 'DELETE',
      target: { serverId: 7 },
      clientResourceId: '7',
      baseVersion: 3,
      payload: {},
    })
    const rows = projectOptions(serverOptions, [removal], 7)
    expect(rows[0].pending).toBe('DELETED')
    expect(rows[0].item.merchant).toBe('Loja do servidor')
  })

  it('ignores an edit aimed at an option this item does not own', () => {
    const foreign = entry({
      resourceType: 'PURCHASE_OPTION',
      operation: 'UPDATE',
      target: { serverId: 999 },
      clientResourceId: '999',
      baseVersion: 1,
      payload: { merchant: 'De outro item' },
    })
    const rows = projectOptions(serverOptions, [foreign], 7)
    expect(rows).toHaveLength(1)
    expect(rows[0].pending).toBeNull()
  })
})
