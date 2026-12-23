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
import { RETRY_POLICY, type SendBatch } from '../../offline/outbox/replay'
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

/** The page's vault, and its transport: answers nothing unless a test says otherwise. */
let current = { vault: null as unknown as ReturnType<typeof useVault> }
let transport: SendBatch = async () => []
beforeEach(() => {
  transport = async () => []
})

/** `sent` are queued first and sent `attempts` times, never answered. */
async function pageWithQueued(
  requests: QueueRequest[],
  { sent = [] as QueueRequest[], attempts = 1 } = {},
) {
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  current = api
  let showPage = () => {}
  function Gate() {
    api.vault = useVault()
    const [visible, setVisible] = useState(false)
    showPage = () => setVisible(true)
    return visible ? <OfflineSyncPage /> : null
  }
  render(
    <QueryClientProvider client={new QueryClient()}>
      <VaultProvider send={(envelopes) => transport(envelopes)}>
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
  for (const request of sent) {
    await act(async () => {
      await api.vault.queue(request)
    })
  }
  for (let attempt = 0; sent.length > 0 && attempt < attempts; attempt += 1) {
    await act(async () => {
      await api.vault.replay()
    })
  }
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

  it('says a sent price with no answer stays, and keeps it', async () => {
    const person = await pageWithQueued([], { sent: [option, price] })
    const dialog = await openDiscard(person)

    expect(
      dialog.getByText(/O preço ligado a ela continua na fila, sem o vínculo com a opção\./),
    ).toBeInTheDocument()
    await person.click(dialog.getByRole('button', { name: 'Excluir o registro' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    // The row says so once the discard is stored: nothing is left writing.
    expect(await screen.findByText(/Esta criação já foi enviada/)).toBeInTheDocument()
    expect(screen.getByText('Preço anotado')).toBeInTheDocument()
  })

  it('names the sent price that leaves the device with an exhausted option', async () => {
    const person = await pageWithQueued([], {
      sent: [option, price],
      attempts: RETRY_POLICY.maxAttempts,
    })
    const dialog = await openDiscard(person)

    expect(
      dialog.getByText(/Um preço ligado a ela que foi enviado sem resposta também sai deste aparelho\./),
    ).toBeInTheDocument()
    expect(dialog.queryByText(/ainda não foi enviado/)).not.toBeInTheDocument()
    await person.click(dialog.getByRole('button', { name: 'Remover deste aparelho' }))

    await waitFor(() => expect(screen.queryByText('Preço anotado')).not.toBeInTheDocument())
  })

  it('names only the never-sent price when no sent one is tied', async () => {
    const person = await pageWithQueued([price], {
      sent: [option],
      attempts: RETRY_POLICY.maxAttempts,
    })
    const dialog = await openDiscard(person)

    expect(
      dialog.getByText(/Um preço que ainda não foi enviado continua na fila, sem o vínculo com a opção\./),
    ).toBeInTheDocument()
    expect(dialog.queryByText(/enviado sem resposta/)).not.toBeInTheDocument()
  })

  it('keeps the plain text for an option with no price', async () => {
    const person = await pageWithQueued([option])
    const dialog = await openDiscard(person)

    expect(dialog.getByText(/será perdida definitivamente\.$/)).toBeInTheDocument()
    expect(dialog.queryByText(/continua na fila/)).not.toBeInTheDocument()
  })
})

describe('discarding a whole queued item with prices under it', () => {
  const item: QueueRequest = {
    resourceType: 'WISHLIST_ITEM',
    operation: 'CREATE',
    clientResourceId: 'item-1',
    baseVersion: null,
    payload: { name: 'Câmera' },
    label: 'Câmera',
  }
  const under = { clientResourceId: 'item-1' }
  const itemOption: QueueRequest = {
    ...option,
    payload: { item: under, merchant: 'Loja A' },
    dependencies: ['item-1'],
  }
  const itemPrice: QueueRequest = {
    ...price,
    payload: { item: under, purchaseOption: { clientResourceId: 'option-1' } },
    dependencies: ['item-1', 'option-1'],
  }
  const UNSENT =
    'As observações de preço ligadas a ela que ainda não foram enviadas também serão removidas.'
  const SENT =
    'As observações de preço novas ligadas a ela também serão removidas, inclusive as já enviadas sem resposta.'

  async function openItemDiscard(person: ReturnType<typeof userEvent.setup>) {
    await person.click(await screen.findByRole('button', { name: 'Descartar: Câmera' }))
    return within(await screen.findByRole('dialog', { name: 'Descartar alteração offline' }))
  }

  it.each([
    ['never sent, under a sent item', UNSENT, [itemOption, itemPrice], [item], 1],
    ['sent with no answer', SENT, [], [item, itemOption, itemPrice], 1],
    ['sent, with the item exhausted', SENT, [], [item, itemOption, itemPrice], RETRY_POLICY.maxAttempts],
  ])('names the prices that go: %s', async (_what, sentence, requests, sent, attempts) => {
    const person = await pageWithQueued(requests, { sent, attempts })

    const dialog = await openItemDiscard(person)

    expect(dialog.getByText(sentence, { exact: false })).toBeInTheDocument()
  })

  it('asks again, with the new text, when the item was sent while the dialog was open', async () => {
    const person = await pageWithQueued([item, itemPrice])
    const dialog = await openItemDiscard(person)
    expect(dialog.queryByText(/observações de preço/)).not.toBeInTheDocument()

    // Sent and unanswered while the dialog stays open.
    await act(async () => {
      await current.vault.unlock(password, true)
    })
    await act(async () => {
      await current.vault.replay()
    })
    await person.click(dialog.getByRole('button', { name: /^(Descartar definitivamente|Excluir o registro)$/ }))

    const again = within(await screen.findByRole('dialog', { name: 'Descartar alteração offline' }))
    expect(again.getByText(SENT, { exact: false })).toBeInTheDocument()
    expect(current.vault.entries.filter((entry) => entry.operation === 'DELETE')).toEqual([])
    await person.click(again.getByRole('button', { name: 'Excluir o registro' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('says a change waiting behind a blocked creation goes with it', async () => {
    const person = await pageWithQueued(
      [{ ...itemPrice, operation: 'UPDATE', label: 'Preço novo' }],
      { sent: [option, price] },
    )
    // The option is refused and the price gets no answer: its creation is blocked.
    transport = async (envelopes) =>
      envelopes
        .filter((envelope) => envelope.resourceType === 'PURCHASE_OPTION')
        .map((envelope) => ({
          clientMutationId: envelope.clientMutationId,
          resourceType: envelope.resourceType,
          operation: envelope.operation,
          status: 'REJECTED' as const,
          clientResourceId: null,
          resourceId: null,
          version: null,
          result: null,
          conflict: null,
          error: null,
        }))
    await act(async () => {
      await current.vault.unlock(password, true)
    })
    for (let count = 0; count < 2; count += 1) {
      await act(async () => {
        await current.vault.replay()
      })
    }

    await person.click(await screen.findByRole('button', { name: 'Descartar: Preço anotado' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Descartar alteração offline' }))

    expect(
      dialog.getByText(/As alterações feitas depois neste registro também serão descartadas\./),
    ).toBeInTheDocument()
    await person.click(dialog.getByRole('button', { name: 'Descartar definitivamente' }))
    await waitFor(() => expect(screen.queryByText('Preço novo')).not.toBeInTheDocument())
  })

  it('says nothing of prices when the discard takes none', async () => {
    // Never sent: only the item's own creation leaves the queue.
    const person = await pageWithQueued([item, itemOption, itemPrice])

    const dialog = await openItemDiscard(person)

    expect(dialog.queryByText(/observações de preço/)).not.toBeInTheDocument()
  })
})
