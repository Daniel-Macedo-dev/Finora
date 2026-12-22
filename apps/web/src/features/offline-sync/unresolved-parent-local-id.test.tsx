import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import type { OutboxEntry } from '../../offline/outbox/types'
import EditAndRetryDialog from './EditAndRetryDialog'

/**
 * A queue saved by an older version can name a parent by its list number. A
 * change goes back to the queue only when every parent is named for the server
 * and is one the change waits for.
 */

const WAITING =
  'Este registro ainda está aguardando envio. Envie-o pela central de sincronização e tente de novo.'

const vault = vi.hoisted(() => ({
  state: 'UNLOCKED_ONLINE' as string,
  entries: [] as unknown[],
  mappings: [] as unknown[],
  reviseAndRetry: vi.fn(),
}))

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => vault,
  useOptionalVault: () => vault,
}))

function entry(overrides: Partial<OutboxEntry>): OutboxEntry {
  return {
    clientMutationId: 'm-1',
    resourceType: 'PRICE_SNAPSHOT',
    operation: 'CREATE',
    target: { clientResourceId: 'c-1' },
    clientResourceId: 'c-1',
    baseVersion: null,
    payload: {},
    dependencies: [],
    status: 'FAILED_PERMANENT',
    createdAt: '2026-07-01T12:00:00Z',
    updatedAt: '2026-07-01T12:00:00Z',
    attemptCount: 1,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: 'Loja',
    ...overrides,
  }
}

const parents = [
  entry({ clientMutationId: 'm-item', resourceType: 'WISHLIST_ITEM', clientResourceId: 'item-1' }),
  entry({ clientMutationId: 'm-option', resourceType: 'PURCHASE_OPTION', clientResourceId: 'option-1' }),
]

const observation = (refs: Record<string, unknown>, dependencies: string[] = []) =>
  entry({
    payload: { merchant: 'Loja', basePrice: 60, observedOn: '2026-07-01', currency: 'BRL', ...refs },
    dependencies,
  })

beforeEach(() => {
  vault.entries = parents
  vault.reviseAndRetry.mockReset()
  vault.reviseAndRetry.mockResolvedValue(undefined)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function open(target: OutboxEntry) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const onClose = vi.fn()
  render(
    <QueryClientProvider client={client}>
      <EditAndRetryDialog entry={target} onClose={onClose} />
    </QueryClientProvider>,
  )
  return { person: userEvent.setup(), onClose }
}

const save = () => screen.getByRole('button', { name: 'Salvar e tentar de novo' })

describe('saving a refused change that names a parent by a local number', () => {
  it.each([
    ['an option that is not found', { item: { serverId: 7 }, purchaseOption: { serverId: -41 } }, []],
    ['a queued item it does not wait for', { item: { serverId: localId('item-1') } }, []],
    [
      'a queued option it does not wait for',
      { item: { serverId: 7 }, purchaseOption: { serverId: localId('option-1') } },
      [],
    ],
  ] as [string, Record<string, unknown>, string[]][])(
    'is refused for %s',
    async (_, refs, dependencies) => {
      const { person, onClose } = open(observation(refs, dependencies))

      await person.click(save())

      expect(await screen.findByRole('alert')).toHaveTextContent(WAITING)
      expect(vault.reviseAndRetry).not.toHaveBeenCalled()
      expect(onClose).not.toHaveBeenCalled()
    },
  )

  it('says so when the item is not found at all', () => {
    open(
      entry({
        payload: { merchant: 'Loja', basePrice: 60, observedOn: '2026-07-01', item: { serverId: -41 } },
      }),
    )

    expect(save()).toBeDisabled()
    expect(save()).toHaveAccessibleDescription(WAITING)
  })

  it('goes through when the named parents are the ones waited for', async () => {
    const { person } = open(
      observation(
        {
          item: { serverId: localId('item-1') },
          purchaseOption: { serverId: localId('option-1') },
        },
        ['item-1', 'option-1'],
      ),
    )

    await person.click(save())

    await waitFor(() => expect(vault.reviseAndRetry).toHaveBeenCalled())
    expect(vault.reviseAndRetry.mock.calls[0][1]).toMatchObject({
      item: { clientResourceId: 'item-1' },
      purchaseOption: { clientResourceId: 'option-1' },
    })
  })
})
