import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '../../test/screen'
import type { WishlistItemSummary } from './types'
import WishlistPage from './WishlistPage'

/**
 * The list page after the D4 round-1 review: each row shows the current price
 * once (not three times), the status counts are filters, the empty state has a
 * single "Novo item" and the figures above the list are counts only.
 */

function summary(overrides: Partial<WishlistItemSummary>): WishlistItemSummary {
  return {
    id: 1,
    name: 'Item',
    notes: null,
    category: null,
    currency: 'BRL',
    referencePrice: null,
    targetPrice: null,
    priority: 'MEDIUM',
    desiredDate: null,
    status: 'PLANNING',
    optionCount: 1,
    bestNominalCost: null,
    priceObservationCount: 0,
    latestObservedPrice: null,
    latestObservedOn: null,
    historicalMinimum: null,
    targetReached: null,
    version: 0,
    ...overrides,
  }
}

const NOTEBOOK = summary({
  id: 1,
  name: 'Notebook',
  status: 'MONITORING',
  priority: 'HIGH',
  bestNominalCost: 4800,
  latestObservedPrice: 4900,
  latestObservedOn: '2026-03-14',
  historicalMinimum: 4700,
  targetPrice: 4500,
  targetReached: false,
})
const FONE = summary({
  id: 2,
  name: 'Fone',
  status: 'READY_TO_BUY',
  priority: 'LOW',
  bestNominalCost: 450,
  // The API only sets targetReached when there is an observation to compare.
  latestObservedPrice: 460,
  latestObservedOn: '2026-03-20',
  targetPrice: 480,
  targetReached: true,
})
const TABLET = summary({ id: 3, name: 'Tablet', status: 'PLANNING', priority: 'ESSENTIAL' })

function renderList(items: WishlistItemSummary[]) {
  vi.stubGlobal(
    'fetch',
    vi.fn(
      async () =>
        new Response(JSON.stringify(items), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    ),
  )
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WishlistPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, client }
}

async function row(name: string) {
  const link = await screen.findByRole('link', { name })
  return within(link.closest('li') as HTMLElement)
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('wishlist list — one current price per row', () => {
  it('shows the last observed price once and the target beside it, without the repeated figures', async () => {
    renderList([NOTEBOOK])
    const view = await row('Notebook')
    expect(view.getAllByText('R$ 4.900,00')).toHaveLength(1)
    expect(view.getByText('Observado em 14/03/2026')).toBeInTheDocument()
    expect(view.getByText('Preço alvo')).toBeInTheDocument()
    expect(view.getByText('R$ 4.500,00')).toBeInTheDocument()
    expect(view.queryByText('R$ 4.800,00')).not.toBeInTheDocument()
    expect(view.queryByText('R$ 4.700,00')).not.toBeInTheDocument()
    expect(view.queryByText('Melhor opção atual')).not.toBeInTheDocument()
    expect(view.queryByText(/Último preço observado/)).not.toBeInTheDocument()
    expect(view.queryByText(/Menor preço registrado/)).not.toBeInTheDocument()
  })

  it('leads with the observed price, not the cheaper best option, beside "Alvo não atingido"', async () => {
    // The flag is computed on the observed price: 1150 > 900. Showing 800 beside it
    // would read as a target met that the flag says is not.
    renderList([
      summary({
        name: 'Monitor',
        bestNominalCost: 800,
        latestObservedPrice: 1150,
        latestObservedOn: '2026-04-02',
        priceObservationCount: 2,
        targetPrice: 900,
        targetReached: false,
      }),
    ])
    const view = await row('Monitor')
    expect(view.getByText('R$ 1.150,00')).toBeInTheDocument()
    expect(view.getByText('Observado em 02/04/2026')).toBeInTheDocument()
    expect(view.getByText('Alvo não atingido')).toBeInTheDocument()
    expect(view.queryByText('R$ 800,00')).not.toBeInTheDocument()
    expect(view.queryByText('Melhor opção atual')).not.toBeInTheDocument()
  })

  it('leads with the observed price beside "Alvo atingido" when it is at or under the target', async () => {
    renderList([
      summary({
        name: 'Teclado',
        bestNominalCost: 1200,
        latestObservedPrice: 850,
        latestObservedOn: '2026-04-02',
        priceObservationCount: 1,
        targetPrice: 900,
        targetReached: true,
      }),
    ])
    const view = await row('Teclado')
    expect(view.getByText('R$ 850,00')).toBeInTheDocument()
    expect(view.getByText('Alvo atingido')).toBeInTheDocument()
    expect(view.queryByText('R$ 1.200,00')).not.toBeInTheDocument()
    expect(view.queryByText('Melhor opção atual')).not.toBeInTheDocument()
  })

  it('without an observation, shows the best option and no target state at all', async () => {
    renderList([
      summary({
        name: 'Mouse',
        bestNominalCost: 800,
        latestObservedPrice: null,
        latestObservedOn: null,
        targetPrice: 900,
        targetReached: null,
      }),
    ])
    const view = await row('Mouse')
    expect(view.getByText('Melhor opção atual')).toBeInTheDocument()
    expect(view.getAllByText('R$ 800,00')).toHaveLength(1)
    expect(view.getByText('R$ 900,00')).toBeInTheDocument()
    expect(view.queryByText(/Alvo atingido/)).not.toBeInTheDocument()
    expect(view.queryByText(/Alvo não atingido/)).not.toBeInTheDocument()
    expect(view.queryByText(/Observado em/)).not.toBeInTheDocument()
  })

  it('never pairs a best option with a target flag, even if the payload carries one', async () => {
    // Not a shape the API produces; the row must not trust the flag without the
    // observation it was computed on.
    renderList([
      summary({ name: 'Cabo', bestNominalCost: 800, targetPrice: 900, targetReached: false }),
    ])
    const view = await row('Cabo')
    expect(view.getByText('Melhor opção atual')).toBeInTheDocument()
    expect(view.queryByText(/Alvo (não )?atingido/)).not.toBeInTheDocument()
  })

  it('says it is an observed price without a date when the date is missing', async () => {
    renderList([summary({ name: 'Sem data', latestObservedPrice: 700, latestObservedOn: null })])
    const view = await row('Sem data')
    expect(view.getByText('Preço observado')).toBeInTheDocument()
    expect(view.getByText('R$ 700,00')).toBeInTheDocument()
  })

  it('falls back to the best option, and says so, when there is no observation', async () => {
    renderList([
      summary({ ...NOTEBOOK, latestObservedPrice: null, latestObservedOn: null, targetReached: null }),
    ])
    const view = await row('Notebook')
    expect(view.getAllByText('R$ 4.800,00')).toHaveLength(1)
    expect(view.getByText('Melhor opção atual')).toBeInTheDocument()
    expect(view.queryByText(/Observado em/)).not.toBeInTheDocument()
  })

  it('says what is missing when there is neither a best option nor an observation', async () => {
    renderList([summary({ id: 9, name: 'Sem nada', optionCount: 0 })])
    const view = await row('Sem nada')
    expect(view.getByText('Sem opções ainda')).toBeInTheDocument()
    expect(view.getByText('Nenhuma opção de compra')).toBeInTheDocument()
  })

  it('states the target from the API flag only, and shows no gap', async () => {
    renderList([NOTEBOOK, FONE])
    const notebook = await row('Notebook')
    const fone = await row('Fone')
    expect(fone.getByText('Alvo atingido')).toBeInTheDocument()
    expect(notebook.queryByText('Alvo atingido')).not.toBeInTheDocument()
    expect(notebook.getByText('Alvo não atingido')).toBeInTheDocument()
    // 4800 − 4500 would be a gap computed in the browser.
    expect(notebook.queryByText(/300/)).not.toBeInTheDocument()
  })

  it('marks priority with text, so HIGH and LOW do not differ by colour alone', async () => {
    renderList([NOTEBOOK, FONE, TABLET])
    expect((await row('Notebook')).getByText('Prioridade alta')).toBeInTheDocument()
    expect((await row('Fone')).getByText('Prioridade baixa')).toBeInTheDocument()
    expect((await row('Tablet')).getByText('Prioridade essencial')).toBeInTheDocument()
  })

  it('keeps each phrase of the meta line whole', async () => {
    renderList([NOTEBOOK])
    const view = await row('Notebook')
    expect(view.getByText(/^1 opção de compra/).className).toContain('wishlist-phrase')
  })
})

describe('wishlist list — status filter chips', () => {
  it('filters the loaded rows by status, marks the chip with aria-pressed and resets', async () => {
    renderList([NOTEBOOK, FONE, TABLET])
    await screen.findByRole('link', { name: 'Notebook' })

    const filter = screen.getByRole('group', { name: 'Filtrar por status' })
    const todos = within(filter).getByRole('button', { name: /^Todos/ })
    const monitorando = within(filter).getByRole('button', { name: /^Monitorando/ })
    expect(todos).toHaveAttribute('aria-pressed', 'true')
    expect(monitorando).toHaveAttribute('aria-pressed', 'false')

    fireEvent.click(monitorando)
    expect(monitorando).toHaveAttribute('aria-pressed', 'true')
    expect(todos).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getByRole('link', { name: 'Notebook' })).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Fone' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Tablet' })).not.toBeInTheDocument()

    fireEvent.click(todos)
    expect(todos).toHaveAttribute('aria-pressed', 'true')
    expect(monitorando).toHaveAttribute('aria-pressed', 'false')
    expect(screen.getAllByRole('link', { name: /Notebook|Fone|Tablet/ })).toHaveLength(3)
  })

  it('has one chip per status that has items, each with its count in its name', async () => {
    renderList([NOTEBOOK, FONE, TABLET])
    await screen.findByRole('link', { name: 'Notebook' })
    const filter = screen.getByRole('group', { name: 'Filtrar por status' })
    expect(within(filter).getByRole('button', { name: 'Todos 3' })).toBeInTheDocument()
    expect(within(filter).getByRole('button', { name: 'Monitorando 1' })).toBeInTheDocument()
    expect(within(filter).getByRole('button', { name: 'Pronto para comprar 1' })).toBeInTheDocument()
    expect(within(filter).getByRole('button', { name: 'Planejando 1' })).toBeInTheDocument()
    expect(within(filter).queryByRole('button', { name: /^Comprado/ })).not.toBeInTheDocument()
  })

  it('says in a polite live region how many items show', async () => {
    renderList([NOTEBOOK, FONE, TABLET])
    await screen.findByRole('link', { name: 'Notebook' })
    const live = screen.getByRole('status')
    expect(live).toHaveAttribute('aria-live', 'polite')
    expect(live).toHaveTextContent('3 itens')

    fireEvent.click(screen.getByRole('button', { name: /^Pronto para comprar/ }))
    expect(live).toHaveTextContent('Mostrando 1 de 3 itens')
  })

  it('offers "Limpar filtro" when the chosen status no longer has items', async () => {
    const { client } = renderList([NOTEBOOK, FONE])
    await screen.findByRole('link', { name: 'Notebook' })
    fireEvent.click(screen.getByRole('button', { name: /^Pronto para comprar/ }))
    expect(screen.queryByRole('link', { name: 'Notebook' })).not.toBeInTheDocument()

    // The server answers with a list in which nothing is ready to buy any more.
    await act(async () => {
      client.setQueryData(['wishlist'], [NOTEBOOK])
    })
    expect(await screen.findByText(/Nenhum item com o status/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Pronto para comprar/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )

    fireEvent.click(screen.getByRole('button', { name: 'Limpar filtro' }))
    expect(screen.getByRole('link', { name: 'Notebook' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Todos/ })).toHaveAttribute('aria-pressed', 'true')
  })
})

describe('wishlist list — counts above the list', () => {
  it('counts items and items whose target was reached, from the loaded data only', async () => {
    renderList([NOTEBOOK, FONE, TABLET])
    await screen.findByRole('link', { name: 'Notebook' })
    const strip = screen.getByRole('region', { name: 'Resumo da lista' })
    const cell = (label: string) => within(strip).getByText(label).closest('div') as HTMLElement
    expect(within(cell('Itens')).getByText('3')).toBeInTheDocument()
    expect(within(cell('Com alvo atingido')).getByText('1')).toBeInTheDocument()
    expect(within(cell('Prontos para comprar')).getByText('1')).toBeInTheDocument()
    expect(strip.textContent).not.toMatch(/R\$/)
  })
})

describe('wishlist list — one primary action', () => {
  it('has exactly one "Novo item" button when the list is empty', async () => {
    renderList([])
    await screen.findByText('Sua lista de desejos está vazia')
    expect(screen.getAllByRole('button', { name: 'Novo item' })).toHaveLength(1)
    // ...and it is the one in the empty state, not in the page header.
    const empty = screen.getByText('Sua lista de desejos está vazia').closest('.state-box')
    expect(within(empty as HTMLElement).getByRole('button', { name: 'Novo item' })).toBeInTheDocument()
  })

  it('keeps the header action when the list has items', async () => {
    renderList([NOTEBOOK])
    await screen.findByRole('link', { name: 'Notebook' })
    expect(screen.getAllByRole('button', { name: 'Novo item' })).toHaveLength(1)
  })
})
