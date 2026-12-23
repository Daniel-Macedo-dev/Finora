import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import CommitmentsPage from './CommitmentsPage'
import type { Commitment } from './types'
import { ConnectionProvider, createQueryClient } from '../../offline/connection'

/**
 * The list is known from before, the dates and the projection are not, and the
 * API does not answer: the page says so instead of loading on and on.
 */

const RENT: Commitment = {
  id: 1,
  description: 'Aluguel',
  amount: 100,
  currency: 'BRL',
  category: { id: 1, name: 'Moradia', type: 'EXPENSE' },
  cadence: 'MONTHLY',
  dueDay: 5,
  startDate: '2026-01-05',
  endDate: null,
  active: true,
  paymentMethod: null,
  nextDueDate: null,
  executionMode: 'MANUAL',
  targetKind: 'ACCOUNT_TRANSACTION',
  accountId: 10,
  accountName: 'Conta',
  creditCardId: null,
  creditCardName: null,
  installmentCount: 1,
  legacyProjectionOnly: false,
  failedOccurrences: 0,
}

const DATES_UNAVAILABLE =
  'As datas deste recorrente não estão disponíveis: o Finora não está respondendo.'
const PROJECTION_UNAVAILABLE =
  'Os próximos vencimentos não estão disponíveis: o Finora não está respondendo.'

const server = { up: false }

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderPage() {
  // Retries as the app has them: the first failure is not yet the query's error.
  const client = createQueryClient({ queries: { retry: 2 } })
  client.setQueryData(['commitments'], [RENT])
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter>
          <CommitmentsPage />
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
}

async function chooseRent() {
  await userEvent.click(await screen.findByRole('button', { name: 'Ocorrências de Aluguel' }))
  return screen.getByRole('region', { name: 'Ocorrências de Aluguel' })
}

beforeEach(() => {
  server.up = false
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      if (!server.up) throw new TypeError('Failed to fetch')
      const url = String(input)
      if (url.includes('/occurrences')) return json({ from: '', to: '', occurrences: [] })
      if (url.includes('/forecast')) return json({ events: [] })
      if (url.includes('/commitments/upcoming')) return json({ from: '', to: '', items: [] })
      if (url.includes('/commitments')) return json([RENT])
      return json({})
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

describe('recorrentes sem resposta do Finora', () => {
  it('diz que as datas do escolhido não estão disponíveis, sem ficar carregando', async () => {
    renderPage()
    const panel = await chooseRent()

    expect(await within(panel).findByText(DATES_UNAVAILABLE)).toBeInTheDocument()
    expect(within(panel).queryByText('Carregando ocorrências…')).not.toBeInTheDocument()
    // It only reads, so the offline shell leaves it enabled.
    expect(within(panel).getByRole('button', { name: 'Tentar novamente' })).toHaveAttribute(
      'data-offline-allowed',
      'true',
    )
  })

  it('diz o mesmo dos próximos vencimentos quando nada está escolhido', async () => {
    renderPage()

    expect(await screen.findByText(PROJECTION_UNAVAILABLE)).toBeInTheDocument()
    expect(screen.queryByText('Calculando…')).not.toBeInTheDocument()
  })

  it('tentar novamente traz as datas quando o Finora volta a responder', async () => {
    renderPage()
    const panel = await chooseRent()
    const retry = await within(panel).findByRole('button', { name: 'Tentar novamente' })

    server.up = true
    await userEvent.click(retry)

    // The first request may still be waiting out its pause between attempts.
    expect(
      await within(panel).findByText(
        'Nenhuma ocorrência nesta janela de seis meses.',
        undefined,
        { timeout: 4_000 },
      ),
    ).toBeInTheDocument()
    expect(within(panel).queryByText(DATES_UNAVAILABLE)).not.toBeInTheDocument()
  })
})
