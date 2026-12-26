import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import GoalsPage from './GoalsPage'
import type { Goal } from './types'

/**
 * What a goal row says about time and what the new-goal form does with a date.
 * Figures and the suggested contribution are fixture values; the page only
 * words the target date and carries the typed date to the API as yyyy-MM-dd.
 */

/** A date `months` calendar months ahead of today, as yyyy-MM-dd. */
function monthsAhead(months: number): string {
  const date = new Date()
  date.setDate(15)
  date.setMonth(date.getMonth() + months)
  const month = String(date.getMonth() + 1).padStart(2, '0')
  return `${date.getFullYear()}-${month}-15`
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
    targetDate: monthsAhead(6),
    status: 'IN_PROGRESS',
    suggestedMonthlyContribution: 625,
    version: 0,
    ...overrides,
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function mockApi(items: Goal[]) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST' || init?.method === 'PUT') return json({})
    if (url.includes('/settings')) return json({ baseCurrency: 'BRL' })
    return json(items)
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function writes(fetchMock: ReturnType<typeof mockApi>) {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST' || init?.method === 'PUT')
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
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('meta em andamento', () => {
  it('diz a data alvo e por quantos meses guardar, e põe o aporte mensal em frase', async () => {
    mockApi([goal({})])
    renderPage()

    const row = (await screen.findByRole('heading', { name: 'Viagem' })).closest('li')!
    expect(row.textContent).toMatch(/Data alvo: \d{2}\/\d{2}\/\d{4}/)
    expect(row.textContent).toMatch(/Guarde por 6 meses R\$\s*625,00\/mês/)
    // One count of months per panel: the date line leaves it to the amount.
    expect(row.textContent).not.toMatch(/faltam \d+ mes/)
    // No verdict about pace: the API sends none, so the page does not invent one.
    expect(row.textContent).not.toMatch(/no ritmo|atrasad/i)
  })

  it('sem aporte sugerido, a linha da data continua dizendo quantos meses faltam', async () => {
    mockApi([goal({ suggestedMonthlyContribution: null })])
    renderPage()

    const row = (await screen.findByRole('heading', { name: 'Viagem' })).closest('li')!
    expect(row.textContent).toMatch(/Data alvo: \d{2}\/\d{2}\/\d{4} · faltam \d+ meses/)
    expect(row.textContent).not.toContain('Guarde')
  })

  it('não escreve aporte sugerido nem prazo quando a meta não tem data', async () => {
    mockApi([goal({ targetDate: null, suggestedMonthlyContribution: null })])
    renderPage()

    const row = (await screen.findByRole('heading', { name: 'Viagem' })).closest('li')!
    expect(row.textContent).not.toContain('Data alvo')
    expect(row.textContent).not.toContain('Guarde')
  })

  it('mostra a porcentagem devolvida pela API ao lado dos valores', async () => {
    mockApi([goal({ percentAchieved: 25 })])
    renderPage()

    const row = (await screen.findByRole('heading', { name: 'Viagem' })).closest('li')!
    // The track is an image whose name states the value, like the budget tracks.
    expect(within(row).getByRole('img', { name: 'Viagem: 25% da meta' })).toBeInTheDocument()
    expect(within(row).queryByRole('progressbar')).not.toBeInTheDocument()
    expect(within(row).getByText('25%')).toBeInTheDocument()
  })

  it('dá um nome distinto ao aporte de cada meta', async () => {
    mockApi([goal({}), goal({ id: 2, name: 'Reserva', percentAchieved: 36 })])
    renderPage()

    await screen.findByRole('heading', { name: 'Viagem' })
    expect(screen.getByRole('button', { name: 'Registrar aporte em Viagem' })).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Registrar aporte em Reserva' })).toBeEnabled()
    expect(screen.getByRole('img', { name: 'Reserva: 36% da meta' })).toBeInTheDocument()
  })
})

describe('os meses das palavras são os do aporte mensal', () => {
  /** The panel of one goal as read on 26/12/2026. */
  async function panelOf(overrides: Partial<Goal>): Promise<HTMLElement> {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 11, 26, 12))
    mockApi([goal(overrides)])
    renderPage()
    return (await screen.findByRole('heading', { name: 'Viagem' })).closest('li')!
  }

  const counts = (row: HTMLElement) => row.textContent!.match(/\d+ (mês|meses)/g) ?? []

  it('com a data a dois meses e meio, diz os 3 meses do aporte e nunca "2 meses"', async () => {
    const row = await panelOf({ targetDate: '2027-03-15' })

    expect(row.textContent).toMatch(/Guarde por 3 meses R\$\s*625,00\/mês/)
    expect(counts(row)).toEqual(['3 meses'])
    expect(row.querySelector('.goal-date')).toHaveTextContent(/^Data alvo: 15\/03\/2027$/)
  })

  it('com três meses inteiros pela frente, diz o número uma vez só', async () => {
    const row = await panelOf({ targetDate: '2027-03-26' })

    expect(counts(row)).toEqual(['3 meses'])
    expect(row.textContent).toContain('Guarde por 3 meses')
  })

  it('com um único mês de aporte, não conta meses', async () => {
    const row = await panelOf({ targetDate: '2027-01-15' })

    expect(counts(row)).toEqual([])
    expect(row.textContent).toMatch(/Guarde R\$\s*625,00\/mês/)
  })

  it('com a data perto, a faixa fala em dias e o aporte em meses', async () => {
    const row = await panelOf({ targetDate: '2027-02-20' })

    expect(row.querySelector('.goal-date')).toHaveTextContent(
      /^Faltam 56 dias Data alvo: 20\/02\/2027$/,
    )
    expect(row.textContent).toContain('Guarde por 2 meses')
    expect(counts(row)).toEqual(['2 meses'])
  })

  it.each([
    ['sem data', { targetDate: null, suggestedMonthlyContribution: null }, /^Sem data alvo$/],
    [
      'com o prazo encerrado no mês corrente',
      { targetDate: '2026-12-10' },
      /^Prazo encerrado Data alvo: 10\/12\/2026$/,
    ],
    [
      'concluída',
      {
        targetDate: '2027-03-15',
        status: 'COMPLETED' as const,
        suggestedMonthlyContribution: null,
      },
      /^Data alvo: 15\/03\/2027$/,
    ],
    [
      'arquivada',
      {
        targetDate: '2027-03-15',
        status: 'ARCHIVED' as const,
        suggestedMonthlyContribution: null,
      },
      /^Data alvo: 15\/03\/2027$/,
    ],
  ])('meta %s se lê como antes', async (_case, overrides, date) => {
    const row = await panelOf(overrides)

    expect(row.querySelector('.goal-date')).toHaveTextContent(date)
    expect(row.textContent).not.toMatch(/Guarde por|\d+ (mês|meses)/)
  })
})

describe('meta concluída', () => {
  it('não promete o que falta nem sugere aporte, e mantém a ação de aporte disponível', async () => {
    mockApi([
      goal({
        id: 2,
        name: 'Notebook',
        status: 'COMPLETED',
        percentAchieved: 100,
        currentAmount: 5000,
        remainingAmount: 0,
        suggestedMonthlyContribution: null,
        targetDate: monthsAhead(-1),
      }),
    ])
    renderPage()

    const row = (await screen.findByRole('heading', { name: 'Notebook' })).closest('li')!
    expect(row.textContent).not.toContain('Faltam')
    expect(row.textContent).not.toMatch(/faltam|prazo encerrado/)
    expect(within(row).getByRole('button', { name: 'Registrar aporte em Notebook' })).toBeEnabled()
  })
})

describe('data alvo no formulário', () => {
  async function openCreate() {
    await userEvent.click(await screen.findByRole('button', { name: 'Nova meta' }))
    return screen.findByRole('dialog', { name: 'Nova meta' })
  }

  it('aceita dia, mês e ano digitados, mostra dd/mm/aaaa e envia yyyy-MM-dd', async () => {
    const fetchMock = mockApi([goal({})])
    renderPage()
    const dialog = await openCreate()

    await userEvent.type(within(dialog).getByLabelText('Nome da meta'), 'Carro')
    await userEvent.type(within(dialog).getByLabelText(/Valor alvo/), '12000')
    const date = within(dialog).getByLabelText('Data alvo (opcional)')
    await userEvent.type(date, '15062029')
    expect(date).toHaveValue('15/06/2029')

    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar meta' }))

    const calls = writes(fetchMock)
    expect(calls).toHaveLength(1)
    expect(JSON.parse(String(calls[0][1]?.body))).toMatchObject({
      name: 'Carro',
      targetAmount: 12000,
      targetDate: '2029-06-15',
    })
  })

  it('recusa uma data que não existe, sem enviar nada', async () => {
    const fetchMock = mockApi([goal({})])
    renderPage()
    const dialog = await openCreate()

    await userEvent.type(within(dialog).getByLabelText('Nome da meta'), 'Carro')
    await userEvent.type(within(dialog).getByLabelText(/Valor alvo/), '12000')
    await userEvent.type(within(dialog).getByLabelText('Data alvo (opcional)'), '31022029')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar meta' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('dia/mês/ano')
    expect(writes(fetchMock)).toHaveLength(0)
  })

  it('deixa a data em branco quando a pessoa não informa nenhuma', async () => {
    const fetchMock = mockApi([goal({})])
    renderPage()
    const dialog = await openCreate()

    await userEvent.type(within(dialog).getByLabelText('Nome da meta'), 'Carro')
    await userEvent.type(within(dialog).getByLabelText(/Valor alvo/), '12000')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Criar meta' }))

    const calls = writes(fetchMock)
    expect(calls).toHaveLength(1)
    expect(JSON.parse(String(calls[0][1]?.body))).toMatchObject({ targetDate: null })
  })

  it('preenche a edição com a data da meta em dd/mm/aaaa', async () => {
    mockApi([goal({ targetDate: '2029-06-15' })])
    renderPage()

    await userEvent.click(await screen.findByRole('button', { name: 'Editar Viagem' }))
    const dialog = await screen.findByRole('dialog', { name: 'Editar meta' })

    expect(within(dialog).getByLabelText('Data alvo (opcional)')).toHaveValue('15/06/2029')
  })
})
