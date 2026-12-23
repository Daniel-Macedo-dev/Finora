import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import CommitmentForm from './CommitmentForm'
import CommitmentsPage from './CommitmentsPage'
import OccurrencesDialog from './OccurrencesDialog'
import { OCCURRENCE_STATUS_LABELS, type Commitment } from './types'
import { ConnectionProvider } from '../../offline/connection'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

const CATEGORIES = [
  { id: 1, name: 'Assinaturas', type: 'EXPENSE', active: true, isDefault: true },
  { id: 2, name: 'Salário', type: 'INCOME', active: true, isDefault: true },
]
const ACCOUNTS = [
  { id: 10, name: 'Conta Principal', type: 'CHECKING', currency: 'BRL', openingBalance: 0, currentBalance: 100, archived: false, displayOrder: 0 },
]
const CARDS = [
  { id: 20, name: 'Cartão Roxo', currency: 'BRL', archived: false },
]

function mockApi() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/categories')) {
        return jsonResponse(CATEGORIES)
      }
      if (url.includes('/accounts')) {
        return jsonResponse(ACCOUNTS)
      }
      if (url.includes('/credit-cards')) {
        return jsonResponse(CARDS)
      }
      if (url.includes('/settings')) {
        return jsonResponse({ baseCurrency: 'BRL', baseCurrencyChangeable: true })
      }
      return jsonResponse([])
    }),
  )
}

function renderForm(onSubmit = vi.fn()) {
  mockApi()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <CommitmentForm
        editing={null}
        busy={false}
        submitError={null}
        onSubmit={onSubmit}
        onCancel={() => undefined}
      />
    </QueryClientProvider>,
  )
  return onSubmit
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('CommitmentForm', () => {
  it('starts projection-only: no target selectors, no execution mode', async () => {
    renderForm()
    await waitFor(() =>
      expect(screen.getByLabelText('O que cada ocorrência vira')).toBeInTheDocument(),
    )
    expect(screen.queryByLabelText('Conta')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Cartão')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Execução')).not.toBeInTheDocument()
    expect(
      screen.getByText(/nada é lançado automaticamente/i),
    ).toBeInTheDocument()
  })

  it('shows account fields for the account target, without generic credit', async () => {
    renderForm()
    await waitFor(() =>
      expect(screen.getByLabelText('O que cada ocorrência vira')).toBeInTheDocument(),
    )
    await userEvent.selectOptions(
      screen.getByLabelText('O que cada ocorrência vira'),
      'ACCOUNT_TRANSACTION',
    )
    expect(screen.getByLabelText('Conta')).toBeInTheDocument()
    expect(screen.getByLabelText('Execução')).toBeInTheDocument()
    const paymentSelect = screen.getByLabelText('Forma de pagamento (opcional)')
    expect(paymentSelect).toBeInTheDocument()
    expect(paymentSelect.querySelector('option[value="CREDIT"]')).toBeNull()
  })

  it('shows card and installments for the card target', async () => {
    renderForm()
    await waitFor(() =>
      expect(screen.getByLabelText('O que cada ocorrência vira')).toBeInTheDocument(),
    )
    await userEvent.selectOptions(
      screen.getByLabelText('O que cada ocorrência vira'),
      'CREDIT_CARD_PURCHASE',
    )
    expect(screen.getByLabelText('Cartão')).toBeInTheDocument()
    expect(screen.getByLabelText('Parcelas')).toBeInTheDocument()
  })

  it('explains the weekly anchor and hides the monthly due day', async () => {
    renderForm()
    await waitFor(() => expect(screen.getByLabelText('Recorrência')).toBeInTheDocument())
    expect(screen.getByLabelText('Dia de vencimento')).toBeInTheDocument()
    await userEvent.selectOptions(screen.getByLabelText('Recorrência'), 'WEEKLY')
    expect(screen.queryByLabelText('Dia de vencimento')).not.toBeInTheDocument()
    expect(screen.getByText(/repete a cada 7 dias/i)).toBeInTheDocument()
  })

  it('blocks submitting an account target without an account', async () => {
    const onSubmit = renderForm()
    await waitFor(() =>
      expect(screen.getByLabelText('O que cada ocorrência vira')).toBeInTheDocument(),
    )
    await userEvent.type(screen.getByLabelText('Descrição'), 'Internet')
    await userEvent.type(screen.getByLabelText('Valor (BRL)'), '99,90')
    await userEvent.selectOptions(screen.getByLabelText('Categoria'), '1')
    await userEvent.type(screen.getByLabelText('Dia de vencimento'), '10')
    await userEvent.selectOptions(
      screen.getByLabelText('O que cada ocorrência vira'),
      'ACCOUNT_TRANSACTION',
    )
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Escolha a conta de destino.')
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('submits a complete automatic account definition', async () => {
    const onSubmit = renderForm()
    await waitFor(() =>
      expect(screen.getByLabelText('O que cada ocorrência vira')).toBeInTheDocument(),
    )
    await userEvent.type(screen.getByLabelText('Descrição'), 'Internet')
    await userEvent.type(screen.getByLabelText('Valor (BRL)'), '99,90')
    await userEvent.selectOptions(screen.getByLabelText('Categoria'), '1')
    await userEvent.type(screen.getByLabelText('Dia de vencimento'), '10')
    await userEvent.selectOptions(
      screen.getByLabelText('O que cada ocorrência vira'),
      'ACCOUNT_TRANSACTION',
    )
    await userEvent.selectOptions(screen.getByLabelText('Conta'), '10')
    await userEvent.selectOptions(screen.getByLabelText('Execução'), 'AUTOMATIC')
    await userEvent.click(screen.getByRole('button', { name: 'Criar recorrente' }))
    await waitFor(() => expect(onSubmit).toHaveBeenCalledTimes(1))
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        description: 'Internet',
        amount: 99.9,
        targetKind: 'ACCOUNT_TRANSACTION',
        executionMode: 'AUTOMATIC',
        accountId: 10,
        creditCardId: null,
        installmentCount: 1,
      }),
    )
  })
})

describe('occurrence action invalidation', () => {
  it('refreshes definitions, transactions, accounts, cards, budgets and forecast after materializing', async () => {
    mockApi()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const invalidated: string[] = []
    vi.spyOn(queryClient, 'invalidateQueries').mockImplementation(async (filters) => {
      const key = (filters?.queryKey ?? []) as unknown[]
      invalidated.push(String(key[0]))
    })

    const { renderHook, waitFor: waitForHook } = await import('@testing-library/react')
    const { useOccurrenceAction } = await import('./api')
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    )
    const { result } = renderHook(() => useOccurrenceAction(1), { wrapper })
    result.current.mutate({ date: '2026-07-14', action: 'materialize' })
    await waitForHook(() => expect(result.current.isSuccess).toBe(true))

    for (const key of [
      'commitments',
      'dashboard',
      'forecast',
      'transactions',
      'accounts',
      'credit-cards',
      'budgets',
    ]) {
      expect(invalidated).toContain(key)
    }
  })
})

describe('local "today" at 22:30 in UTC-3', () => {
  // 22:30 on 2026-03-14 in São Paulo; the UTC date is already 2026-03-15.
  const originalTz = process.env.TZ
  beforeAll(() => {
    process.env.TZ = 'America/Sao_Paulo'
  })
  afterAll(() => {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  function atLateEvening() {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-15T01:30:00Z'))
  }

  function renderWithRouter(ui: React.ReactElement) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    return render(
      <QueryClientProvider client={queryClient}>
        <ConnectionProvider>
          <MemoryRouter>{ui}</MemoryRouter>
        </ConnectionProvider>
      </QueryClientProvider>,
    )
  }

  const COMMITMENT: Commitment = {
    id: 5,
    description: 'Academia',
    amount: 100,
    currency: 'BRL',
    category: { id: 1, name: 'Assinaturas', type: 'EXPENSE' },
    cadence: 'MONTHLY',
    dueDay: 5,
    startDate: '2026-01-05',
    endDate: '2026-03-14',
    active: true,
    paymentMethod: null,
    nextDueDate: null,
    executionMode: 'MANUAL',
    targetKind: 'PROJECTION_ONLY',
    accountId: null,
    accountName: null,
    creditCardId: null,
    creditCardName: null,
    installmentCount: 1,
    legacyProjectionOnly: false,
    failedOccurrences: 0,
  }

  it('does not mark a commitment ending today (local day) as already ended', async () => {
    atLateEvening()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/commitments/upcoming')) {
          return jsonResponse({ from: '2026-03-01', to: '2026-06-01', totals: { byCurrency: {} }, items: [] })
        }
        if (url.includes('/commitments')) return jsonResponse([COMMITMENT])
        return jsonResponse([])
      }),
    )
    renderWithRouter(<CommitmentsPage />)
    const row = (await screen.findByText('Academia')).closest('li') as HTMLElement
    expect(within(row).queryByText('Encerrado')).not.toBeInTheDocument()
  })

  it('marks a commitment that ended yesterday (local day) as ended', async () => {
    atLateEvening()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        if (url.includes('/commitments/upcoming')) {
          return jsonResponse({ from: '2026-03-01', to: '2026-06-01', totals: { byCurrency: {} }, items: [] })
        }
        if (url.includes('/commitments')) return jsonResponse([{ ...COMMITMENT, endDate: '2026-03-13' }])
        return jsonResponse([])
      }),
    )
    renderWithRouter(<CommitmentsPage />)
    const row = (await screen.findByText('Academia')).closest('li') as HTMLElement
    expect(within(row).getByText('Encerrado')).toBeInTheDocument()
  })

  it('asks for the occurrence window around the local day', async () => {
    atLateEvening()
    const urls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        urls.push(String(input))
        return jsonResponse({ from: '', to: '', occurrences: [] })
      }),
    )
    renderWithRouter(<OccurrencesDialog commitment={COMMITMENT} onClose={() => undefined} />)
    await waitFor(() => expect(urls.some((url) => url.includes('/occurrences?'))).toBe(true))
    const url = urls.find((candidate) => candidate.includes('/occurrences?')) as string
    // 92 days either side of 2026-03-14 (not of the UTC day 2026-03-15).
    expect(url).toContain('from=2025-12-12')
    expect(url).toContain('to=2026-06-14')
  })

  it('claims no step counter', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ from: '', to: '', occurrences: [] })),
    )
    renderWithRouter(<OccurrencesDialog commitment={COMMITMENT} onClose={() => undefined} />)
    await screen.findByRole('dialog')
    expect(document.body.textContent).not.toMatch(/Passo \d+ de \d+/)
  })
})

describe('occurrence status labels', () => {
  it('covers every lifecycle status in pt-BR', () => {
    expect(OCCURRENCE_STATUS_LABELS).toEqual({
      SCHEDULED: 'Agendada',
      MATERIALIZED: 'Executada',
      SKIPPED: 'Pulada',
      FAILED: 'Falhou',
      REVERSED: 'Estornada',
    })
  })
})
