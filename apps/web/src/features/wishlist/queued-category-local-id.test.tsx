import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { localId } from '../../offline/outbox/projection'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import WishlistItemPage from './WishlistItemPage'

/**
 * The queue holds only a category's id. An edit of the queued item keeps it
 * until the person takes the category away.
 */

const store = vi.hoisted(() => ({ payload: null as unknown, queue: null as unknown }))

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => ({
    state: 'UNLOCKED_OFFLINE',
    entries: (store.payload as VaultPayload).outbox,
    mappings: [],
    queue: store.queue,
  }),
}))

const vaultPayload = () => store.payload as VaultPayload
const CATEGORY = { id: 5, name: 'Eletrônicos', type: 'EXPENSE', active: true }

beforeEach(() => {
  store.payload = queueMutation(
    emptyPayload(
      { id: 1, displayName: 'Dona', email: 'owner@example.test' },
      '2026-07-01T00:00:00.000Z',
      [],
    ),
    {
      resourceType: 'WISHLIST_ITEM',
      operation: 'CREATE',
      clientResourceId: 'item-1',
      baseVersion: null,
      payload: { name: 'Notebook', priority: 'HIGH', categoryId: 5 },
      label: 'Notebook',
    },
  ).payload
  store.queue = async (request: QueueRequest) => {
    const result = queueMutation(vaultPayload(), request)
    store.payload = result.payload
    return result.entry
  }
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 404 })))
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function renderPage(categories: unknown[] | null) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  })
  client.setQueryData(['settings'], { baseCurrency: 'BRL' })
  if (categories) client.setQueryData(['categories', 'EXPENSE'], categories)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/wishlist/${localId('item-1')}`]}>
        <Routes>
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return userEvent.setup()
}

async function edit(
  person: ReturnType<typeof userEvent.setup>,
  name: string,
  change?: (dialog: ReturnType<typeof within>) => Promise<void>,
) {
  await person.click(screen.getByRole('button', { name: 'Editar item' }))
  const dialog = within(await screen.findByRole('dialog', { name: 'Editar item' }))
  await person.clear(dialog.getByLabelText('Nome do item'))
  await person.type(dialog.getByLabelText('Nome do item'), name)
  await change?.(dialog)
  await person.click(dialog.getByRole('button', { name: 'Salvar' }))
  await waitFor(() => expect(vaultPayload().outbox[0].payload.name).toBe(name))
}

describe('the category of an item created offline', () => {
  it('is dropped once the person removes it, and stays removed', async () => {
    const person = renderPage([CATEGORY])

    await edit(person, 'Notebook novo', (dialog) =>
      person.selectOptions(dialog.getByLabelText('Categoria (opcional)'), ''),
    )
    await edit(person, 'Notebook usado')

    expect(vaultPayload().outbox).toHaveLength(1)
    expect(vaultPayload().outbox[0].payload).not.toHaveProperty('categoryId')
    expect(screen.queryByText('Eletrônicos', { selector: 'dd' })).not.toBeInTheDocument()
  })

  it('is kept through a rename even when the categories were never cached', async () => {
    const person = renderPage(null)

    await edit(person, 'Notebook novo')

    expect(vaultPayload().outbox[0].payload).toMatchObject({ categoryId: 5 })
  })
})
