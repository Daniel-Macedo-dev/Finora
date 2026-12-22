import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentMonth } from '../../lib/month'
import { resetCoordination } from '../../offline/outbox/coordination'
import type { QueueRequest } from '../../offline/outbox/queue'
import type { WireEnvelope, WireResult } from '../../offline/outbox/replay'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import BudgetsPage from '../budgets/BudgetsPage'
import GoalsPage from '../goals/GoalsPage'

/**
 * A form opened over a queued goal or budget stays, with what was typed, when
 * the queue is sent under it. Saving then creates nothing a second time.
 */

const WAITING =
  'Este registro ainda está aguardando envio. Envie-o pela central de sincronização e tente de novo.'

const password = 'senha-local-segura'
const user = {
  id: 7,
  displayName: 'Dona',
  username: 'dona.sintetica',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00.000Z',
}

let writes: string[] = []

beforeEach(async () => {
  await deleteVault()
  resetCoordination()
  writes = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^.*\/api/, '')
      const method = init?.method ?? 'GET'
      if (method !== 'GET') writes.push(`${method} ${path}`)
      if (path === '/auth/me') return new Response(JSON.stringify(user))
      const body = path.startsWith('/settings')
        ? { baseCurrency: 'BRL' }
        : path.startsWith('/categories')
          ? [{ id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }]
          : path.startsWith('/budgets')
            ? { month: currentMonth(), baseCurrency: 'BRL', totalLimit: 0, totalSpent: 0, budgets: [] }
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

/** A page over one queued creation, back online with nothing sent yet. */
async function pageWithQueued(page: ReactElement, request: QueueRequest) {
  const send = async (envelopes: WireEnvelope[]): Promise<WireResult[]> =>
    envelopes.map((envelope) => ({
      clientMutationId: envelope.clientMutationId,
      resourceType: envelope.resourceType,
      operation: envelope.operation,
      status: 'APPLIED',
      clientResourceId: envelope.target.clientResourceId ?? null,
      resourceId: 100,
      version: 0,
      result: null,
      conflict: null,
      error: null,
    }))
  const api = { vault: null as unknown as ReturnType<typeof useVault> }
  let showPage = () => {}
  function Gate() {
    api.vault = useVault()
    const [visible, setVisible] = useState(false)
    showPage = () => setVisible(true)
    return visible && api.vault.state.startsWith('UNLOCKED') ? page : null
  }
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <VaultProvider send={send}>
        <MemoryRouter>
          <Gate />
        </MemoryRouter>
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
  await act(async () => {
    await api.vault.queue(request)
  })
  act(() => showPage())
  act(() => api.vault.reconcileOnline(user))
  return { api, person: userEvent.setup() }
}

const creation = { operation: 'CREATE' as const, baseVersion: null, baseCurrency: 'BRL' as const }

describe('a form open when the queue is sent', () => {
  it.each([
    {
      form: 'goal',
      page: <GoalsPage />,
      request: {
        ...creation,
        resourceType: 'GOAL' as const,
        clientResourceId: 'goal-1',
        payload: { name: 'Carro', targetAmount: 100 },
        label: 'Carro',
      },
      open: 'Editar Carro',
      title: 'Editar meta',
      field: /Nome da meta/,
      typed: 'Carro novo',
    },
    {
      form: 'budget',
      page: <BudgetsPage />,
      request: {
        ...creation,
        resourceType: 'BUDGET' as const,
        clientResourceId: 'budget-1',
        payload: { month: currentMonth(), categoryId: 1, limitAmount: 100 },
        label: 'Alimentação',
      },
      open: 'Editar orçamento de Alimentação',
      title: /Editar orçamento/,
      field: /Limite/,
      typed: '250',
    },
  ])('keeps the typed $form and refuses the save', async (scenario) => {
    const { api, person } = await pageWithQueued(scenario.page, scenario.request)
    await person.click(await screen.findByRole('button', { name: scenario.open }))
    const dialog = within(await screen.findByRole('dialog', { name: scenario.title }))
    await person.clear(dialog.getByLabelText(scenario.field))
    await person.type(dialog.getByLabelText(scenario.field), scenario.typed)

    await act(async () => {
      await api.vault.replay()
    })

    expect(api.vault.entries).toHaveLength(0)
    expect(screen.getByDisplayValue(scenario.typed)).toBeInTheDocument()
    await person.click(dialog.getByRole('button', { name: 'Salvar' }))
    expect(await dialog.findByRole('alert')).toHaveTextContent(WAITING)
    expect(writes).toEqual([])
  })
})
