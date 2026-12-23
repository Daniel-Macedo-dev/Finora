import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import GoalsPage from './GoalsPage'

/**
 * A goal queued by an older app version has no stamped base, and the server
 * reads that as reais. The row and the edit form say the same, whatever the
 * base is today.
 */

const store = vi.hoisted(() => ({ payload: null as unknown }))
const vaultPayload = () => store.payload as VaultPayload

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => ({
    state: 'UNLOCKED_OFFLINE',
    entries: vaultPayload().outbox,
    mappings: vaultPayload().resourceMappings,
    counts: { total: vaultPayload().outbox.length },
    queue: async (request: QueueRequest) => {
      const result = queueMutation(vaultPayload(), request)
      store.payload = result.payload
      return result.entry
    },
  }),
}))

beforeEach(() => {
  store.payload = emptyPayload(
    { id: 1, displayName: 'Dona', email: 'owner@example.test' },
    '2026-07-01T00:00:00.000Z',
    [],
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const body = String(input).includes('/settings') ? { baseCurrency: 'JPY' } : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function renderQueuedGoal(stamp?: CurrencyCode) {
  store.payload = queueMutation(vaultPayload(), {
    resourceType: 'GOAL',
    operation: 'CREATE',
    clientResourceId: 'goal-1',
    baseVersion: null,
    ...(stamp ? { baseCurrency: stamp } : {}),
    payload: { name: 'Viagem', targetAmount: 1234.56, currentAmount: 100.5 },
    label: 'Viagem',
  }).payload
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  })
  client.setQueryData(['settings'], { baseCurrency: 'JPY' })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const rowOf = async (name: string) =>
  (await screen.findByRole('heading', { name })).closest('li')!

async function openEdit(name: string) {
  await userEvent.click(await screen.findByRole('button', { name: `Editar ${name}` }))
  return within(await screen.findByRole('dialog', { name: 'Editar meta' }))
}

describe('a goal queued without a stamped base, with the base now in yen', () => {
  it('is shown and edited in reais, with centavos', async () => {
    renderQueuedGoal()

    const row = await rowOf('Viagem')
    expect(row).toHaveTextContent(/R\$\s100,50/)
    expect(row).toHaveTextContent(/de R\$\s1\.234,56/)
    expect(row).not.toHaveTextContent(/JP¥/)

    const dialog = await openEdit('Viagem')
    expect(dialog.getByLabelText('Valor alvo (BRL)')).toHaveValue('1234,56')
    expect(dialog.getByLabelText('Valor atual (BRL)')).toHaveValue('100,50')
  })

  it('keeps the amounts as they were when only the name is edited', async () => {
    renderQueuedGoal()

    const dialog = await openEdit('Viagem')
    await userEvent.clear(dialog.getByLabelText('Nome da meta'))
    await userEvent.type(dialog.getByLabelText('Nome da meta'), 'Viagem longa')
    await userEvent.click(dialog.getByRole('button', { name: 'Salvar' }))

    await rowOf('Viagem longa')
    expect(vaultPayload().outbox).toHaveLength(1)
    expect(vaultPayload().outbox[0].payload).toMatchObject({
      name: 'Viagem longa',
      targetAmount: 1234.56,
      currentAmount: 100.5,
    })
    expect(vaultPayload().outbox[0].baseCurrency).toBeUndefined()
  })
})

describe('a goal queued with a stamped base', () => {
  it('stays in the stamped dollars after the base moved to yen', async () => {
    renderQueuedGoal('USD')

    const row = await rowOf('Viagem')
    expect(row).toHaveTextContent(/de US\$\s1\.234,56/)
    expect(row).not.toHaveTextContent(/JP¥/)

    const dialog = await openEdit('Viagem')
    expect(dialog.getByLabelText('Valor alvo (USD)')).toHaveValue('1234,56')
  })
})
