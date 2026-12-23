import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { claimBatch } from '../../offline/outbox/replay'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import WishlistItemPage from './WishlistItemPage'

/** What the confirmation of a queued option's deletion says goes with it. */

const store = vi.hoisted(() => ({ payload: null as unknown }))

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => {
    const payload = store.payload as VaultPayload
    return {
      state: 'UNLOCKED_OFFLINE',
      entries: payload.outbox,
      mappings: payload.resourceMappings,
      counts: { total: payload.outbox.length },
    }
  },
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const option: QueueRequest = {
  resourceType: 'PURCHASE_OPTION',
  operation: 'CREATE',
  clientResourceId: 'option-1',
  baseVersion: null,
  payload: { item: { serverId: 7 }, merchant: 'Loja A', kind: 'CASH', basePrice: 100 },
  label: 'Loja A',
}

const price: QueueRequest = {
  resourceType: 'PRICE_SNAPSHOT',
  operation: 'CREATE',
  clientResourceId: 'price-1',
  baseVersion: null,
  payload: { item: { serverId: 7 }, purchaseOption: { clientResourceId: 'option-1' } },
  dependencies: ['option-1'],
  label: 'Loja A',
}

const SENTENCE =
  'As observações de preço ligadas a ela que ainda não foram enviadas também serão removidas.'

const SENT_SENTENCE =
  'As observações de preço novas ligadas a ela também serão removidas, inclusive as já enviadas sem resposta.'

/** `sent` are queued first and marked as possibly on the server. */
async function openDialog(requests: QueueRequest[], sent: QueueRequest[] = []) {
  const queue = (from: VaultPayload, added: QueueRequest[]) =>
    added.reduce((payload, request) => queueMutation(payload, request).payload, from)
  const first = queue(
    emptyPayload(
      { id: 1, displayName: 'Dona', email: 'owner@example.test' },
      '2026-07-01T00:00:00.000Z',
      [],
    ),
    sent,
  )
  store.payload = queue(claimBatch(first) ?? first, requests)
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  })
  client.setQueryData(['wishlist', 7], {
    id: 7, name: 'Câmera', notes: null, category: null, currency: 'BRL', referencePrice: null,
    targetPrice: null, priority: 'HIGH', desiredDate: null, status: 'PLANNING', options: [],
    version: 2,
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/wishlist/7']}>
        <Routes>
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir opção de Loja A' }))
  return within(await screen.findByRole('dialog', { name: 'Excluir opção' }))
}

describe('deleting an option that exists only in the queue', () => {
  it('says the unsent price observations tied to it are removed too', async () => {
    const dialog = await openDialog([option, price])

    expect(dialog.getByText(SENTENCE, { exact: false })).toBeInTheDocument()
  })

  it.each([
    ['one sent with no answer', [], [option, price]],
    [
      'one sent with no answer and one never sent',
      [{ ...price, clientResourceId: 'price-2' }],
      [option, price],
    ],
  ])('says sent prices go too, with %s', async (_what, requests, sent) => {
    const dialog = await openDialog(requests, sent)

    expect(dialog.getByText(SENT_SENTENCE, { exact: false })).toBeInTheDocument()
    expect(dialog.queryByText(SENTENCE, { exact: false })).not.toBeInTheDocument()
  })

  it('keeps the unsent wording when only the option was sent', async () => {
    const dialog = await openDialog([price], [option])

    expect(dialog.getByText(SENTENCE, { exact: false })).toBeInTheDocument()
    expect(dialog.queryByText(SENT_SENTENCE, { exact: false })).not.toBeInTheDocument()
  })

  it('says nothing of prices when none are tied to it', async () => {
    const dialog = await openDialog([option])

    expect(dialog.queryByText(SENTENCE, { exact: false })).not.toBeInTheDocument()
  })
})
