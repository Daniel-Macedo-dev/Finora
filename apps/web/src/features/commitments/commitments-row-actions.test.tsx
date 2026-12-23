import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import CommitmentsPage from './CommitmentsPage'
import type { Commitment } from './types'
import { emptyTotals } from '../../lib/money'
import { ConnectionProvider } from '../../offline/connection'

/**
 * The bill's actions and the "Próximos 2 meses" panel. A row only chooses the
 * bill; the panel beside the list has Editar and one labelled menu with the
 * rest, and with nothing chosen it groups the next months' repeats.
 */

const LONG_ACCOUNT = 'Conta Corrente Nubank Ultravioleta Premium Internacional'

const ACADEMIA: Commitment = {
  id: 5,
  description: 'Academia',
  amount: 89,
  currency: 'BRL',
  category: { id: 1, name: 'Saúde', type: 'EXPENSE' },
  cadence: 'MONTHLY',
  dueDay: 10,
  startDate: '2026-01-10',
  endDate: null,
  active: true,
  paymentMethod: null,
  nextDueDate: '2026-12-10',
  executionMode: 'MANUAL',
  targetKind: 'ACCOUNT_TRANSACTION',
  accountId: 10,
  accountName: LONG_ACCOUNT,
  creditCardId: null,
  creditCardName: null,
  installmentCount: 1,
  legacyProjectionOnly: false,
  failedOccurrences: 0,
}

const STREAMING: Commitment = { ...ACADEMIA, id: 6, description: 'Streaming', amount: 39.9 }

const CATEGORY = { id: 3, name: 'Outros', type: 'EXPENSE' as const }

function upcomingItem(commitmentId: number, description: string, dueDate: string, amount = 150) {
  return {
    commitmentId,
    description,
    amount,
    currency: 'BRL' as const,
    category: CATEGORY,
    dueDate,
    paymentMethod: null,
  }
}

const UPCOMING = {
  from: '2026-12-09',
  to: '2027-02-09',
  expenseTotals: emptyTotals('BRL'),
  incomeTotals: emptyTotals('BRL'),
  items: [
    upcomingItem(7, 'Faxina semanal', '2026-12-14'),
    upcomingItem(7, 'Faxina semanal', '2026-12-21'),
    upcomingItem(7, 'Faxina semanal', '2026-12-28'),
    upcomingItem(7, 'Faxina semanal', '2027-01-04'),
    upcomingItem(5, 'Academia', '2026-12-10', 89),
    upcomingItem(5, 'Academia', '2027-01-10', 89),
  ],
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

function mockApi(commitments: Commitment[] = [ACADEMIA, STREAMING]) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'POST' && /\/commitments\/\d+\/(pause|resume)$/.test(url)) {
      return json({ ...ACADEMIA, active: false })
    }
    if (url.includes('/occurrences')) {
      return json({ from: '2026-09-08', to: '2027-03-11', occurrences: [] })
    }
    if (url.includes('/commitments/upcoming')) return json(UPCOMING)
    if (url.includes('/commitments')) return json(commitments)
    return json([])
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
      <ConnectionProvider>
        <MemoryRouter>
          <CommitmentsPage />
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Chooses the bill's row and returns its panel. */
async function choose(description: string) {
  await userEvent.click(
    await screen.findByRole('button', { name: `Ocorrências de ${description}` }),
  )
  return screen.getByRole('region', { name: `Ocorrências de ${description}` })
}

/** Chooses the bill and returns the button of its menu. */
async function menuTrigger(description: string) {
  const panel = await choose(description)
  return within(panel).getByRole('button', { name: `Mais ações de ${description}` })
}

describe('ações do recorrente escolhido', () => {
  it('a linha só escolhe; o painel tem Editar e um menu rotulado, sem quatro ícones soltos', async () => {
    mockApi()
    renderPage()
    const choice = await screen.findByRole('button', { name: 'Ocorrências de Academia' })
    expect(within(choice.closest('li') as HTMLElement).getAllByRole('button')).toEqual([choice])

    const trigger = await menuTrigger('Academia')
    expect(trigger).toHaveTextContent('Mais ações')
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    const panel = screen.getByRole('region', { name: 'Ocorrências de Academia' })
    expect(within(panel).getByRole('button', { name: 'Editar' })).toBeInTheDocument()
    for (const name of ['Pausar Academia', 'Editar Academia', 'Excluir Academia']) {
      expect(within(panel).queryByRole('button', { name })).not.toBeInTheDocument()
    }
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('abre o menu com itens de texto e foco no primeiro', async () => {
    mockApi()
    renderPage()
    const trigger = await menuTrigger('Academia')
    await userEvent.click(trigger)

    const menu = screen.getByRole('menu', { name: 'Ações de Academia' })
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const items = within(menu).getAllByRole('menuitem')
    expect(items.map((item) => item.textContent)).toEqual(['Pausar', 'Excluir'])
    expect(items[0]).toHaveFocus()
  })

  it('oferece Retomar quando o recorrente está pausado', async () => {
    mockApi([{ ...ACADEMIA, active: false }])
    renderPage()
    await userEvent.click(await menuTrigger('Academia'))

    expect(screen.getByRole('menuitem', { name: 'Retomar' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Pausar' })).not.toBeInTheDocument()
  })

  it('anda entre os itens com as setas, Home e End, sem sair do menu', async () => {
    mockApi()
    renderPage()
    await userEvent.click(await menuTrigger('Academia'))
    const [pause, remove] = screen.getAllByRole('menuitem')

    await userEvent.keyboard('{ArrowDown}')
    expect(remove).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(pause).toHaveFocus()
    await userEvent.keyboard('{ArrowUp}')
    expect(remove).toHaveFocus()
    await userEvent.keyboard('{Home}')
    expect(pause).toHaveFocus()
    await userEvent.keyboard('{End}')
    expect(remove).toHaveFocus()
  })

  it('fecha com Escape e devolve o foco ao botão', async () => {
    mockApi()
    renderPage()
    const trigger = await menuTrigger('Academia')
    await userEvent.click(trigger)
    await userEvent.keyboard('{Escape}')

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(trigger).toHaveFocus()
  })

  it('fecha ao clicar fora, sem tirar o foco de onde a pessoa clicou', async () => {
    mockApi()
    renderPage()
    await userEvent.click(await menuTrigger('Academia'))
    expect(screen.getByRole('menu')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('heading', { name: 'Recorrentes' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('só deixa um menu aberto por vez', async () => {
    mockApi()
    renderPage()
    await userEvent.click(await menuTrigger('Academia'))
    await userEvent.click(await menuTrigger('Streaming'))

    expect(screen.getAllByRole('menu')).toHaveLength(1)
    expect(screen.getByRole('menu', { name: 'Ações de Streaming' })).toBeInTheDocument()
  })

  it('escolhe pelo teclado sem mover o foco, e o painel vem depois da lista', async () => {
    mockApi()
    renderPage()
    const choice = await screen.findByRole('button', { name: 'Ocorrências de Academia' })
    choice.focus()
    await userEvent.keyboard('{Enter}')

    const panel = screen.getByRole('region', { name: 'Ocorrências de Academia' })
    expect(choice).toHaveFocus()
    expect(choice).toHaveAttribute('aria-current', 'true')
    const list = screen.getByRole('region', { name: 'Recorrentes cadastrados' })
    expect(list.compareDocumentPosition(panel)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    // The other row is next, then the panel's first control.
    await userEvent.tab()
    await userEvent.tab()
    expect(
      within(panel).getByRole('button', { name: 'Voltar aos próximos 2 meses' }),
    ).toHaveFocus()
  })

  it('volta aos próximos 2 meses e devolve o foco à linha', async () => {
    mockApi()
    renderPage()
    const panel = await choose('Academia')
    expect(screen.queryByRole('complementary', { name: 'Próximos vencimentos' })).toBeNull()
    await userEvent.click(
      within(panel).getByRole('button', { name: 'Voltar aos próximos 2 meses' }),
    )

    expect(screen.getByRole('complementary', { name: 'Próximos vencimentos' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Ocorrências de Academia' })).toHaveFocus()
  })

  it('funciona só com o teclado: Enter em Editar abre o formulário', async () => {
    mockApi()
    renderPage()
    const panel = await choose('Academia')
    within(panel).getByRole('button', { name: 'Editar' }).focus()
    await userEvent.keyboard('{Enter}')

    expect(await screen.findByRole('dialog', { name: 'Editar recorrente' })).toBeInTheDocument()
  })

  it('funciona só com o teclado: Enter abre o menu, seta desce, Enter escolhe Excluir', async () => {
    mockApi()
    renderPage()
    const trigger = await menuTrigger('Academia')
    trigger.focus()
    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard('{ArrowDown}')
    await userEvent.keyboard('{Enter}')

    expect(await screen.findByRole('dialog', { name: 'Excluir recorrente' })).toBeInTheDocument()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('abre o menu com a seta para baixo estando no botão', async () => {
    mockApi()
    renderPage()
    const trigger = await menuTrigger('Academia')
    trigger.focus()
    await userEvent.keyboard('{ArrowDown}')

    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.getAllByRole('menuitem')[0]).toHaveFocus()
  })

  it('Pausar chama a API, fecha o menu e devolve o foco ao botão', async () => {
    const fetchMock = mockApi()
    renderPage()
    const trigger = await menuTrigger('Academia')
    await userEvent.click(trigger)
    await userEvent.click(screen.getByRole('menuitem', { name: 'Pausar' }))

    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.filter(([url, init]) => {
          return init?.method === 'POST' && String(url).endsWith('/commitments/5/pause')
        }),
      ).toHaveLength(1),
    )
    expect(trigger).toHaveFocus()
  })

  it('Excluir é o último item, separado e com a ação destrutiva marcada', async () => {
    mockApi()
    renderPage()
    await userEvent.click(await menuTrigger('Academia'))
    const remove = screen.getByRole('menuitem', { name: 'Excluir' })

    expect(remove).toHaveClass('action-menu-item-danger')
    await userEvent.click(remove)
    expect(await screen.findByRole('dialog', { name: 'Excluir recorrente' })).toBeInTheDocument()
  })

  it('escolher a linha mostra as ocorrências no painel, sem abrir diálogo', async () => {
    mockApi()
    renderPage()
    const panel = await choose('Academia')

    expect(
      await within(panel).findByText('Nenhuma ocorrência nesta janela de seis meses.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('linha do recorrente', () => {
  it('diz o destino em texto discreto, sem selo colorido', async () => {
    mockApi()
    renderPage()
    const panel = await choose('Academia')
    const destination = within(panel).getByText(`Lançamento em conta · ${LONG_ACCOUNT}`)

    expect(destination.className).not.toMatch(/badge/)
    expect(panel.querySelector('.badge-info')).toBeNull()
    // The category stays neutral; nothing here carries the info hue.
    expect(within(panel).getByText('Saúde')).toHaveClass('badge-neutral')
  })

  it('mantém o selo Automático só quando o recorrente é automático', async () => {
    mockApi([ACADEMIA, { ...STREAMING, executionMode: 'AUTOMATIC' }])
    renderPage()
    const first = (await screen.findByRole('button', { name: 'Ocorrências de Academia' })).closest(
      'li',
    ) as HTMLElement
    const second = screen.getByRole('button', { name: 'Ocorrências de Streaming' }).closest(
      'li',
    ) as HTMLElement

    expect(within(first).queryByText('Automático')).not.toBeInTheDocument()
    expect(within(second).getByText('Automático')).toHaveClass('badge-positive')
  })
})

describe('Próximos 2 meses agrupado', () => {
  async function panel() {
    mockApi()
    renderPage()
    return within(await screen.findByRole('complementary', { name: 'Próximos vencimentos' }))
  }

  it('tem um título por mês, com o primeiro aberto e o seguinte fechado', async () => {
    const aside = await panel()
    const december = await aside.findByRole('group', { name: /dezembro de 2026/ })
    const january = aside.getByRole('group', { name: /janeiro de 2027/ })

    expect(december).toHaveAttribute('open')
    expect(january).not.toHaveAttribute('open')
    expect(aside.getByRole('heading', { name: /dezembro de 2026/ })).toBeInTheDocument()
  })

  it('resume o item repetido em uma linha: nome, quantidade de datas e a próxima', async () => {
    const aside = await panel()
    const december = await aside.findByRole('group', { name: /dezembro de 2026/ })

    expect(within(december).getAllByText('Faxina semanal')).toHaveLength(1)
    const summary = within(december).getByText('Faxina semanal').closest('summary') as HTMLElement
    expect(summary).toHaveTextContent('3 datas')
    expect(summary).toHaveTextContent('próxima 14/12/2026')
    expect(summary.closest('details')).not.toHaveAttribute('open')
    // A single occurrence stays a plain line, not a disclosure.
    expect(within(december).getByText('Academia').closest('summary')).toBeNull()
  })

  it('abre as datas do item repetido sob demanda', async () => {
    const aside = await panel()
    const december = await aside.findByRole('group', { name: /dezembro de 2026/ })
    const summary = within(december).getByText('Faxina semanal').closest('summary') as HTMLElement
    await userEvent.click(summary)

    const group = summary.closest('details') as HTMLElement
    expect(group).toHaveAttribute('open')
    const dates = within(group).getAllByRole('listitem')
    expect(dates.map((item) => item.textContent)).toEqual([
      expect.stringContaining('14/12/2026'),
      expect.stringContaining('21/12/2026'),
      expect.stringContaining('28/12/2026'),
    ])
  })

  it('mantém o valor de cada data com a moeda e não soma nada por grupo', async () => {
    const aside = await panel()
    const december = await aside.findByRole('group', { name: /dezembro de 2026/ })
    const summary = within(december).getByText('Faxina semanal').closest('summary') as HTMLElement

    // R$ 150,00 each; three of them would be R$ 450,00, which must not show up.
    expect(summary.textContent?.replace(/\s/g, ' ')).toMatch(/R\$\s150,00/)
    expect(aside.queryByText(/450,00/)).not.toBeInTheDocument()
  })
})
