import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { WireEnvelope, WireResult } from '../../offline/outbox/replay'
import type { OutboxEntry } from '../../offline/outbox/types'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import OfflineSyncPage from './OfflineSyncPage'
import SyncEntryRow from './SyncEntryRow'

/**
 * A creation the server refuses has no server record and no conflict to
 * resolve. Fixing it and sending again must still be possible: discarding it
 * would be the only other way out.
 */

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return new Response(JSON.stringify(user))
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

/** The sync page over a queue whose first send the server refuses. */
async function refusedExpense() {
  const sent: WireEnvelope[] = []
  const send = async (envelopes: WireEnvelope[]): Promise<WireResult[]> => {
    const first = sent.length === 0
    sent.push(...envelopes)
    return envelopes.map((envelope) => ({
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: first ? 'REJECTED' : 'APPLIED',
      clientResourceId: envelope.target.clientResourceId ?? null,
      resourceId: first ? null : 100,
      version: first ? null : 0,
      result: null,
      conflict: null,
      error: first ? { code: 'VALIDATION', detail: 'O servidor recusou o valor.' } : null,
    }))
  }
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  let showPage = () => {}
  function Gate() {
    api.vault = useVault()
    const [visible, setVisible] = useState(false)
    showPage = () => setVisible(true)
    return visible ? <OfflineSyncPage /> : null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  client.setQueryData(['settings'], { baseCurrency: 'BRL' })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <VaultProvider send={send}>
          <MemoryRouter>
            <Gate />
          </MemoryRouter>
        </VaultProvider>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  await waitFor(() => expect(api.vault.state).toBe('ABSENT'))
  await act(async () => {
    await api.vault.enable(user, password)
  })
  await act(async () => {
    await api.vault.queue({
      resourceType: 'TRANSACTION',
      operation: 'CREATE',
      clientResourceId: 'resource-ramen',
      baseVersion: null,
      baseCurrency: 'BRL',
      payload: {
        type: 'EXPENSE',
        amount: 1500,
        description: 'Ramen',
        date: '2026-07-01',
        categoryId: 1,
        accountId: 9,
      },
      label: 'Ramen',
    })
  })
  await act(async () => {
    await api.vault.replay()
  })
  expect(api.vault.entries[0]?.status).toBe('FAILED_PERMANENT')
  act(() => showPage())
  return { api, sent, person: userEvent.setup() }
}

describe('a creation the server refused', () => {
  it('is opened in its account currency and sent again with the same account', async () => {
    const { api, sent, person } = await refusedExpense()

    await person.click(screen.getByRole('button', { name: 'Editar e tentar de novo: Ramen' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Editar e tentar de novo' }))
    expect(await dialog.findByLabelText('Valor (JPY)')).toHaveValue('1500')
    await person.click(dialog.getByRole('button', { name: 'Salvar e tentar de novo' }))

    await waitFor(() => expect(api.vault.entries[0]?.status).toBe('PENDING'))
    expect(api.vault.entries[0].payload).toMatchObject({ amount: 1500, accountId: 9 })
    await act(async () => {
      await api.vault.replay()
    })
    expect(sent).toHaveLength(2)
    expect(sent[1]).toMatchObject({
      operation: 'CREATE',
      baseCurrency: 'JPY',
      payload: { amount: 1500, accountId: 9 },
    })
    expect(api.vault.entries).toHaveLength(0)
  })
})

describe('which refused rows offer the edit', () => {
  /** Returns once the provider has its answer, so no test ends ahead of it. */
  async function row(overrides: Partial<OutboxEntry>) {
    const entry: OutboxEntry = {
      clientMutationId: 'm-1',
      resourceType: 'GOAL',
      operation: 'CREATE',
      target: { clientResourceId: 'c-1' },
      clientResourceId: 'c-1',
      baseVersion: null,
      payload: { name: 'Viagem', targetAmount: 100 },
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
    const onEditAndRetry = vi.fn()
    const nothing = () => {}
    let state = ''
    function Probe() {
      state = useVault().state
      return null
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <VaultProvider>
          <Probe />
          <SyncEntryRow
            entry={entry}
            expanded={false}
            onToggle={nothing}
            onConfirmDiscard={nothing}
            onConfirmApplyLocal={nothing}
            onEditAndRetry={onEditAndRetry}
            onAttempt={nothing}
          />
        </VaultProvider>
      </QueryClientProvider>,
    )
    await waitFor(() => expect(state).toBe('ABSENT'))
    return { entry, onEditAndRetry }
  }

  const edit = () => screen.queryByRole('button', { name: /Editar e tentar de novo/ })

  it.each([
    ['refused edit', { operation: 'UPDATE', target: { serverId: 3 } }],
    ['refused price record', { resourceType: 'PRICE_SNAPSHOT', payload: { merchant: 'Loja' } }],
  ] as [string, Partial<OutboxEntry>][])('offers it for a %s', async (_, overrides) => {
    const { entry, onEditAndRetry } = await row(overrides)

    await userEvent.setup().click(edit()!)

    expect(onEditAndRetry).toHaveBeenCalledWith(entry)
  })

  it.each([
    ['refused deletion', { operation: 'DELETE', payload: {} }],
    ['refused change with nothing to type', { resourceType: 'BUDGET', payload: { categoryId: 1 } }],
    ['pending change', { status: 'PENDING' }],
    ['change waiting on another', { status: 'BLOCKED' }],
    ['temporary failure', { status: 'FAILED_RETRYABLE' }],
  ] as [string, Partial<OutboxEntry>][])('does not offer it for a %s', async (_, overrides) => {
    await row(overrides)

    expect(edit()).not.toBeInTheDocument()
  })
})
