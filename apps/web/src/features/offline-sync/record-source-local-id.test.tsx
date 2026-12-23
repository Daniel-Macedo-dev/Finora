import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen } from '@testing-library/react'
import type { ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutboxEntry } from '../../offline/outbox/types'
import ConflictComparison from './ConflictComparison'
import EditAndRetryDialog from './EditAndRetryDialog'

/**
 * Where an edit finds the currency of its record when the record is not simply
 * in a list under the id the edit names.
 */

const vault = vi.hoisted(() => ({
  state: 'UNLOCKED_ONLINE' as string,
  entries: [] as unknown[],
  mappings: [] as unknown[],
  reviseAndRetry: vi.fn(),
}))

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => vault,
  useOptionalVault: () => vault,
}))

let requests: string[] = []
let goals: unknown[] = []
let settingsFail = false

beforeEach(() => {
  settingsFail = false
  vault.state = 'UNLOCKED_ONLINE'
  vault.entries = []
  vault.mappings = []
  requests = []
  goals = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input).replace(/^.*\/api/, '')
      requests.push(path)
      const body = path.startsWith('/settings')
        ? { baseCurrency: 'BRL' }
        : path === '/goals'
          ? goals
          : []
      return new Response(JSON.stringify(body), {
        status: settingsFail && path.startsWith('/settings') ? 500 : 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function entry(overrides: Partial<OutboxEntry>): OutboxEntry {
  return {
    clientMutationId: 'm-1',
    resourceType: 'GOAL',
    operation: 'UPDATE',
    target: { clientResourceId: 'goal-1' },
    clientResourceId: 'goal-1',
    baseVersion: null,
    baseCurrency: 'BRL',
    payload: { name: 'Viagem', targetAmount: 1500 },
    dependencies: [],
    status: 'FAILED_PERMANENT',
    createdAt: '2026-07-01T12:00:00Z',
    updatedAt: '2026-07-01T12:00:00Z',
    attemptCount: 1,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: 'Viagem',
    ...overrides,
  }
}

function show(ui: ReactElement, { cachedSettings = true } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  if (cachedSettings) client.setQueryData(['settings'], { baseCurrency: 'BRL' })
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

const save = () => screen.getByRole('button', { name: 'Salvar e tentar de novo' })

describe('the record an edit is about', () => {
  it('is followed to its server id once the creation was sent', async () => {
    vault.mappings = [{ resourceType: 'GOAL', clientResourceId: 'goal-1', serverId: 3 }]
    goals = [{ id: 3, currency: 'JPY' }]

    show(<EditAndRetryDialog entry={entry({})} onClose={vi.fn()} />)

    expect(await screen.findByLabelText('Valor alvo (JPY)')).toHaveValue('1500')
  })

  it('is read from its creation while that one is still queued', () => {
    vault.entries = [
      entry({
        clientMutationId: 'm-0',
        operation: 'CREATE',
        payload: { name: 'Viagem', targetAmount: 1000, currency: 'JPY' },
      }),
    ]

    show(<EditAndRetryDialog entry={entry({})} onClose={vi.fn()} />)

    expect(screen.getByLabelText('Valor alvo (JPY)')).toHaveValue('1500')
  })

  it('is not asked for offline, and nothing is saved while it is unknown', async () => {
    vault.state = 'UNLOCKED_OFFLINE'
    const target = entry({
      resourceType: 'TRANSACTION',
      target: { serverId: 12 },
      clientResourceId: '12',
      payload: { amount: 1500, description: 'Ramen', date: '2026-07-01' },
    })

    show(<EditAndRetryDialog entry={target} onClose={vi.fn()} />)
    await act(async () => {})

    expect(save()).toBeDisabled()
    expect(screen.getByLabelText('Valor')).toBeDisabled()
    expect(requests).not.toContain('/transactions/12')
  })

  it('is the base for a budget, and nothing is saved while the base is unknown', async () => {
    settingsFail = true
    const target = entry({
      resourceType: 'BUDGET',
      target: { serverId: 5 },
      clientResourceId: '5',
      payload: { month: '2026-07', limitAmount: 400 },
    })

    show(<EditAndRetryDialog entry={target} onClose={vi.fn()} />, { cachedSettings: false })

    expect(
      await screen.findByText('A moeda base ainda não é conhecida. Salve quando o Finora responder.'),
    ).toBeVisible()
    expect(save()).toBeDisabled()
    expect(screen.queryByLabelText('Limite (BRL)')).not.toBeInTheDocument()
  })

  it('leaves a comparison without a currency, and says why, while it is unknown', async () => {
    const conflict = {
      conflictType: 'VERSION_MISMATCH' as const,
      localBaseVersion: 1,
      serverVersion: 2,
      serverSnapshot: { name: 'Viagem', targetAmount: 1000 },
      resolutionOptions: [],
      detail: 'O servidor tem uma versão mais recente.',
    }
    const target = entry({ target: { serverId: 3 }, status: 'CONFLICT', conflict })

    show(<ConflictComparison entry={target} />)
    await act(async () => {})

    expect(screen.getByText('Valores sem moeda: aguardando a moeda do registro.')).toBeVisible()
    expect(screen.getByRole('table').textContent).not.toMatch(/R\$|BRL/)
  })
})
