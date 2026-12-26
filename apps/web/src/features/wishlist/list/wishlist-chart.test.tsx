import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { act } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { screen, within } from '../../../test/screen'
import type { WishlistItemSummary } from '../types'
import WishlistPage from '../WishlistPage'
import { priceMark } from './placement'

/**
 * The comparison chart: which wishes can be bought now, and how far the others
 * are. The verdict is the API's; the drawing only places marks.
 */

function item(id: number, name: string, overrides: Partial<WishlistItemSummary>): WishlistItemSummary {
  return {
    id,
    name,
    notes: null,
    category: null,
    currency: 'BRL',
    referencePrice: null,
    targetPrice: null,
    priority: 'MEDIUM',
    desiredDate: null,
    status: 'MONITORING',
    optionCount: 0,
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

function observed(price: number, target: number, targetReached: boolean): Partial<WishlistItemSummary> {
  return {
    latestObservedPrice: price,
    latestObservedOn: '2026-03-14',
    priceObservationCount: 1,
    targetPrice: target,
    targetReached,
  }
}

const FAR = item(1, 'Bicicleta', observed(4150, 1500, false))
const REACHED = item(2, 'Fone', observed(439.9, 450, true))
const JUST_ABOVE = item(3, 'Tenis', observed(399.9, 380, false))
const NO_TARGET = item(4, 'Livro', { latestObservedPrice: 89.9, latestObservedOn: '2026-03-14' })
const NO_PRICE = item(5, 'Presente', { targetPrice: 600 })
const ONLY_OPTION = item(6, 'Cafeteira', { bestNominalCost: 349.9, optionCount: 1, targetPrice: 300 })
const BOUGHT = item(7, 'Camera', { ...observed(2750, 2800, true), status: 'PURCHASED' })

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
  return link.closest('li') as HTMLElement
}

const scale = (element: HTMLElement) => element.querySelector('.wl-scale')

/** The item names in the order the page lists them. */
const order = () =>
  screen.getAllByRole('listitem').map((li) => within(li).getByRole('link').textContent)

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('wishlist chart — order and groups', () => {
  it('reads reached first, then the nearest to the line, then no comparison, then bought', async () => {
    renderList([BOUGHT, NO_TARGET, FAR, NO_PRICE, ONLY_OPTION, JUST_ABOVE, REACHED])
    await row('Fone')
    expect(order()).toEqual(['Fone', 'Tenis', 'Cafeteira', 'Bicicleta', 'Livro', 'Presente', 'Camera'])
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Alvo atingido, falta comprar 1',
      'Do mais perto ao mais longe do alvo 3',
      'Sem preço ou sem alvo 2',
      'Comprados e arquivados 1',
    ])
  })

  it('counts a bought item among the reached targets and keeps it out of those still to buy', async () => {
    renderList([BOUGHT, REACHED])
    await row('Fone')
    const strip = screen.getByRole('region', { name: 'Resumo da lista' })
    const cell = within(strip).getByText('Com alvo atingido').closest('div') as HTMLElement
    expect(within(cell).getByText('2')).toBeInTheDocument()
    expect(
      screen.getByRole('heading', { name: 'Alvo atingido, falta comprar 1' }),
    ).toBeInTheDocument()
  })
})

describe('wishlist chart — the scale explains itself where it is read', () => {
  it('names the far end of the scale once, beside the two sides of the line', async () => {
    renderList([REACHED, JUST_ABOVE, FAR])
    await row('Fone')
    expect(screen.getAllByText('Dobro do alvo')).toHaveLength(1)
    expect(screen.getByText('Acima do alvo')).toBeInTheDocument()
    expect(screen.getByText('Abaixo do alvo')).toBeInTheDocument()
  })

  it('says on the row, outside the drawing, that a price is more than twice the target', async () => {
    renderList([FAR, JUST_ABOVE, item(9, 'Dobro', observed(200, 100, false))])
    const words = within(await row('Bicicleta')).getByText('Mais que o dobro do alvo')
    expect(words.closest('[aria-hidden="true"]')).toBeNull()
    for (const name of ['Tenis', 'Dobro']) {
      expect(within(await row(name)).queryByText('Mais que o dobro do alvo')).not.toBeInTheDocument()
    }
  })

  it('says on an option-only row that no price was observed, so there is no verdict yet', async () => {
    renderList([ONLY_OPTION, JUST_ABOVE, NO_PRICE])
    const words = within(await row('Cafeteira')).getByText(
      'Sem preço observado: ainda sem veredito',
    )
    expect(words.closest('[aria-hidden="true"]')).toBeNull()
    for (const name of ['Tenis', 'Presente']) {
      expect(within(await row(name)).queryByText(/Sem preço observado/)).not.toBeInTheDocument()
    }
  })

  it('says no price was observed on an option-only row without a target, and no verdict', async () => {
    renderList([item(9, 'Mesa', { bestNominalCost: 80, optionCount: 1 })])
    const mesa = await row('Mesa')
    expect(within(mesa).getByText('Sem preço observado')).toBeInTheDocument()
    expect(within(mesa).queryByText(/veredito/)).not.toBeInTheDocument()
    expect(scale(mesa)).toBeNull()
  })

  it('gives every row the same sign that it opens, out of the reading order', async () => {
    renderList([REACHED, NO_TARGET, NO_PRICE, BOUGHT])
    await row('Fone')
    for (const li of screen.getAllByRole('listitem')) {
      const signs = li.querySelectorAll(':scope > svg.wl-open')
      expect(signs).toHaveLength(1)
      expect(signs[0]).toHaveAttribute('aria-hidden', 'true')
      expect(li.lastElementChild).toBe(signs[0])
    }
  })
})

describe('wishlist chart — what each row draws and says', () => {
  it('draws a reached price before the line and says so', async () => {
    renderList([REACHED])
    const fone = await row('Fone')
    expect(scale(fone)).toHaveAttribute('data-mark', 'reached')
    expect(scale(fone)).toHaveAttribute('data-side', 'before')
    expect(scale(fone)).toHaveAttribute('aria-hidden', 'true')
    expect(within(fone).getByText('Alvo atingido')).toBeInTheDocument()
  })

  it('draws a price just above the target past the line', async () => {
    renderList([JUST_ABOVE])
    const tenis = await row('Tenis')
    expect(scale(tenis)).toHaveAttribute('data-mark', 'above')
    expect(scale(tenis)).toHaveAttribute('data-side', 'past')
    expect(scale(tenis)).not.toHaveAttribute('data-beyond')
    expect(within(tenis).getByText('Alvo não atingido')).toBeInTheDocument()
  })

  it('rests a price over twice the target at the end of the scale, with a sign', async () => {
    renderList([FAR])
    const bike = await row('Bicicleta')
    expect(scale(bike)).toHaveAttribute('data-beyond', 'true')
    expect((scale(bike) as HTMLElement).style.getPropertyValue('--wl-position')).toBe('100%')
    expect(screen.getByText('Mais que o dobro do alvo: segue além da escala')).toBeInTheDocument()
  })

  it('never prints the share of the target', async () => {
    const { container } = renderList([REACHED, JUST_ABOVE, FAR])
    await row('Fone')
    expect(container.textContent).not.toContain('%')
  })

  it('takes the verdict from the API, never from where the price falls', async () => {
    // Not a shape the API produces: the page must still say what the API said.
    renderList([item(9, 'Cabo', observed(80, 100, false))])
    const cabo = await row('Cabo')
    expect(scale(cabo)).toHaveAttribute('data-mark', 'above')
    expect(within(cabo).getByText('Alvo não atingido')).toBeInTheDocument()
  })

  it.each([
    ['without a target', NO_TARGET, 'Sem alvo'],
    ['without a price', NO_PRICE, 'Sem opções ainda'],
  ])('draws no mark for an item %s and says why', async (_case, wish, words) => {
    renderList([wish])
    const element = await row(wish.name)
    expect(scale(element)).toBeNull()
    expect(within(element).getByText(words)).toBeInTheDocument()
  })

  it('draws an option price differently from an observed one, with no verdict', async () => {
    renderList([ONLY_OPTION])
    const coffee = await row('Cafeteira')
    expect(scale(coffee)).toHaveAttribute('data-mark', 'option')
    expect(within(coffee).getByText('Melhor opção atual')).toBeInTheDocument()
    expect(within(coffee).queryByText(/Alvo (não )?atingido/)).not.toBeInTheDocument()
    expect(screen.getByText('Melhor opção, sem veredito')).toBeInTheDocument()
  })

  it('keeps an option under the target out of the reached group', async () => {
    renderList([item(9, 'Mouse', { bestNominalCost: 80, optionCount: 1, targetPrice: 100 })])
    await row('Mouse')
    expect(screen.queryByRole('heading', { name: /falta comprar/ })).not.toBeInTheDocument()
  })

  it('gives an observed price with no verdict yet neither verdict', () => {
    expect(priceMark(item(9, 'Cabo', { latestObservedPrice: 80, targetPrice: 100 }))).toEqual({
      kind: 'pending',
      share: 0.8,
    })
  })

  it('compares each of three currencies with its own target', async () => {
    renderList([
      item(1, 'Notebook', { ...observed(1150, 1000, false), currency: 'USD' }),
      item(2, 'Relogio', { ...observed(318, 320, true), currency: 'EUR' }),
      item(3, 'Lente', { ...observed(104500, 90000, false), currency: 'JPY' }),
    ])
    await row('Relogio')
    expect(order()).toEqual(['Relogio', 'Notebook', 'Lente'])
    expect(within(await row('Notebook')).getByText('US$ 1.150,00')).toBeInTheDocument()
    expect(within(await row('Relogio')).getByText('€ 318,00')).toBeInTheDocument()
    expect((await row('Lente')).textContent).toMatch(/JP¥\s104\.500/)
    expect(scale(await row('Lente'))).toHaveAttribute('data-side', 'past')
  })
})

describe('wishlist chart — the filter acts on the chart', () => {
  it('leaves no group and no legend when the filter has no result', async () => {
    const { client, container } = renderList([REACHED, { ...JUST_ABOVE, status: 'PLANNING' }])
    await row('Fone')
    fireEvent.click(screen.getByRole('button', { name: /^Planejando/ }))
    expect(order()).toEqual(['Tenis'])
    expect(screen.queryByRole('heading', { name: /falta comprar/ })).not.toBeInTheDocument()

    await act(async () => {
      client.setQueryData(['wishlist'], [REACHED])
    })
    expect(await screen.findByText('Nenhum item com o status “Planejando”.')).toBeInTheDocument()
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument()
    expect(container.querySelector('.wl-legend')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('Mostrando 0 de 1 item')
  })
})
