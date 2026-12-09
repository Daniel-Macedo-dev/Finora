import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import GoalsPage from './GoalsPage'
import type { Goal } from './types'

/**
 * A refused goal delete is explained inside the confirmation, the dialog stays
 * open and the goal stays on screen.
 */

const DETAIL = 'Esta meta tem aportes vinculados e não pode ser excluída. Arquive-a.'

const GOAL: Goal = {
  id: 1,
  name: 'Viagem sintética',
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

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

function mockApi(refusalStatus: number) {
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      return json(
        { type: 'about:blank', title: 'Conflito', status: refusalStatus, detail: DETAIL },
        refusalStatus,
      )
    }
    return json([GOAL])
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function renderPage() {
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
})

describe.each([409, 422])('excluir meta recusada pela API (%i)', (status) => {
  it('mostra o motivo no diálogo, mantém o diálogo aberto e a meta na tela', async () => {
    const fetchMock = mockApi(status)
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Excluir Viagem sintética' }))
    const dialog = await screen.findByRole('dialog', { name: 'Excluir meta' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(DETAIL)
    expect(
      fetchMock.mock.calls.filter(([, init]) => init?.method === 'DELETE'),
    ).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Excluir meta' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Viagem sintética' })).toBeInTheDocument()
  })
})
