import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import GoalsPage from './GoalsPage'
import type { Goal } from './types'

/**
 * A goal amount is only meaningful together with the goal's currency.
 *
 * <p>The API has always sent `currency` on a goal, but the page printed every
 * figure as reais: a dollar goal read "R$ 1.250,50" — not an ugly symbol, a
 * wrong number. These tests hold the card to the currency the server sent.
 */

/** A target date comfortably in the future, whatever day the suite runs on. */
function futureDate(): string {
  const date = new Date()
  date.setMonth(date.getMonth() + 6)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function goal(overrides: Partial<Goal>): Goal {
  return {
    id: 1,
    name: 'Viagem',
    currency: 'BRL',
    targetAmount: 5000,
    currentAmount: 1250.5,
    remainingAmount: 3749.5,
    percentAchieved: 25,
    targetDate: futureDate(),
    status: 'IN_PROGRESS',
    suggestedMonthlyContribution: 312.46,
    version: 0,
    ...overrides,
  }
}

function response(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Renders the page holding exactly the given goals and returns the named card's text. */
async function renderCard(item: Goal): Promise<string> {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => response([item])),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const heading = await screen.findByRole('heading', { name: item.name })
  return heading.closest('li')!.textContent ?? ''
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('goal amounts in the goal currency', () => {
  it('shows every amount of a dollar goal as dollars, never as reais', async () => {
    const text = await renderCard(goal({ name: 'Viagem aos EUA', currency: 'USD' }))
    expect(text).not.toContain('R$')
    // current, target, remaining and the suggested monthly contribution
    expect(text.match(/US\$/g)).toHaveLength(4)
    expect(text).toMatch(/US\$\s*1\.250,50/)
    expect(text).toMatch(/US\$\s*5\.000,00/)
    expect(text).toMatch(/US\$\s*3\.749,50/)
    expect(text).toMatch(/US\$\s*312,46\/mês/)
  })

  it('shows a yen goal in yen, without centavos', async () => {
    const text = await renderCard(
      goal({
        name: 'Viagem ao Japão',
        currency: 'JPY',
        currentAmount: 120000,
        targetAmount: 500000,
        remainingAmount: 380000,
        suggestedMonthlyContribution: 31667,
        percentAchieved: 24,
      }),
    )
    expect(text).not.toContain('R$')
    expect(text).toMatch(/JP¥|JPY/)
    expect(text).toContain('120.000')
    expect(text).toContain('500.000')
    expect(text).toContain('380.000')
    expect(text).toContain('31.667')
    // A yen has no fractional part, so no ",00" may appear beside any of them.
    expect(text).not.toMatch(/,\d{2}/)
  })

  it('still shows an existing reais goal as reais', async () => {
    const text = await renderCard(goal({ name: 'Reserva de emergência', currency: 'BRL' }))
    expect(text.match(/R\$/g)).toHaveLength(4)
    expect(text).toMatch(/R\$\s*1\.250,50/)
    expect(text).toMatch(/R\$\s*5\.000,00/)
    expect(text).not.toMatch(/US\$|JP¥/)
  })

  it('does not print the currency-pending note on a goal the server already priced', async () => {
    const text = await renderCard(goal({ name: 'Reserva', currency: 'USD' }))
    expect(text).not.toContain('Moeda definida ao sincronizar.')
  })
})

/* ---------- no BRL-only helper survives in this feature ---------- */

describe('currency helpers', () => {
  it('uses no BRL-only formatter and no <Money> without a currency in the goals feature', async () => {
    const modules = {
      ...import.meta.glob('./*.tsx', { query: '?raw', import: 'default' }),
      ...import.meta.glob('./*.ts', { query: '?raw', import: 'default' }),
    }
    const brlFormatter: string[] = []
    const bareMoney: string[] = []
    const brlFallback: string[] = []
    const scanned: string[] = []
    for (const [path, load] of Object.entries(modules)) {
      if (path.includes('.test.')) {
        continue
      }
      scanned.push(path)
      const source = (await load()) as string
      if (/\bformatBRL\b/.test(source)) {
        brlFormatter.push(path)
      }
      if (/<Money\b(?![^>]*\bcurrency=)/.test(source)) {
        bareMoney.push(path)
      }
      if (/['"]BRL['"]/.test(source)) {
        brlFallback.push(path)
      }
    }
    expect(brlFormatter).toEqual([])
    expect(bareMoney).toEqual([])
    expect(brlFallback).toEqual([])
    // A glob that matched nothing would pass this test forever without ever
    // looking at a single file, which is the one way a guard can rot silently.
    expect(scanned).toContain('./GoalsPage.tsx')
    expect(scanned).toContain('./types.ts')
  })
})
