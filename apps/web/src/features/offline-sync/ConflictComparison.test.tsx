import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import ConflictComparison from './ConflictComparison'
import { formatMoney } from '../../lib/money'
import type { OutboxEntry, SyncResourceType } from '../../offline/outbox/types'

/**
 * A conflict is only readable when both columns speak the resource's currency.
 *
 * <p>The comparison used to print every amount as reais, so a dollar
 * transaction and its offline edit both arrived wearing `R$`. These tests hold
 * both columns to one resolved currency, and hold the "changed" marker to
 * comparing like with like.
 */

function entryOf(
  resourceType: SyncResourceType,
  payload: Record<string, unknown>,
  snapshot: Record<string, unknown> | null,
): OutboxEntry {
  return {
    clientMutationId: 'm-1',
    resourceType,
    operation: 'UPDATE',
    target: { serverId: 1 },
    clientResourceId: 'c-1',
    baseVersion: 1,
    payload,
    dependencies: [],
    status: 'CONFLICT',
    createdAt: '2026-07-01T12:00:00Z',
    updatedAt: '2026-07-01T12:00:00Z',
    attemptCount: 1,
    nextAttemptAt: null,
    lastError: null,
    conflict: {
      conflictType: 'VERSION_MISMATCH',
      localBaseVersion: 1,
      serverVersion: 2,
      serverSnapshot: snapshot,
      resolutionOptions: ['KEEP_SERVER', 'APPLY_LOCAL'],
      detail: 'O servidor tem uma versão mais recente.',
    },
    label: 'Teste',
  }
}

function renderComparison(entry: OutboxEntry, seed?: (client: QueryClient) => void) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  seed?.(client)
  const wrapper = (children: ReactNode) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  return render(wrapper(<ConflictComparison entry={entry} />))
}

/** The two value cells of the row whose header is exactly `label`. */
function cellsOf(label: string): { server: string; local: string; row: HTMLElement } {
  const row = screen.getByRole('rowheader', { name: label }).closest('tr') as HTMLElement
  const cells = within(row).getAllByRole('cell')
  return { server: cells[0].textContent ?? '', local: cells[1].textContent ?? '', row }
}

/** What GET /wishlist answers; every other lookup (names) answers an empty list. */
let wishlistBody: unknown[] = []
/** 'failed' answers GET /wishlist with a 500; 'loading' never answers it. */
let wishlistMode: 'ok' | 'failed' | 'loading' = 'ok'

beforeEach(() => {
  wishlistBody = []
  wishlistMode = 'ok'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const isWishlist = String(input).includes('/wishlist')
      if (isWishlist && wishlistMode === 'loading') return new Promise<Response>(() => undefined)
      if (isWishlist && wishlistMode === 'failed') {
        return new Response(JSON.stringify({ title: 'Erro' }), {
          status: 500,
          headers: { 'Content-Type': 'application/problem+json' },
        })
      }
      const body = isWishlist ? wishlistBody : []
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

describe('conflict amounts in the resource currency', () => {
  it('shows both columns of a dollar transaction in dollars', () => {
    renderComparison(
      entryOf('TRANSACTION', { amount: 25 }, { amount: 80, currency: 'USD' }),
    )
    const { server, local } = cellsOf('Valor')
    expect(server).toContain(formatMoney(80, 'USD'))
    expect(local).toBe(formatMoney(25, 'USD'))
    expect(server).toContain('US$')
    expect(local).toContain('US$')
    expect(server).not.toContain('R$')
    expect(local).not.toContain('R$')
  })

  it('does not flag an unchanged amount as different', () => {
    renderComparison(
      entryOf('TRANSACTION', { amount: 80 }, { amount: 80, currency: 'USD' }),
    )
    const { server, row } = cellsOf('Valor')
    expect(server).not.toContain('(diferente)')
    expect(row.className).not.toContain('sync-row-changed')
  })

  it('still flags a changed amount as different', () => {
    renderComparison(
      entryOf('TRANSACTION', { amount: 25 }, { amount: 80, currency: 'USD' }),
    )
    const { server, row } = cellsOf('Valor')
    expect(server).toContain('(diferente)')
    expect(row.className).toContain('sync-row-changed')
  })

  it('shows yen goals without invented centavos', () => {
    renderComparison(
      entryOf(
        'GOAL',
        { targetAmount: 2000, currentAmount: 300 },
        { targetAmount: 1250, currentAmount: 300, currency: 'JPY' },
      ),
    )
    const target = cellsOf('Valor alvo')
    expect(target.server).toContain(formatMoney(1250, 'JPY'))
    expect(target.local).toBe(formatMoney(2000, 'JPY'))
    expect(target.server).not.toContain(',00')
    expect(target.local).not.toContain(',00')
    expect(target.server).not.toContain('R$')
    const current = cellsOf('Valor atual')
    expect(current.server).not.toContain('(diferente)')
  })

  it('formats budgets in the snapshot currency', () => {
    renderComparison(
      entryOf('BUDGET', { limitAmount: 500 }, { limitAmount: 400, currency: 'EUR' }),
    )
    const { server, local } = cellsOf('Limite')
    expect(server).toContain(formatMoney(400, 'EUR'))
    expect(local).toBe(formatMoney(500, 'EUR'))
  })

  it('formats wishlist item prices in the snapshot currency', () => {
    renderComparison(
      entryOf(
        'WISHLIST_ITEM',
        { referencePrice: 120, targetPrice: 100 },
        { referencePrice: 150, targetPrice: 100, currency: 'GBP' },
      ),
    )
    expect(cellsOf('Preço de referência').local).toBe(formatMoney(120, 'GBP'))
    expect(cellsOf('Preço alvo').server).toContain(formatMoney(100, 'GBP'))
  })

  it('falls back to the queued payload currency when the snapshot has none', () => {
    renderComparison(
      entryOf('GOAL', { targetAmount: 900, currency: 'JPY' }, { targetAmount: 900 }),
    )
    const { server, local } = cellsOf('Valor alvo')
    expect(local).toBe(formatMoney(900, 'JPY'))
    expect(server).toContain(formatMoney(900, 'JPY'))
    expect(server).not.toContain('(diferente)')
  })

  it('skips an unknown snapshot currency instead of crashing', () => {
    renderComparison(
      entryOf(
        'GOAL',
        { targetAmount: 900, currency: 'EUR' },
        { targetAmount: 900, currency: 'XYZ' },
      ),
    )
    expect(cellsOf('Valor alvo').local).toBe(formatMoney(900, 'EUR'))
  })

  it('reads a purchase option in the currency of the parent in the detail cache', () => {
    renderComparison(
      entryOf(
        'PURCHASE_OPTION',
        { basePrice: 60, item: { serverId: 7 } },
        { basePrice: 80, shipping: 10 },
      ),
      (client) => client.setQueryData(['wishlist', 7], { id: 7, name: 'Fone', currency: 'USD' }),
    )
    const { server, local } = cellsOf('Preço')
    expect(server).toContain(formatMoney(80, 'USD'))
    expect(local).toBe(formatMoney(60, 'USD'))
    expect(cellsOf('Frete').server).toContain(formatMoney(10, 'USD'))
  })

  it('reads a price snapshot in the currency of the parent found in the list cache', () => {
    renderComparison(
      entryOf(
        'PRICE_SNAPSHOT',
        { basePrice: 2500, item: { serverId: 9 } },
        { basePrice: 3000 },
      ),
      (client) =>
        client.setQueryData(
          ['wishlist'],
          [
            { id: 8, name: 'Outro', currency: 'EUR' },
            { id: 9, name: 'Câmera', currency: 'JPY' },
          ],
        ),
    )
    const { server, local } = cellsOf('Preço')
    expect(server).toContain(formatMoney(3000, 'JPY'))
    expect(local).toBe(formatMoney(2500, 'JPY'))
    expect(server).not.toContain(',00')
  })

  it('prefers the detail cache over the list cache for the parent', () => {
    renderComparison(
      entryOf('PURCHASE_OPTION', { basePrice: 60, item: { serverId: 7 } }, { basePrice: 60 }),
      (client) => {
        client.setQueryData(['wishlist'], [{ id: 7, currency: 'EUR' }])
        client.setQueryData(['wishlist', 7], { id: 7, currency: 'USD' })
      },
    )
    expect(cellsOf('Preço').local).toBe(formatMoney(60, 'USD'))
  })

  it('prefers a currency carried by the option snapshot over the parent', () => {
    renderComparison(
      entryOf(
        'PURCHASE_OPTION',
        { basePrice: 60, item: { serverId: 7 } },
        { basePrice: 60, currency: 'GBP' },
      ),
      (client) => client.setQueryData(['wishlist', 7], { id: 7, currency: 'USD' }),
    )
    expect(cellsOf('Preço').local).toBe(formatMoney(60, 'GBP'))
  })

  it('ignores an invalid parent currency and moves on', () => {
    renderComparison(
      entryOf('PURCHASE_OPTION', { basePrice: 60, item: { serverId: 7 } }, { basePrice: 60 }),
      (client) => {
        client.setQueryData(['wishlist', 7], { id: 7, currency: 'NOPE' })
        client.setQueryData(['wishlist'], [{ id: 7, currency: 'CAD' }])
      },
    )
    expect(cellsOf('Preço').local).toBe(formatMoney(60, 'CAD'))
  })

  it('reads a legacy payload without any currency as reais', () => {
    renderComparison(
      entryOf('TRANSACTION', { amount: 25 }, { amount: 80 }),
    )
    const { server, local } = cellsOf('Valor')
    expect(server).toContain(formatMoney(80, 'BRL'))
    expect(local).toBe(formatMoney(25, 'BRL'))
    expect(local).toContain('R$')
  })

  it.each(['PURCHASE_OPTION', 'PRICE_SNAPSHOT'] as const)(
    'shows a %s whose parent only exists in the queue as plain numbers, never as reais',
    (resourceType) => {
      renderComparison(
        entryOf(
          resourceType,
          { basePrice: 60, item: { clientResourceId: 'c-item' } },
          { basePrice: 80 },
        ),
        (client) => client.setQueryData(['wishlist'], [{ id: 7, currency: 'USD' }]),
      )
      const { server, local, row } = cellsOf('Preço')
      expect(local).toBe('60')
      expect(server).toContain('80')
      expect(row.textContent).not.toMatch(/R\$|BRL/)
      expect(screen.getByText(/aguardando a moeda do item/i)).toBeVisible()
    },
  )

  it('draws a plain amount with its decimals and thousands, still no currency symbol', () => {
    renderComparison(
      entryOf(
        'PURCHASE_OPTION',
        { basePrice: 1250.5, item: { clientResourceId: 'c-item' } },
        { basePrice: 80 },
      ),
    )
    expect(cellsOf('Preço').local).toBe('1.250,5')
  })

  it('does not mark a resolved child as awaiting', () => {
    renderComparison(
      entryOf('PURCHASE_OPTION', { basePrice: 60, item: { serverId: 7 } }, { basePrice: 80 }),
      (client) => client.setQueryData(['wishlist', 7], { id: 7, currency: 'USD' }),
    )
    expect(screen.queryByText(/aguardando a moeda do item/i)).not.toBeInTheDocument()
  })

  it('does not mark a root legacy entry as awaiting', () => {
    renderComparison(entryOf('TRANSACTION', { amount: 25 }, { amount: 80 }))
    expect(screen.queryByText(/aguardando a moeda/i)).not.toBeInTheDocument()
  })

  it('keeps an empty amount as a dash', () => {
    renderComparison(
      entryOf('PURCHASE_OPTION', { basePrice: 60, item: { serverId: 7 } }, { basePrice: 60 }),
      (client) => client.setQueryData(['wishlist', 7], { id: 7, currency: 'USD' }),
    )
    expect(cellsOf('Frete').local).toBe('—')
  })
})

describe('parent currency without any cache seeding', () => {
  it('learns the currency of a purchase option parent from the wishlist it subscribes to', async () => {
    wishlistBody = [{ id: 7, currency: 'USD' }]
    renderComparison(
      entryOf('PURCHASE_OPTION', { basePrice: 60, item: { serverId: 7 } }, { basePrice: 80 }),
    )
    await waitFor(() => expect(cellsOf('Preço').local).toBe(formatMoney(60, 'USD')))
    const { server, local } = cellsOf('Preço')
    expect(server).toContain(formatMoney(80, 'USD'))
    expect(server).not.toContain('R$')
    expect(local).not.toContain('R$')
  })

  it('learns the currency of a price snapshot parent from the wishlist it subscribes to', async () => {
    wishlistBody = [{ id: 7, currency: 'USD' }]
    renderComparison(
      entryOf('PRICE_SNAPSHOT', { basePrice: 60, item: { serverId: 7 } }, { basePrice: 80 }),
    )
    await waitFor(() => expect(cellsOf('Preço').local).toBe(formatMoney(60, 'USD')))
    expect(cellsOf('Preço').server).toContain(formatMoney(80, 'USD'))
  })

  it('shows yen from a subscribed list without centavos', async () => {
    wishlistBody = [{ id: 7, currency: 'JPY' }]
    renderComparison(
      entryOf('PURCHASE_OPTION', { basePrice: 2500, item: { serverId: 7 } }, { basePrice: 3000 }),
    )
    await waitFor(() => expect(cellsOf('Preço').local).toBe(formatMoney(2500, 'JPY')))
    expect(cellsOf('Preço').server).not.toContain(',00')
    expect(cellsOf('Preço').local).not.toContain(',00')
  })
})

describe('a child whose server parent cannot be read yet', () => {
  it.each([
    ['PURCHASE_OPTION', 'loading'],
    ['PURCHASE_OPTION', 'failed'],
    ['PRICE_SNAPSHOT', 'loading'],
    ['PRICE_SNAPSHOT', 'failed'],
  ] as const)('shows a %s as plain numbers while GET /wishlist is %s', async (resourceType, mode) => {
    wishlistMode = mode
    renderComparison(
      entryOf(resourceType, { basePrice: 60, item: { serverId: 7 } }, { basePrice: 80 }),
    )
    // Let the wishlist request settle (or hang) before reading the screen.
    await act(async () => {})
    const { server, local, row } = cellsOf('Preço')
    expect(local).toBe('60')
    expect(server).toContain('80')
    expect(row.textContent).not.toMatch(/R\$|BRL/)
    expect(screen.getByText(/aguardando a moeda do item/i)).toBeVisible()
  })

  it('switches to the parent currency once the wishlist arrives', async () => {
    wishlistBody = [{ id: 7, currency: 'USD' }]
    renderComparison(
      entryOf('PURCHASE_OPTION', { basePrice: 60, item: { serverId: 7 } }, { basePrice: 80 }),
    )
    await waitFor(() => expect(cellsOf('Preço').local).toBe(formatMoney(60, 'USD')))
    expect(screen.queryByText(/aguardando a moeda do item/i)).not.toBeInTheDocument()
  })
})

describe('purchase option DELETE conflict with an empty payload', () => {
  function deleteEntry(optionId: number) {
    const entry = entryOf('PURCHASE_OPTION', {}, { basePrice: 80 })
    entry.operation = 'DELETE'
    entry.target = { serverId: optionId }
    return entry
  }

  it('finds the parent by the option id among the cached item details', () => {
    renderComparison(deleteEntry(1), (client) => {
      client.setQueryData(['wishlist', 6], { id: 6, currency: 'EUR', options: [{ id: 5 }] })
      client.setQueryData(['wishlist', 7], { id: 7, currency: 'USD', options: [{ id: 1 }] })
    })
    expect(cellsOf('Preço').server).toContain(formatMoney(80, 'USD'))
    expect(cellsOf('Preço').server).not.toContain('R$')
  })

  it('shows plain numbers, not reais, when no cached detail owns that option id', () => {
    renderComparison(deleteEntry(99), (client) => {
      client.setQueryData(['wishlist', 6], { id: 6, currency: 'EUR', options: [{ id: 5 }] })
      client.setQueryData(['wishlist', 7], { id: 7, currency: 'USD', options: [{ id: 1 }] })
    })
    expect(cellsOf('Preço').server).toContain('80')
    expect(cellsOf('Preço').server).not.toMatch(/R\$|BRL/)
  })
})

describe('currency helpers', () => {
  it('imports no BRL-only formatter into the comparison', async () => {
    const modules = import.meta.glob('./ConflictComparison.tsx', {
      query: '?raw',
      import: 'default',
    })
    const entries = Object.entries(modules)
    // A glob that matched nothing would pass forever without reading a file.
    expect(entries).toHaveLength(1)
    const source = (await entries[0][1]()) as string
    expect(source).not.toMatch(/\bformatBRL\b/)
  })
})
