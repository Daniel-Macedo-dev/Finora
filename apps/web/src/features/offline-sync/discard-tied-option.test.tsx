import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { QueueRequest } from '../../offline/outbox/queue'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import OfflineSyncPage from './OfflineSyncPage'

/** Discarding a queued option that typed prices are tied to: the dialog and the row. */

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  email: 'owner@example.test',
  createdAt: '2026-07-01T00:00:00.000Z',
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () =>
      new Response(JSON.stringify([]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function pageWithQueued(requests: QueueRequest[]) {
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  let showPage = () => {}
  function Gate() {
    api.vault = useVault()
    const [visible, setVisible] = useState(false)
    showPage = () => setVisible(true)
    return visible ? <OfflineSyncPage /> : null
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <VaultProvider send={async () => []}>
        <ConnectionProvider>
          <MemoryRouter>
            <Gate />
          </MemoryRouter>
        </ConnectionProvider>
      </VaultProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(api.vault.state).toBe('ABSENT'))
  await act(async () => {
    await api.vault.enable(user, password)
  })
  act(() => api.vault.lock())
  await act(async () => {
    await api.vault.unlock(password, false)
  })
  for (const request of requests) {
    await act(async () => {
      await api.vault.queue(request)
    })
  }
  act(() => showPage())
  return userEvent.setup()
}

const option: QueueRequest = {
  resourceType: 'PURCHASE_OPTION',
  operation: 'CREATE',
  clientResourceId: 'option-1',
  baseVersion: null,
  payload: { item: { serverId: 3 }, merchant: 'Loja A' },
  label: 'Loja A',
}

const price: QueueRequest = {
  resourceType: 'PRICE_SNAPSHOT',
  operation: 'CREATE',
  clientResourceId: 'price-1',
  baseVersion: null,
  payload: { item: { serverId: 3 }, purchaseOption: { clientResourceId: 'option-1' } },
  dependencies: ['option-1'],
  label: 'Preço anotado',
}

async function openDiscard(person: ReturnType<typeof userEvent.setup>) {
  await person.click(await screen.findByRole('button', { name: 'Descartar: Loja A' }))
  return within(await screen.findByRole('dialog', { name: 'Descartar alteração offline' }))
}

describe('discarding a queued option with a price tied to it', () => {
  it('says the price stays, and the price row then says why', async () => {
    const person = await pageWithQueued([option, price])
    const dialog = await openDiscard(person)

    expect(
      dialog.getByText(/O preço ligado a ela continua na fila, sem o vínculo com a opção\./),
    ).toBeInTheDocument()
    await person.click(dialog.getByRole('button', { name: 'Descartar definitivamente' }))

    await waitFor(() => expect(screen.queryByText('Loja A')).not.toBeInTheDocument())
    // The untied change has a new key, so its row is drawn again.
    const row = screen.getByText('Preço anotado').closest('li')!
    expect(row).toHaveTextContent('A opção de compra ligada a esta observação')
    expect(row).toHaveTextContent('o registro ficará sem opção de compra')
  })

  it('keeps the plain text for an option with no price', async () => {
    const person = await pageWithQueued([option])
    const dialog = await openDiscard(person)

    expect(dialog.getByText(/será perdida definitivamente\.$/)).toBeInTheDocument()
    expect(dialog.queryByText(/continua na fila/)).not.toBeInTheDocument()
  })
})
