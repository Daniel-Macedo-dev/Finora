import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, renderHook, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import {
  usePriceHistory,
  usePriceHistoryChart,
  usePriceHistorySummary,
  usePurchaseAnalysis,
  useWishlistItem,
} from './api'
import WishlistItemPage from './WishlistItemPage'

/** A local id never goes to the API, reads included, and nothing loads for ever. */

const WAITING =
  'Este registro ainda está aguardando envio. Envie-o pela central de sincronização e tente de novo.'

const vault = vi.hoisted(() => ({
  state: 'UNLOCKED_ONLINE' as string,
  entries: [] as unknown[],
  mappings: [] as unknown[],
}))

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => vault,
  useOptionalVault: () => vault,
}))

let requests: string[] = []

beforeEach(() => {
  requests = []
  vault.state = 'UNLOCKED_ONLINE'
  vault.entries = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

const negativeRequests = () => requests.filter((url) => /\/-\d|=-\d/.test(url))

/** Retries as the application does, so a refusal that is retried shows up as a wait. */
function wrapper() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: (failureCount) => failureCount < 2 } },
  })
  return ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
}

const READS: [string, () => { error: unknown }][] = [
  ['item detail', () => useWishlistItem(-41)],
  ['purchase analysis', () => usePurchaseAnalysis(-41, true)],
  ['price history', () => usePriceHistory(-41)],
  ['price history summary', () => usePriceHistorySummary(-41)],
  ['price history chart', () => usePriceHistoryChart(-41)],
]

describe('reading under a local id', () => {
  it.each(READS)('refuses the %s at once, asking the server nothing', async (_, useRead) => {
    const { result } = renderHook(useRead, { wrapper: wrapper() })

    await waitFor(() => expect(result.current.error).toMatchObject({ message: WAITING }))
    expect(requests).toEqual([])
  })
})

function openItem(id: number) {
  const Wrapper = wrapper()
  render(
    <Wrapper>
      <MemoryRouter initialEntries={[`/wishlist/${id}`]}>
        <Routes>
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
        </Routes>
      </MemoryRouter>
    </Wrapper>,
  )
}

describe('the page of a local item', () => {
  it.each(['UNLOCKED_ONLINE', 'UNLOCKED_OFFLINE', 'LOCKED'])(
    'says it was not found once it is no longer queued (%s)',
    async (state) => {
      vault.state = state

      openItem(-41)

      expect(await screen.findByText('Item não encontrado')).toBeInTheDocument()
      expect(screen.getByRole('link', { name: 'Voltar para a lista' })).toBeInTheDocument()
      expect(screen.queryByText('Carregando…')).not.toBeInTheDocument()
      expect(negativeRequests()).toEqual([])
    },
  )

  it.each(['UNLOCKED_ONLINE', 'UNLOCKED_OFFLINE'])(
    'still draws one that is queued, from the queue (%s)',
    async (state) => {
      vault.state = state
      vault.entries = [
        {
          clientMutationId: 'm-1',
          resourceType: 'WISHLIST_ITEM',
          operation: 'CREATE',
          target: { clientResourceId: 'c1' },
          clientResourceId: 'c1',
          payload: { name: 'Camera na fila', priority: 'HIGH' },
          dependencies: [],
          status: 'PENDING',
          label: 'Camera na fila',
        },
      ]

      openItem(localId('c1'))

      expect(
        await screen.findByRole('heading', { name: 'Camera na fila' }),
      ).toBeInTheDocument()
      expect(negativeRequests()).toEqual([])
    },
  )
})
