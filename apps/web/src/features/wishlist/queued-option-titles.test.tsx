import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import { AWAITING_SYNC_MESSAGE } from '../../offline/outbox/useOutbox'
import WishlistItemPage from './WishlistItemPage'

/**
 * A record queued by 1.1.0 still waits to be sent: the buttons that would act on
 * it are off and say why, in the same words as the goal's button.
 */

const vault = vi.hoisted(() => ({
  state: 'UNLOCKED_ONLINE' as string,
  entries: [] as unknown[],
  mappings: [] as unknown[],
}))

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => vault,
  useOptionalVault: () => vault,
}))

const queued = (resourceType: string, clientResourceId: string, payload: object, dependencies: string[]) => ({
  clientMutationId: `m-${clientResourceId}`,
  resourceType,
  operation: 'CREATE',
  target: { clientResourceId },
  clientResourceId,
  payload,
  dependencies,
  status: 'PENDING',
  label: clientResourceId,
})

beforeEach(() => {
  vault.entries = [
    queued('WISHLIST_ITEM', 'item', { name: 'Câmera na fila', priority: 'HIGH' }, []),
    queued(
      'PURCHASE_OPTION',
      'option',
      { merchant: 'Loja Sintética', kind: 'CASH', basePrice: 100, item: { clientResourceId: 'item' } },
      ['item'],
    ),
  ]
  vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the option buttons of a record still queued', () => {
  it.each(['Registrar preço atual', 'Comprar'])('"%s" is off and says it waits to be sent', async (name) => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={[`/wishlist/${localId('item')}`]}>
          <Routes>
            <Route path="/wishlist/:id" element={<WishlistItemPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )

    const button = await screen.findByRole('button', { name })

    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('title', AWAITING_SYNC_MESSAGE)
    expect(AWAITING_SYNC_MESSAGE).toBe('Este registro está esperando envio na central de sincronização.')
  })
})
