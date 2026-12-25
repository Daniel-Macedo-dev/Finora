import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { currentMonth } from '../../lib/month'
import { queueMutation, type QueueRequest } from '../../offline/outbox/queue'
import { emptyPayload, type VaultPayload } from '../../offline/vaultCrypto'
import BudgetsPage from './BudgetsPage'
import type { Budget, BudgetStatus } from './types'

/**
 * What moves on the board: a tile changes lane when the server or the queue
 * gives it another state, and keyboard focus follows it.
 */

const store = vi.hoisted(() => ({ payload: null as unknown }))

vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => {
    const payload = store.payload as VaultPayload | null
    if (!payload) return null
    return {
      state: 'UNLOCKED_OFFLINE',
      entries: payload.outbox,
      mappings: payload.resourceMappings,
      counts: { total: payload.outbox.length },
      queue: async (request: QueueRequest) => {
        const result = queueMutation(store.payload as VaultPayload, request)
        store.payload = result.payload
        return result.entry
      },
    }
  },
}))

const month = currentMonth()
const REFUSAL = 'Recusa sintética do servidor.'

function budget(id: number, name: string, status: BudgetStatus, month_ = month): Budget {
  const over = status === 'EXCEEDED'
  return {
    id,
    month: month_,
    category: { id, name, type: 'EXPENSE' },
    limitAmount: over ? 100 : 1000,
    currency: 'BRL',
    consumedAmount: 500,
    consumedTotals: { byCurrency: [], unconvertedCurrencies: [] } as unknown as Budget['consumedTotals'],
    remainingAmount: over ? -400 : 500,
    percentUsed: over ? 500 : 50,
    status,
    version: 1,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

/** A server whose statuses follow the writes, so a tile can change lane. */
function installApi(initial: Budget[], { refuseSave = false } = {}) {
  let rows = initial
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const path = url.split('?')[0].replace(/^.*\/api/, '')
      if (path === '/auth/csrf') return json({})
      if (init?.method === 'PUT') {
        if (refuseSave) return json({ title: 'Conflito', status: 409, detail: REFUSAL }, 409)
        rows = rows.map((row) =>
          path === `/budgets/${row.id}`
            ? { ...budget(row.id, row.category.name, 'HEALTHY'), version: 2 }
            : row,
        )
        return json(rows[0])
      }
      if (init?.method === 'DELETE') {
        rows = rows.filter((row) => path !== `/budgets/${row.id}`)
        return new Response(null, { status: 204 })
      }
      if (path === '/budgets') {
        const asked = new URLSearchParams(url.split('?')[1]).get('month')
        // Past months answer with the same categories, all of them healthy.
        const shown =
          asked === month
            ? rows
            : initial.map((row) => budget(row.id, row.category.name, 'HEALTHY', asked ?? month))
        return json({
          month: asked,
          baseCurrency: 'BRL',
          totalLimit: 1000,
          totalConsumed: 500,
          totalRemaining: 500,
          percentUsed: 50,
          exceededCount: 0,
          warningCount: 0,
          incompleteCount: 0,
          staleCount: 0,
          budgets: shown,
        })
      }
      return json([])
    }),
  )
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <BudgetsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const lane = (name: string) => screen.queryByRole('region', { name })
const editButton = (name: string) =>
  screen.getByRole('button', { name: `Editar orçamento de ${name}` })

async function saveLimit(name: string, value: string) {
  await userEvent.click(
    await screen.findByRole('button', { name: `Editar orçamento de ${name}` }),
  )
  const dialog = within(await screen.findByRole('dialog', { name: /Editar orçamento/ }))
  const input = dialog.getByLabelText('Limite mensal (BRL)')
  await userEvent.clear(input)
  await userEvent.type(input, value)
  await userEvent.click(dialog.getByRole('button', { name: 'Salvar' }))
}

afterEach(() => {
  store.payload = null
  vi.unstubAllGlobals()
})

describe('o quadro quando um orçamento muda', () => {
  it('um limite salvo leva o bloco à outra raia, com o foco no seu botão de editar', async () => {
    installApi([budget(1, 'Lazer', 'EXCEEDED'), budget(2, 'Mercado', 'HEALTHY')])
    renderPage()

    await saveLimit('Lazer', '1000,00')

    await waitFor(() => expect(lane('Estourado')).not.toBeInTheDocument())
    expect(lane('Saudável')).toContainElement(editButton('Lazer'))
    await waitFor(() => expect(editButton('Lazer')).toHaveFocus())
  })

  it('excluir o último bloco de uma raia tira a raia', async () => {
    installApi([budget(1, 'Lazer', 'WARNING'), budget(2, 'Mercado', 'HEALTHY')])
    renderPage()

    await userEvent.click(
      await screen.findByRole('button', { name: 'Excluir orçamento de Lazer' }),
    )
    const dialog = await screen.findByRole('dialog', { name: 'Excluir orçamento' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    await waitFor(() => expect(lane('Perto do limite')).not.toBeInTheDocument())
    expect(lane('Saudável')).toBeInTheDocument()
  })

  it('um salvamento recusado mantém o motivo no diálogo e o bloco onde estava', async () => {
    installApi([budget(1, 'Lazer', 'EXCEEDED')], { refuseSave: true })
    renderPage()

    await saveLimit('Lazer', '1000,00')

    const dialog = screen.getByRole('dialog', { name: /Editar orçamento/ })
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(REFUSAL)
    expect(lane('Estourado')).toContainElement(editButton('Lazer'))
  })

  it('outro mês refaz as raias com os status daquele mês', async () => {
    installApi([budget(1, 'Lazer', 'EXCEEDED'), budget(2, 'Mercado', 'WARNING')])
    renderPage()
    await screen.findByRole('heading', { name: 'Lazer' })

    await userEvent.click(screen.getByRole('button', { name: 'Mês anterior' }))

    await waitFor(() => expect(lane('Estourado')).not.toBeInTheDocument())
    await screen.findByRole('heading', { name: 'Lazer' })
    expect(lane('Perto do limite')).not.toBeInTheDocument()
    expect(lane('Saudável')).toContainElement(editButton('Lazer'))
    expect(lane('Saudável')).toContainElement(editButton('Mercado'))
  })

  it('uma mudança na fila offline leva o bloco a "Sem status", com o selo e o foco', async () => {
    store.payload = emptyPayload(
      { id: 1, displayName: 'Dona', email: 'owner@example.test' },
      '2026-07-01T00:00:00.000Z',
      [],
    )
    installApi([budget(1, 'Lazer', 'EXCEEDED')])
    renderPage()

    await saveLimit('Lazer', '900,00')

    const waiting = await screen.findByRole('region', { name: 'Sem status' })
    expect(lane('Estourado')).not.toBeInTheDocument()
    const tile = within(waiting).getByRole('listitem')
    expect(tile).toHaveTextContent(/Limite de R\$\s900,00/)
    expect(tile.querySelector('.badge')).not.toBeNull()
    expect(within(tile).queryByRole('img')).not.toBeInTheDocument()
    await waitFor(() => expect(editButton('Lazer')).toHaveFocus())
  })
})
