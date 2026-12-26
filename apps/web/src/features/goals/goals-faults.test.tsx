import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { cssRules, declaredValue } from '../../components/cascadeForTests'
import GoalsPage from './GoalsPage'
import type { Goal } from './types'

/**
 * What the wall says once, which action stands out, the band of a date that
 * calls for money, the states without goals on screen, and the few style rules
 * the arrangement rests on.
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
    suggestedMonthlyContribution: 300,
    version: 0,
    ...overrides,
  }
}

const done = (name: string) =>
  goal(name, {
    status: 'COMPLETED',
    percentAchieved: 100,
    remainingAmount: 0,
    suggestedMonthlyContribution: null,
  })

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Renders the page; `goals` answers every read of the list. */
function renderWith(goals: () => Promise<Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) =>
      String(input).includes('/settings') ? json({ baseCurrency: 'BRL' }) : goals(),
    ),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function renderGoals(items: Goal[]) {
  const view = renderWith(async () => json(items))
  await screen.findByRole('heading', { name: items[0].name })
  return view
}

const panel = (name: string) => screen.getByRole('heading', { name }).closest('li')!
const summary = () => screen.getByRole('region', { name: 'Resumo das metas' })
const contribute = (name: string) =>
  screen.getByRole('button', { name: `Registrar aporte em ${name}` })
const newGoal = () => screen.getByRole('button', { name: 'Nova meta' })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('resumo acima do mural', () => {
  it('diz a contagem uma vez e como as metas estão ordenadas', async () => {
    await renderGoals([goal('Uma'), goal('Duas')])

    expect(summary()).toHaveTextContent('2 metas, em ordem de data alvo')
    expect(summary()).not.toHaveTextContent('em andamento')
    expect(screen.getByRole('heading', { level: 2, name: 'Em andamento' })).toBeInTheDocument()
  })

  it('com uma só meta aberta, não fala em ordem', async () => {
    await renderGoals([goal('Uma')])

    expect(summary().querySelector('.goal-summary-lead')).toHaveTextContent(/^1 meta$/)
  })

  it('sem meta aberta, não põe o aviso na linha do título de outro grupo', async () => {
    await renderGoals([done('Pronta')])

    const completed = screen.getByRole('region', { name: 'Concluídas' })
    expect(
      within(completed).getByRole('heading', { level: 2, name: 'Concluídas' }),
    ).toBeInTheDocument()
    expect(summary()).toHaveTextContent('Nenhuma meta em andamento')
    expect(summary().parentElement).not.toHaveTextContent('Concluídas')
  })
})

describe('a ação que se destaca', () => {
  it('é o aporte da meta que precisa de dinheiro primeiro, e só ele', async () => {
    await renderGoals([
      goal('Depois', { targetDate: daysAhead(400) }),
      goal('Primeiro', { targetDate: daysAhead(-5) }),
      done('Pronta'),
      goal('Guardada', { status: 'ARCHIVED' }),
    ])

    expect(contribute('Primeiro')).toHaveClass('btn-primary')
    expect(contribute('Depois')).toHaveClass('btn-secondary')
    expect(contribute('Pronta')).toHaveClass('btn-ghost')
    expect(contribute('Guardada')).toHaveClass('btn-ghost')
    expect(newGoal()).toHaveClass('btn-secondary')
  })

  it('volta a ser "Nova meta" quando não há meta aberta', async () => {
    await renderGoals([done('Pronta')])

    expect(newGoal()).toHaveClass('btn-primary')
    expect(contribute('Pronta')).not.toHaveClass('btn-primary')
  })
})

describe('faixa de um prazo perto', () => {
  it('diz quanto falta e a data, sem repetir "Prazo perto"', async () => {
    await renderGoals([goal('Perto', { targetDate: daysAhead(18) }), goal('Hoje', { targetDate: daysAhead(0) })])

    expect(panel('Perto').querySelector('.goal-date')).toHaveTextContent(
      /^Faltam 18 dias Data alvo: \d{2}\/\d{2}\/\d{4}$/,
    )
    expect(panel('Hoje')).toHaveTextContent('Vence hoje')
    expect(panel('Perto')).not.toHaveTextContent('Prazo perto')
  })
})

describe('estados sem as metas na tela', () => {
  it('carregando, tem a forma do mural e diz que carrega', () => {
    const { container } = renderWith(() => new Promise<Response>(() => undefined))

    const status = screen.getByRole('status')
    expect(status).toHaveTextContent('Carregando')
    expect(container.querySelector('.goal-wall .goal-list .goal-panel .skeleton')).not.toBeNull()
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument()
  })

  it('no erro, oferece tentar de novo na mesma largura e mostra as metas depois', async () => {
    let fails = true
    const { container } = renderWith(async () =>
      fails ? json({ detail: 'Falhou.' }, 500) : json([goal('Voltou')]),
    )

    const retry = await screen.findByRole('button', { name: 'Tentar novamente' })
    expect(container.querySelector('.goal-wall [role="alert"]')).not.toBeNull()

    fails = false
    await userEvent.click(retry)

    expect(await screen.findByRole('heading', { name: 'Voltou' })).toBeInTheDocument()
  })

  it('no primeiro uso, convida a criar a primeira meta na mesma largura', async () => {
    const { container } = renderWith(async () => json([]))

    await screen.findByRole('heading', { name: 'Nenhuma meta criada' })
    expect(container.querySelector('.goal-wall .state-empty')).not.toBeNull()
  })
})

describe('regras de estilo do painel', () => {
  const rules = cssRules('features/goals/goals.css', ['(prefers-reduced-motion: no-preference)'])
  // jsdom never matches :hover, so a class stands in for the pointer.
  const hovered = rules.map((rule) => ({
    ...rule,
    selectors: rule.selectors.map((selector) => selector.replaceAll(':hover', '.is-hover')),
  }))

  it('o ponteiro responde do mesmo modo com prazo encerrado, perto ou sem urgência', async () => {
    await renderGoals([
      goal('Passada', { targetDate: daysAhead(-5) }),
      goal('Perto', { targetDate: daysAhead(10) }),
      goal('Longe'),
    ])

    for (const name of ['Passada', 'Perto', 'Longe']) {
      panel(name).classList.add('is-hover')
      expect(declaredValue(panel(name), 'border-color', hovered)).toBe('var(--control-border)')
    }
  })

  it('o painel de carregamento tem a coluna do medidor de uma meta aberta', async () => {
    const loaded = await renderGoals([goal('Viagem')])
    const open = declaredValue(
      panel('Viagem').querySelector('.goal-body')!,
      'grid-template-columns',
      rules,
    )
    loaded.unmount()

    const { container } = renderWith(() => new Promise<Response>(() => undefined))
    const body = container.querySelector('.goal-panel .goal-body')!
    expect(declaredValue(body, 'grid-template-columns', rules)).toBe(open)

    // Nor does any other rule written for finished or archived goals reach it.
    const closed = rules
      .flatMap((rule) => rule.selectors)
      .filter((selector) => /:not\(\[data-state='open'\]\)|data-state='(done|archived)'/.test(selector))
    expect(closed.length).toBeGreaterThan(0)
    const reached = closed.filter(
      (selector) => container.querySelector(selector.replace(/::[\w-]+$/, '')) !== null,
    )
    expect(reached).toEqual([])
  })

  it('a data da faixa usa a tinta mais forte', async () => {
    await renderGoals([goal('Passada', { targetDate: daysAhead(-5) })])

    const date = within(panel('Passada')).getByText(/Data alvo/)
    expect(declaredValue(date, 'color', rules)).toBe('var(--ink-primary)')
  })

  it('cada painel tem a altura do seu conteúdo, sem linhas divididas com os vizinhos', async () => {
    await renderGoals([
      goal('Reforma completa da cozinha e da área de serviço do apartamento'),
      goal('Curta', { targetDate: null, suggestedMonthlyContribution: null }),
    ])

    const row = panel('Curta')
    // Top edges stay aligned; no panel is stretched to the height of its row.
    expect(declaredValue(row.parentElement!, 'align-items', rules)).toBe('start')
    expect(declaredValue(row, 'display', rules)).toBe('flex')
    expect(declaredValue(row, 'grid-row', rules)).toBeUndefined()
    expect(declaredValue(row, 'grid-template-rows', rules)).toBeUndefined()
    // The gauge follows the shortest figures (percent, amounts, remaining),
    // so it opens no blank under them.
    expect(declaredValue(row.querySelector('.goal-track')!, 'min-height', rules)).toBe('4.5rem')
  })

  it('o valor alvo anda inteiro com o "de", o desenho tem teto e o painel não abre buraco', async () => {
    await renderGoals([goal('Viagem')])

    const row = panel('Viagem')
    expect(declaredValue(row.querySelector('.goal-target')!, 'display', rules)).toBe('inline-block')
    expect(declaredValue(row.querySelector('.goal-track')!, 'max-height', rules)).toBeDefined()
    const ask = within(row).getByText(/Guarde/)
    expect(declaredValue(ask, 'margin-top', rules)).toBeUndefined()
  })
})
