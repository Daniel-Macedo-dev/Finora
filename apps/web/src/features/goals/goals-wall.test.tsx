import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import GoalsPage from './GoalsPage'
import type { Goal } from './types'

/**
 * The wall of goals: the order of the open ones by target date, how a past or
 * near date is told apart in words, and what the gauge draws.
 */

/** A date `days` days from today (negative = past), as yyyy-MM-dd. */
function daysAhead(days: number): string {
  const date = new Date()
  date.setHours(12, 0, 0, 0)
  date.setDate(date.getDate() + days)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

let nextId = 1

function goal(name: string, overrides: Partial<Goal> = {}): Goal {
  return {
    id: nextId++,
    name,
    currency: 'BRL',
    targetAmount: 5000,
    currentAmount: 1250,
    remainingAmount: 3750,
    percentAchieved: 25,
    targetDate: daysAhead(400),
    status: 'IN_PROGRESS',
    suggestedMonthlyContribution: null,
    version: 0,
    ...overrides,
  }
}

async function renderPage(items: Goal[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async (input: RequestInfo | URL) =>
        new Response(
          JSON.stringify(String(input).includes('/settings') ? { baseCurrency: 'BRL' } : items),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    ),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByRole('heading', { name: items[0].name })
}

const panel = (name: string) => screen.getByRole('heading', { name }).closest('li')!

function names(group: string): Array<string | null> {
  return within(screen.getByRole('region', { name: group }))
    .getAllByRole('heading', { level: 3 })
    .map((heading) => heading.textContent)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('ordem das metas em andamento', () => {
  it('vai pela data alvo: passada, perto, longe e, por último, sem data', async () => {
    await renderPage([
      goal('Sem data', { targetDate: null }),
      goal('Longe', { targetDate: daysAhead(400) }),
      goal('Passada há pouco', { targetDate: daysAhead(-3) }),
      goal('Perto', { targetDate: daysAhead(18) }),
      goal('Passada há muito', { targetDate: daysAhead(-40) }),
    ])

    expect(names('Em andamento')).toEqual([
      'Passada há muito',
      'Passada há pouco',
      'Perto',
      'Longe',
      'Sem data',
    ])
  })

  it('deixa as concluídas e as arquivadas nos seus grupos, depois das abertas', async () => {
    await renderPage([
      goal('Antiga', { status: 'ARCHIVED', targetDate: daysAhead(-90) }),
      goal('Pronta', {
        status: 'COMPLETED',
        targetDate: daysAhead(5),
        percentAchieved: 100,
        remainingAmount: 0,
      }),
      goal('Aberta'),
    ])

    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Em andamento',
      'Concluídas',
      'Arquivadas',
    ])
    expect(names('Em andamento')).toEqual(['Aberta'])
    expect(names('Concluídas')).toEqual(['Pronta'])
    expect(names('Arquivadas')).toEqual(['Antiga'])
    // A date only calls for attention while the goal is open.
    expect(panel('Pronta').textContent).not.toMatch(/Prazo/)
    expect(panel('Antiga').textContent).not.toMatch(/Prazo/)
    expect(within(panel('Pronta')).getByText('Concluída')).toBeInTheDocument()
    expect(within(panel('Antiga')).getByText('Arquivada')).toBeInTheDocument()
  })
})

describe('prazo dito em palavras', () => {
  it('marca a data passada e a de até 60 dias, e não a mais distante', async () => {
    await renderPage([
      goal('Ontem', { targetDate: daysAhead(-1) }),
      goal('Hoje', { targetDate: daysAhead(0) }),
      goal('No limite', { targetDate: daysAhead(60) }),
      goal('Depois', { targetDate: daysAhead(61) }),
    ])

    expect(panel('Ontem')).toHaveTextContent('Prazo encerrado')
    expect(panel('Hoje')).toHaveTextContent('Vence hoje')
    expect(panel('Hoje')).toHaveAttribute('data-urgency', 'near')
    expect(panel('No limite')).toHaveAttribute('data-urgency', 'near')
    expect(panel('Depois')).not.toHaveAttribute('data-urgency')
    expect(panel('Depois').textContent).not.toMatch(/Prazo/)
  })
})

describe('desenho do progresso', () => {
  it('mostra a forma vazia em 0%, o nível no percentual e nenhum desenho sem percentual', async () => {
    await renderPage([
      goal('Zerada', { percentAchieved: 0 }),
      goal('No meio', { percentAchieved: 44.3 }),
      goal('Sem percentual', { percentAchieved: null as unknown as number }),
    ])

    const empty = within(panel('Zerada')).getByRole('img', { name: 'Zerada: 0% da meta' })
    expect(empty.querySelector('.goal-fill')).toBeNull()
    expect(empty).not.toHaveClass('goal-track-unknown')

    const half = within(panel('No meio')).getByRole('img', { name: 'No meio: 44,3% da meta' })
    expect(half.querySelector<HTMLElement>('.goal-fill')!.style.height).toBe('44.3%')

    const unknown = within(panel('Sem percentual')).getByRole('img', {
      name: 'Sem percentual: percentual indisponível',
    })
    expect(unknown.querySelector('.goal-fill')).toBeNull()
    expect(panel('Sem percentual')).toHaveTextContent('Percentual depois de sincronizar')
  })
})
