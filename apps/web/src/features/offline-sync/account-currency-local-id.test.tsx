import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OutboxEntry } from '../../offline/outbox/types'
import ConflictComparison from './ConflictComparison'
import EditAndRetryDialog from './EditAndRetryDialog'

/**
 * A transaction on an account names no currency: the account's is the one its
 * amount was typed in, and until the accounts are known no other one stands in.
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

let releaseAccounts = () => {}

beforeEach(() => {
  vault.reviseAndRetry.mockReset()
  vault.reviseAndRetry.mockResolvedValue(undefined)
  const accounts = new Promise<void>((resolve) => {
    releaseAccounts = resolve
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/accounts')) await accounts
      const body = url.includes('/settings')
        ? { baseCurrency: 'BRL' }
        : url.includes('/accounts')
          ? [{ id: 9, name: 'Conta iene', type: 'CHECKING', currency: 'JPY' }]
          : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function entry(overrides: Partial<OutboxEntry> = {}): OutboxEntry {
  return {
    clientMutationId: 'm-1',
    resourceType: 'TRANSACTION',
    operation: 'CREATE',
    target: { clientResourceId: 'c-1' },
    clientResourceId: 'c-1',
    baseVersion: null,
    payload: {
      type: 'EXPENSE',
      amount: 1500,
      description: 'Ramen',
      date: '2026-07-01',
      categoryId: 1,
      accountId: 9,
    },
    dependencies: [],
    status: 'FAILED_PERMANENT',
    createdAt: '2026-07-01T12:00:00Z',
    updatedAt: '2026-07-01T12:00:00Z',
    attemptCount: 1,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: 'Ramen',
    ...overrides,
  }
}

function show(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(['settings'], { baseCurrency: 'BRL' })
  render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

describe('a queued transaction on a foreign-currency account', () => {
  it.each(['CREATE', 'UPDATE'] as const)(
    'names no currency for its %s while the accounts are loading',
    async (operation) => {
      show(<EditAndRetryDialog entry={entry({ operation })} onClose={vi.fn()} />)

      expect(screen.queryByLabelText(/BRL/)).not.toBeInTheDocument()
      expect(screen.getByLabelText('Valor')).toBeDisabled()
      expect(screen.getByRole('button', { name: 'Salvar e tentar de novo' })).toBeDisabled()
      expect(
        screen.getByText('A moeda da conta ainda não é conhecida. Salve quando o Finora responder.'),
      ).toBeInTheDocument()
      await act(async () => releaseAccounts())
      expect(await screen.findByLabelText('Valor (JPY)')).toHaveValue('1500')
    },
  )

  it('is shown, typed and saved in the account currency, not the base', async () => {
    const person = userEvent.setup()
    show(<EditAndRetryDialog entry={entry()} onClose={vi.fn()} />)
    releaseAccounts()

    expect(await screen.findByLabelText('Valor (JPY)')).toHaveValue('1500')
    await person.click(screen.getByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(vault.reviseAndRetry).toHaveBeenCalled())
    expect(vault.reviseAndRetry).toHaveBeenCalledWith(
      'm-1',
      expect.objectContaining({ amount: 1500, accountId: 9 }),
      { expectedCurrency: 'JPY' },
    )
  })

  it('says it is waiting for the account beside a comparison without a currency', async () => {
    const conflict = {
      conflictType: 'VERSION_MISMATCH' as const,
      localBaseVersion: 1,
      serverVersion: 2,
      serverSnapshot: { amount: 1000, description: 'Ramen' },
      resolutionOptions: [],
      detail: 'O servidor tem uma versão mais recente.',
    }
    show(<ConflictComparison entry={entry({ operation: 'UPDATE', conflict })} />)

    expect(
      screen.getByText('Valores sem moeda: aguardando a moeda da conta.'),
    ).toBeInTheDocument()
    releaseAccounts()
    expect((await screen.findAllByText(/JP¥\s1\.500/)).length).toBeGreaterThan(0)
  })
})
