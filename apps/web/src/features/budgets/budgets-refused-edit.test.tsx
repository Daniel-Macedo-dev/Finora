import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentMonth } from '../../lib/month'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { replayOnce, type SendBatch } from '../../offline/outbox/replay'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import BudgetsPage from './BudgetsPage'

/** A limit refused offline, then changed again and accepted. Real queue and replay. */

const store = vi.hoisted(() => ({ payload: null as unknown }))

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => {
    const payload = store.payload as VaultPayload
    return {
      state: 'UNLOCKED_ONLINE',
      entries: payload.outbox,
      mappings: payload.resourceMappings,
      counts: { total: payload.outbox.length },
    }
  },
}))

afterEach(() => {
  vi.unstubAllGlobals()
})

const month = currentMonth()

function limit(limitAmount: number): QueueRequest {
  return {
    resourceType: 'BUDGET',
    operation: 'UPDATE',
    clientResourceId: '5',
    serverId: 5,
    baseVersion: 1,
    payload: { month, categoryId: 1, limitAmount },
    label: 'Alimentação',
  }
}

function answer(status: 'APPLIED' | 'REJECTED'): SendBatch {
  return async (envelopes) =>
    envelopes.map((envelope) => ({
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status,
      clientResourceId: null,
      resourceId: status === 'APPLIED' ? 5 : null,
      version: status === 'APPLIED' ? 1 : null,
      result: null,
      conflict: null,
      error: null,
    }))
}

async function send(payload: VaultPayload, status: 'APPLIED' | 'REJECTED', at: string) {
  return (await replayOnce(payload, answer(status), () => at)).payload
}

const empty = () =>
  emptyPayload(
    { id: 1, displayName: 'Dona', email: 'owner@example.test' },
    '2026-07-01T00:00:00.000Z',
    [],
  )

function renderPage(payload: VaultPayload) {
  store.payload = payload
  const budget = {
    id: 5,
    month,
    category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
    limitAmount: 100,
    currency: 'BRL',
    consumedAmount: 0,
    consumedTotals: { byCurrency: [], unconvertedCurrencies: [] },
    remainingAmount: 100,
    percentUsed: 0,
    status: 'HEALTHY',
    version: 1,
  }
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      new Response(
        JSON.stringify(
          String(input).includes('/budgets')
            ? {
                month,
                baseCurrency: 'BRL',
                totalLimit: 100,
                totalConsumed: 0,
                totalRemaining: 100,
                percentUsed: 0,
                exceededCount: 0,
                warningCount: 0,
                incompleteCount: 0,
                staleCount: 0,
                budgets: [budget],
              }
            : [],
        ),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    ),
  )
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

describe('a budget limit the server refused', () => {
  const refused = () =>
    send(queueMutation(empty(), limit(900)).payload, 'REJECTED', '2026-07-01T00:00:00.000Z')

  it('still shows on the row while nothing later was accepted', async () => {
    renderPage(await refused())

    expect(await row()).toHaveTextContent(/Limite de R\$\s900,00/)
  })

  it('gives way to the server limit once a later one is accepted', async () => {
    const changed = queueMutation(await refused(), limit(100)).payload
    const accepted = await send(changed, 'APPLIED', '2026-07-02T00:00:00.000Z')
    // The refusal is still there for the sync page.
    expect(accepted.outbox).toMatchObject([{ status: 'FAILED_PERMANENT' }])

    renderPage(accepted)

    const shown = await row()
    expect(shown).toHaveTextContent(/de R\$\s100,00/)
    expect(shown).not.toHaveTextContent(/900,00/)
  })
})
