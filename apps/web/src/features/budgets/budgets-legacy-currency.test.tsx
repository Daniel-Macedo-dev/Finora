import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import { currentMonth } from '../../lib/month'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import BudgetsPage from './BudgetsPage'

/**
 * A budget queued by an older app version has no stamped base, and the server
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

const month = currentMonth()
const CATEGORY = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true }

beforeEach(() => {
  store.payload = emptyPayload(
    { id: 1, displayName: 'Dona', email: 'owner@example.test' },
    '2026-07-01T00:00:00.000Z',
    [],
  )
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.includes('/budgets')
        ? {
            month,
            baseCurrency: 'JPY',
            totalLimit: 0,
            totalConsumed: 0,
            totalRemaining: 0,
            percentUsed: 0,
            exceededCount: 0,
            warningCount: 0,
            incompleteCount: 0,
            staleCount: 0,
            budgets: [],
          }
        : url.includes('/categories')
          ? [CATEGORY]
          : url.includes('/settings')
            ? { baseCurrency: 'JPY' }
            : []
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

function renderQueuedBudget(stamp?: CurrencyCode) {
  store.payload = queueMutation(vaultPayload(), {
    resourceType: 'BUDGET',
    operation: 'CREATE',
    clientResourceId: 'budget-1',
    baseVersion: null,
    ...(stamp ? { baseCurrency: stamp } : {}),
    payload: { month, categoryId: 1, limitAmount: 100.55 },
    label: 'Alimentação',
  }).payload
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(['settings'], { baseCurrency: 'JPY' })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BudgetsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const row = async () =>
  (await screen.findByRole('heading', { name: 'Alimentação' })).closest('li')!

async function openEdit() {
  await userEvent.click(
    await screen.findByRole('button', { name: 'Editar orçamento de Alimentação' }),
  )
  return within(await screen.findByRole('dialog', { name: /Editar orçamento/ }))
}

describe('a budget queued without a stamped base, with the base now in yen', () => {
  it('is shown and edited in reais, with centavos', async () => {
    renderQueuedBudget()

    const shown = await row()
    expect(shown).toHaveTextContent(/Limite de R\$\s100,55/)
    expect(shown).not.toHaveTextContent(/JP¥/)

    const dialog = await openEdit()
    expect(dialog.getByLabelText('Limite mensal (BRL)')).toHaveValue('100,55')
  })

  it('keeps the limit as it was when the form is saved untouched', async () => {
    renderQueuedBudget()

    const dialog = await openEdit()
    const before = vaultPayload().outbox[0].clientMutationId
    await userEvent.click(dialog.getByRole('button', { name: 'Salvar' }))

    await waitFor(() => expect(vaultPayload().outbox[0].clientMutationId).not.toBe(before))
    expect(vaultPayload().outbox).toHaveLength(1)
    expect(vaultPayload().outbox[0].payload).toMatchObject({ limitAmount: 100.55 })
    expect(vaultPayload().outbox[0].baseCurrency).toBeUndefined()
  })
})

describe('a budget queued with a stamped base', () => {
  it('stays in the stamped dollars after the base moved to yen', async () => {
    renderQueuedBudget('USD')

    const shown = await row()
    expect(shown).toHaveTextContent(/Limite de US\$\s100,55/)

    const dialog = await openEdit()
    expect(dialog.getByLabelText('Limite mensal (USD)')).toHaveValue('100,55')
  })
})
