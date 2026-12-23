import 'fake-indexeddb/auto'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState, type ReactElement } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { currentMonth } from '../../lib/month'
import { ConnectionProvider } from '../../offline/connection'
import { resetCoordination } from '../../offline/outbox/coordination'
import { localId } from '../../offline/outbox/projection'
import type { QueueRequest } from '../../offline/outbox/queue'
import type { WireEnvelope, WireResult } from '../../offline/outbox/replay'
import { deleteVault } from '../../offline/vaultStorage'
import { useVault, VaultProvider } from '../../offline/VaultProvider'
import BudgetsPage from '../budgets/BudgetsPage'
import { useContributeToGoal } from '../goals/api'
import GoalsPage from '../goals/GoalsPage'
import TransactionsPage from '../transactions/TransactionsPage'
import { currentMonth as month } from '../../lib/month'
import WishlistItemPage from '../wishlist/WishlistItemPage'
import { Navigate, Route, Routes } from 'react-router-dom'

/**
 * A form opened over a queued record stays, with what was typed, when the queue
 * is sent under it. Saving then changes the server record, and creates nothing a
 * second time.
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
            : path.startsWith('/transactions')
              ? { content: [], page: 0, size: 20, totalElements: 0, totalPages: 0 }
              : path === '/wishlist/7'
                ? {
                    id: 7, name: 'Câmera', notes: null, category: null, currency: 'BRL',
                    referencePrice: null, targetPrice: null, priority: 'HIGH', desiredDate: null,
                    status: 'PLANNING', options: [], version: 2,
                  }
                : path.includes('/price-snapshots')
                  ? { content: [], page: 0, size: 20, totalElements: 0, totalPages: 1 }
                  : path.includes('/price-history')
                    ? null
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
      url: '/goals/100',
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
      url: '/budgets/100',
    },
    {
      form: 'transaction',
      page: <TransactionsPage />,
      request: {
        ...creation,
        resourceType: 'TRANSACTION' as const,
        clientResourceId: 'transaction-1',
        payload: {
          type: 'EXPENSE', amount: 10, description: 'Mercado', date: `${month()}-01`, categoryId: 1,
        },
        label: 'Mercado',
      },
      menu: /Ações .*Mercado/,
      open: 'Editar',
      title: 'Editar transação',
      field: /Descrição/,
      typed: 'Feira',
      url: '/transactions/100',
    },
  ])('saves the typed $form under the server id once sent', async (scenario) => {
    const { api, person } = await pageWithQueued(scenario.page, scenario.request)
    if (scenario.menu) {
      await person.click((await screen.findAllByRole('button', { name: scenario.menu }))[0])
      await person.click(await screen.findByRole('menuitem', { name: scenario.open }))
    } else {
      await person.click(await screen.findByRole('button', { name: scenario.open }))
    }
    const dialog = within(await screen.findByRole('dialog', { name: scenario.title }))
    await person.clear(dialog.getByLabelText(scenario.field))
    await person.type(dialog.getByLabelText(scenario.field), scenario.typed)

    await act(async () => {
      await api.vault.replay()
    })

    expect(api.vault.entries).toHaveLength(0)
    expect(screen.getByDisplayValue(scenario.typed)).toBeInTheDocument()
    await person.click(dialog.getByRole('button', { name: /^Salvar/ }))
    await waitFor(() => expect(writes).toEqual([`PUT ${scenario.url}`]))
  })

  it('still refuses the save while the record is queued', async () => {
    const { person } = await pageWithQueued(<GoalsPage />, {
      ...creation,
      resourceType: 'GOAL',
      clientResourceId: 'goal-1',
      payload: { name: 'Carro', targetAmount: 100 },
      label: 'Carro',
    })
    await person.click(await screen.findByRole('button', { name: 'Editar Carro' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Editar meta' }))

    await person.click(dialog.getByRole('button', { name: /^Salvar/ }))

    expect(await dialog.findByRole('alert')).toHaveTextContent(WAITING)
    expect(writes).toEqual([])
  })

  const goal = {
    ...creation,
    resourceType: 'GOAL' as const,
    clientResourceId: 'goal-1',
    payload: { name: 'Carro', targetAmount: 100 },
    label: 'Carro',
  }

  const leftOpen = [
    {
      what: 'goal deletion',
      page: <GoalsPage />,
      request: goal,
      open: 'Excluir Carro',
      title: 'Excluir meta',
      confirm: 'Excluir',
      write: 'DELETE /goals/100',
    },
    {
      what: 'budget deletion',
      page: <BudgetsPage />,
      request: {
        ...creation,
        resourceType: 'BUDGET' as const,
        clientResourceId: 'budget-1',
        payload: { month: currentMonth(), categoryId: 1, limitAmount: 100 },
        label: 'Alimentação',
      },
      open: 'Excluir orçamento de Alimentação',
      title: 'Excluir orçamento',
      confirm: 'Excluir',
      write: 'DELETE /budgets/100',
    },
    {
      what: 'transaction deletion',
      page: <TransactionsPage />,
      request: {
        ...creation,
        resourceType: 'TRANSACTION' as const,
        clientResourceId: 'transaction-1',
        payload: {
          type: 'EXPENSE', amount: 10, description: 'Mercado', date: `${month()}-01`, categoryId: 1,
        },
        label: 'Mercado',
      },
      menu: /Ações .*Mercado/,
      open: 'Excluir',
      title: 'Excluir transação',
      confirm: 'Excluir',
      write: 'DELETE /transactions/100',
    },
  ]

  it.each(leftOpen)('sends the $what under the server id once sent', async (scenario) => {
    const { api, person } = await pageWithQueued(scenario.page, scenario.request)
    if (scenario.menu) {
      await person.click((await screen.findAllByRole('button', { name: scenario.menu }))[0])
      await person.click(await screen.findByRole('menuitem', { name: scenario.open }))
    } else {
      await person.click(await screen.findByRole('button', { name: scenario.open }))
    }
    const dialog = within(await screen.findByRole('dialog', { name: scenario.title }))

    await act(async () => {
      await api.vault.replay()
    })
    expect(api.vault.entries).toHaveLength(0)
    await person.click(dialog.getByRole('button', { name: scenario.confirm }))

    await waitFor(() => expect(writes).toEqual([scenario.write]))
  })

  it.each(leftOpen)('still refuses the $what while the record is queued', async (scenario) => {
    const { api, person } = await pageWithQueued(scenario.page, scenario.request)
    if (scenario.menu) {
      await person.click((await screen.findAllByRole('button', { name: scenario.menu }))[0])
      await person.click(await screen.findByRole('menuitem', { name: scenario.open }))
    } else {
      await person.click(await screen.findByRole('button', { name: scenario.open }))
    }
    const dialog = within(await screen.findByRole('dialog', { name: scenario.title }))

    await person.click(dialog.getByRole('button', { name: scenario.confirm }))

    expect(await dialog.findByRole('alert')).toHaveTextContent(WAITING)
    expect(writes).toEqual([])
    expect(api.vault.entries).toHaveLength(1)
  })

  // The page disables the contribution button on a queued row, so the hook is
  // driven with the local id a form would hold.
  function Contribution() {
    const contribute = useContributeToGoal()
    return (
      <>
        <button
          type="button"
          onClick={() => contribute.mutate({ id: localId('goal-1'), amount: 10 })}
        >
          Aportar
        </button>
        {contribute.error && <p role="alert">{contribute.error.message}</p>}
      </>
    )
  }

  it('contributes under the server id once sent', async () => {
    const { api, person } = await pageWithQueued(<Contribution />, goal)

    await act(async () => {
      await api.vault.replay()
    })
    await person.click(screen.getByRole('button', { name: 'Aportar' }))

    await waitFor(() => expect(writes).toEqual(['POST /goals/100/contributions']))
    expect(api.vault.entries).toHaveLength(0)
  })

  it('still refuses the contribution while the goal is queued', async () => {
    const { api, person } = await pageWithQueued(<Contribution />, goal)

    await person.click(screen.getByRole('button', { name: 'Aportar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(WAITING)
    expect(writes).toEqual([])
    expect(api.vault.entries).toHaveLength(1)
  })

  it('deletes a sent option under its server id from the confirmation left open', async () => {
    const { api, person } = await pageWithQueued(
      <Routes>
        <Route path="/" element={<WishlistRoute />} />
        <Route path="/wishlist/:id" element={<WishlistItemPage />} />
      </Routes>,
      {
        ...creation,
        resourceType: 'PURCHASE_OPTION',
        clientResourceId: 'option-1',
        payload: { item: { serverId: 7 }, merchant: 'Loja A', kind: 'CASH', basePrice: 100 },
        label: 'Loja A',
      },
    )
    await person.click(await screen.findByRole('button', { name: 'Excluir opção de Loja A' }))
    const dialog = within(await screen.findByRole('dialog', { name: 'Excluir opção' }))

    await act(async () => {
      await api.vault.replay()
    })
    await person.click(dialog.getByRole('button', { name: 'Excluir' }))

    await waitFor(() => expect(writes).toEqual(['DELETE /wishlist/7/options/100']))
  })
})

function WishlistRoute() {
  return <Navigate to="/wishlist/7" replace />
}
