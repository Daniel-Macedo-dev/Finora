import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import CommitmentsPage from './CommitmentsPage'
import type { Commitment, UpcomingCommitments } from './types'
import { emptyTotals, type CurrencyTotals } from '../../lib/money'
import { ConnectionProvider } from '../../offline/connection'
import { moneyTexts } from '../../test/money'

/**
 * What is to pay and what is to receive are two figures from the API. The
 * screen never adds them, and an income line does not read like a bill.
 */

type Item = UpcomingCommitments['items'][number]

function brl(amount: number): CurrencyTotals {
  return {
    ...emptyTotals('BRL'),
    byCurrency: [{ amount, currency: 'BRL' }],
    nativeTotal: amount,
    baseTotal: amount,
  }
}

function item(
  commitmentId: number,
  description: string,
  amount: number,
  type: 'EXPENSE' | 'INCOME',
  dueDate = '2026-12-10',
): Item {
  return {
    commitmentId,
    description,
    amount,
    currency: 'BRL',
    category: { id: commitmentId, name: description, type },
    dueDate,
    paymentMethod: null,
    scheduledDate: dueDate,
  }
}

const RENT = item(1, 'Aluguel', 2100, 'EXPENSE')
const SALARY = item(2, 'Salário', 8200, 'INCOME')
const WINDOW = { from: '2026-12-01', to: '2027-01-31' }

const DEFINITION: Commitment = {
  id: 9,
  description: 'Recorrente cadastrado',
  amount: 1,
  currency: 'BRL',
  category: { id: 9, name: 'Outros', type: 'EXPENSE' },
  cadence: 'MONTHLY',
  dueDay: 5,
  startDate: '2026-01-05',
  endDate: null,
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

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function renderPanel(upcoming: unknown, events: unknown[] = []): Promise<HTMLElement> {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/forecast')) return json({ events })
      return json(String(input).includes('/commitments/upcoming') ? upcoming : [DEFINITION])
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter>
          <CommitmentsPage />
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  const panel = await screen.findByRole('complementary', { name: 'Próximos vencimentos' })
  await within(panel).findAllByRole('group')
  return panel
}

/** The total lines as a person reads them. */
function totalLines(panel: HTMLElement): string[] {
  return Array.from(panel.querySelectorAll('.stat-footnote')).map((line) =>
    (line.textContent ?? '').replace(/\s+/g, ' '),
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('totais dos próximos 2 meses', () => {
  it('mostra o que há a pagar e a receber, nunca a soma', async () => {
    const panel = await renderPanel({
      ...WINDOW,
      expenseTotals: brl(2100),
      incomeTotals: brl(8200),
      items: [RENT, SALARY],
    })

    expect(totalLines(panel)).toEqual(['A vencer: R$ 2.100,00', 'A receber: R$ 8.200,00'])
    expect(moneyTexts(panel).join(' ')).not.toContain('10.300,00')
    expect(panel).not.toHaveTextContent('Total projetado')
  })

  it('com conta atrasada ao lado, o total fala só do que ainda vai vencer', async () => {
    const panel = await renderPanel(
      { ...WINDOW, expenseTotals: brl(2100), incomeTotals: emptyTotals('BRL'), items: [RENT] },
      [{ commitmentId: DEFINITION.id, dueStatus: 'LATE', dueDate: '2026-11-05' }],
    )

    expect(await screen.findByText(/Venceu em 05\/11\/2026/)).toBeInTheDocument()
    expect(totalLines(panel)).toEqual(['A vencer: R$ 2.100,00'])
    expect(panel).not.toHaveTextContent('A pagar')
  })

  it('não mostra "A receber" sem receitas', async () => {
    const panel = await renderPanel({
      ...WINDOW,
      expenseTotals: brl(2100),
      incomeTotals: emptyTotals('BRL'),
      items: [RENT],
    })

    expect(totalLines(panel)).toEqual(['A vencer: R$ 2.100,00'])
  })

  it('não mostra "A pagar" sem despesas', async () => {
    const panel = await renderPanel({
      ...WINDOW,
      expenseTotals: emptyTotals('BRL'),
      incomeTotals: brl(8200),
      items: [SALARY],
    })

    expect(totalLines(panel)).toEqual(['A receber: R$ 8.200,00'])
  })

  it('abre uma janela guardada pela versão anterior, sem os totais novos', async () => {
    const panel = await renderPanel({ ...WINDOW, totals: brl(10300), items: [RENT, SALARY] })

    expect(within(panel).getByText('Aluguel')).toBeInTheDocument()
    expect(totalLines(panel)).toEqual([])
    expect(moneyTexts(panel).join(' ')).not.toContain('10.300,00')
  })

  it('distingue receita de conta pelo sinal, em linha única e em item repetido', async () => {
    const panel = await renderPanel({
      ...WINDOW,
      expenseTotals: brl(2100),
      incomeTotals: brl(16400),
      items: [
        RENT,
        SALARY,
        item(2, 'Salário', 8200, 'INCOME', '2026-12-24'),
        item(3, 'Diarista', 150, 'EXPENSE', '2026-12-11'),
        item(3, 'Diarista', 180, 'EXPENSE', '2026-12-18'),
        item(4, 'Aula particular', 90, 'INCOME', '2026-12-12'),
        item(4, 'Aula particular', 95, 'INCOME', '2026-12-19'),
      ],
    })
    const entry = (name: string) =>
      moneyTexts(within(panel).getByText(name).closest('li') as HTMLElement)

    expect(entry('Aluguel')).toEqual(['-R$ 2.100,00'])
    // Same amount on every date: said once, on the summary.
    expect(entry('Salário')).toEqual(['+R$ 8.200,00'])
    // Different amounts: one per date.
    expect(entry('Diarista')).toEqual(['-R$ 150,00', '-R$ 180,00'])
    expect(entry('Aula particular')).toEqual(['+R$ 90,00', '+R$ 95,00'])
  })
})
