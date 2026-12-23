import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import type { OutboxEntry } from '../../offline/outbox/types'
import type { Goal } from './types'

/**
 * A goal waiting in the offline queue. The percentage belongs to the server: the
 * target may itself be queued, so the page draws no figure of its own. It shows
 * the dashed "unknown" track and says the percentage comes after syncing.
 */

let queued: OutboxEntry[] = []

vi.mock('../../offline/VaultProvider', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../offline/VaultProvider')>()
  return {
    ...actual,
    useOptionalVault: () => ({ entries: queued, counts: { total: queued.length } }),
  }
})

const { default: GoalsPage } = await import('./GoalsPage')

function entry(overrides: Partial<OutboxEntry>): OutboxEntry {
  return {
    clientMutationId: 'm-1',
    resourceType: 'GOAL',
    operation: 'CREATE',
    target: { clientResourceId: 'c-1' },
    clientResourceId: 'c-1',
    baseVersion: null,
    baseCurrency: 'BRL',
    payload: { name: 'Carro', currency: 'BRL', targetAmount: 10000, currentAmount: 2500 },
    dependencies: [],
    status: 'PENDING',
    createdAt: '2026-12-18T10:00:00Z',
    updatedAt: '2026-12-18T10:00:00Z',
    attemptCount: 0,
    nextAttemptAt: null,
    lastError: null,
    conflict: null,
    label: 'Carro',
    ...overrides,
  } as OutboxEntry
}

const serverGoal: Goal = {
  id: 1,
  name: 'Viagem',
  currency: 'BRL',
  targetAmount: 5000,
  currentAmount: 1250,
  remainingAmount: 3750,
  percentAchieved: 25,
  targetDate: null,
  status: 'IN_PROGRESS',
  suggestedMonthlyContribution: null,
  version: 0,
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderPage() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes('/settings') ? json({ baseCurrency: 'BRL' }) : json([serverGoal]),
    ),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
  queued = []
})

describe('meta criada offline', () => {
  it('não inventa percentual: trilha tracejada e aviso de que vem depois de sincronizar', async () => {
    queued = [entry({})]
    const { container } = renderPage()

    const row = (await screen.findByRole('heading', { name: 'Carro' })).closest('li')!
    expect(within(row).getByRole('img', { name: 'Carro: percentual indisponível' })).toBeInTheDocument()
    expect(row.querySelector('.goal-track-unknown')).not.toBeNull()
    expect(row.querySelector('.goal-fill')).toBeNull()
    expect(within(row).queryByText(/\d+(,\d+)?%/)).not.toBeInTheDocument()
    expect(within(row).getByText('Percentual depois de sincronizar')).toBeInTheDocument()
    // The goal the server priced keeps the server's own figure.
    const server = screen.getByRole('heading', { name: 'Viagem' }).closest('li')!
    expect(within(server).getByRole('img', { name: 'Viagem: 25% da meta' })).toBeInTheDocument()
    expect(container.querySelectorAll('.goal-track-unknown')).toHaveLength(1)
  })

  it('o botão desligado de uma meta na fila diz que ela espera envio na central', async () => {
    queued = [entry({})]
    renderPage()

    const contribute = await screen.findByRole('button', { name: 'Registrar aporte em Carro' })
    expect(contribute).toBeDisabled()
    expect(contribute).toHaveAttribute(
      'title',
      'Este registro está esperando envio na central de sincronização.',
    )
    expect(screen.getByRole('button', { name: 'Registrar aporte em Viagem' })).not.toHaveAttribute('title')
  })

  it('a edição pendente de uma meta do servidor também suspende o percentual', async () => {
    queued = [
      entry({
        operation: 'UPDATE',
        target: { serverId: 1 },
        baseVersion: 0,
        payload: { name: 'Viagem', targetAmount: 2000, currentAmount: 1250 },
        label: 'Viagem',
      }),
    ]
    renderPage()

    const row = (await screen.findByRole('heading', { name: 'Viagem' })).closest('li')!
    expect(within(row).getByRole('img', { name: 'Viagem: percentual indisponível' })).toBeInTheDocument()
    expect(within(row).queryByText('25%')).not.toBeInTheDocument()
  })

  it('mostra a edição que espera atrás de uma criação sem resposta, na moeda da meta', async () => {
    queued = [
      entry({ payload: { name: 'Carro', currency: 'EUR', targetAmount: 10000 } }),
      entry({
        clientMutationId: 'm-2',
        operation: 'UPDATE',
        payload: { name: 'Moto', targetAmount: 8000, currentAmount: 500 },
        label: 'Moto',
      }),
    ]
    renderPage()

    const row = (await screen.findByRole('heading', { name: 'Moto' })).closest('li')!
    expect(row).toHaveTextContent('€')
    expect(row).toHaveTextContent('8.000,00')
    expect(screen.queryByRole('heading', { name: 'Carro' })).not.toBeInTheDocument()
  })

  it('o resumo não aponta "mais perto de concluir" a partir de um percentual local', async () => {
    queued = [entry({})]
    renderPage()

    await screen.findByRole('heading', { name: 'Carro' })
    const summary = screen.getByRole('region', { name: 'Resumo das metas' })
    expect(summary).toHaveTextContent('Viagem')
    expect(summary).not.toHaveTextContent('Carro')
  })
})
