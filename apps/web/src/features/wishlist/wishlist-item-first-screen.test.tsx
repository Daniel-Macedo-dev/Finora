/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PriceHistorySummary, PurchaseOption, WishlistItemDetail } from './types'
import WishlistItemPage from './WishlistItemPage'

/**
 * The first screen of an item: the title, one sentence of verdict under it (the
 * best option and where the target stands), a badge on that option's row, and the
 * four section links with the current one marked.
 */

// The children are not under test and fetch on their own.
// It still owns the anchor of its section.
vi.mock('./price-history/PriceHistorySection', () => ({
  default: () => <section id="historico-de-precos" aria-label="Histórico de preços" />,
}))
vi.mock('./price-history/LocalPriceHistory', () => ({ default: () => null }))
vi.mock('./price-history/CaptureOptionPriceDialog', () => ({ default: () => null }))
vi.mock('./ExecutePurchaseDialog', () => ({ default: () => null }))
vi.mock('./AnalysisPanel', () => ({ default: () => null }))

const CASH: PurchaseOption = {
  id: 11, merchant: 'Loja à vista', kind: 'CASH', basePrice: 1000, shipping: 50, fees: 20,
  nominalCost: 1070, installmentCount: null, installmentAmount: null, creditCardId: null,
  creditCardName: null, notes: null, version: 1,
}

const INSTALLMENT: PurchaseOption = {
  ...CASH, id: 12, merchant: 'Loja parcelada', kind: 'INSTALLMENT', basePrice: 1200, shipping: 30,
  fees: 15, nominalCost: 1245, installmentCount: 10, installmentAmount: 120,
}

function item(overrides: Partial<WishlistItemDetail> = {}): WishlistItemDetail {
  return {
    id: 7, name: 'Camera sintética', notes: null, category: null, currency: 'BRL',
    referencePrice: 1500, targetPrice: 1000, priority: 'HIGH', desiredDate: null,
    status: 'PLANNING', options: [CASH, INSTALLMENT], version: 2, ...overrides,
  }
}

function summary(overrides: Partial<PriceHistorySummary> = {}): PriceHistorySummary {
  return {
    observationCount: 3, seriesCount: 1, firstObservedOn: null, lastObservedOn: null,
    bestCurrentOptionCost: 1070, latestObservedBestCost: 1070, previousComparableCost: null,
    absoluteChange: null, percentageChange: null, historicalMinimum: 1070, historicalMaximum: 1245,
    historicalAverage: 1150, targetPrice: 1000, distanceToTarget: 70,
    distanceToTargetPercentage: 7, targetReached: false, latestMerchant: 'Loja à vista',
    latestPaymentKind: 'CASH', latestSeriesKey: 'OPTION:11', daysSinceLatestObservation: 1,
    ...overrides,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

/**
 * `delayMs` holds every answer back, as a real network does: the page is first drawn
 * as a loading state and the sections only exist once the answer arrives.
 */
function renderPage(detail: WishlistItemDetail, history: PriceHistorySummary | null, delayMs = 0) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (delayMs > 0) await new Promise((resolve) => setTimeout(resolve, delayMs))
    const url = String(input)
    if (url.endsWith('/price-history-summary')) {
      return history ? json(history) : json({ title: 'Indisponível' }, 503)
    }
    if (url.endsWith('/wishlist/7')) return json(detail)
    return json({})
  }))
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/wishlist/7']}>
        <Routes>
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

/** The verdict under the title; waits for it, since the summary is a second request. */
async function verdict(): Promise<HTMLElement> {
  const element = (await screen.findByText(/Melhor opção:/)).closest('.wishlist-verdict')
  if (!element) throw new Error('no verdict line')
  return element as HTMLElement
}

describe('the verdict under the title', () => {
  it('names the best option with its cost and says how far the target is', async () => {
    renderPage(item(), summary())
    const line = await verdict()
    expect(line).toHaveTextContent('Melhor opção: Loja à vista, R$ 1.070,00.')
    expect(line).toHaveTextContent(
      'Último preço observado R$ 1.070,00 · faltam R$ 70,00 para o alvo.',
    )
  })

  it('gives the best option and the observed price their own labels, the distance beside the observed one', async () => {
    // The server measured the 290 against the observed 4.590, not against the best option.
    renderPage(
      item({ targetPrice: 4300 }),
      summary({
        bestCurrentOptionCost: 1245, latestObservedBestCost: 4590, targetPrice: 4300,
        distanceToTarget: 290, targetReached: false,
      }),
    )
    const line = await verdict()
    const best = within(line).getByText(/Melhor opção:/).closest('p') as HTMLElement
    const target = within(line).getByText(/Último preço observado/).closest('p') as HTMLElement
    expect(best).not.toBe(target)
    expect(best).toHaveTextContent('Melhor opção: Loja parcelada, R$ 1.245,00.')
    expect(best).not.toHaveTextContent(/faltam/i)
    expect(target).toHaveTextContent('Último preço observado R$ 4.590,00 · faltam R$ 290,00 para o alvo.')
    expect(target).not.toHaveTextContent('1.245,00')
  })

  it('names the basis when nothing was observed yet', async () => {
    renderPage(item(), summary({ latestObservedBestCost: null, distanceToTarget: 70 }))
    const line = await verdict()
    expect(line).toHaveTextContent('Faltam R$ 70,00 para o alvo · com base na melhor opção atual.')
    expect(line).not.toHaveTextContent('Último preço observado')
  })

  it('says the target was reached, in words and not only in colour', async () => {
    renderPage(item(), summary({ targetReached: true, distanceToTarget: -70 }))
    const line = await verdict()
    expect(line).toHaveTextContent('Preço alvo atingido.')
    expect(line).not.toHaveTextContent(/faltam/i)
  })

  it('says nothing about the target when the item has none', async () => {
    renderPage(
      item({ targetPrice: null }),
      summary({ targetPrice: null, targetReached: null, distanceToTarget: null }),
    )
    const line = await verdict()
    expect(line).toHaveTextContent('Melhor opção: Loja à vista, R$ 1.070,00.')
    expect(line).not.toHaveTextContent(/alvo/i)
  })

  it('sits under the title and before the section links', async () => {
    renderPage(item(), summary())
    const line = await verdict()
    const title = screen.getByRole('heading', { level: 1, name: 'Camera sintética' })
    const links = screen.getByRole('navigation', { name: 'Seções do item' })
    expect(title.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(line.compareDocumentPosition(links) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('is not drawn while the summary is unavailable', async () => {
    renderPage(item(), null)
    await screen.findByRole('heading', { level: 1, name: 'Camera sintética' })
    await screen.findByText('Loja à vista', { selector: '.option-merchant' })
    expect(screen.queryByText(/Melhor opção/)).not.toBeInTheDocument()
  })
})

describe('the best option on its row', () => {
  it('marks the option the summary names, and only that one', async () => {
    renderPage(item(), summary({ bestCurrentOptionCost: 1245 }))
    await verdict()
    // The verdict also names the best option's store, so the rows are asked for by their own class.
    const row = (name: string) =>
      screen.getByText(name, { selector: '.option-merchant' }).closest('li') as HTMLElement
    const best = row('Loja parcelada')
    const other = row('Loja à vista')
    expect(within(best).getByText('Melhor opção')).toBeInTheDocument()
    expect(within(other).queryByText('Melhor opção')).not.toBeInTheDocument()
  })

  it('marks nothing when the summary names a cost no row carries', async () => {
    renderPage(item(), summary({ bestCurrentOptionCost: 1 }))
    await screen.findByText('Loja à vista', { selector: '.option-merchant' })
    await vi.waitFor(() => expect(screen.queryByText('Melhor opção')).not.toBeInTheDocument())
    expect(document.querySelector('.option-best')).toBeNull()
  })
})

describe('the section links', () => {
  async function renderLinks() {
    // Slow enough that the first measurement (a frame after mount) finds no section yet.
    renderPage(item(), summary(), 80)
    await screen.findByRole('heading', { level: 1, name: 'Camera sintética' })
    return screen.getByRole('navigation', { name: 'Seções do item' })
  }

  it('lists the four sections in page order', async () => {
    const nav = await renderLinks()
    expect(within(nav).getAllByRole('link').map((link) => link.textContent)).toEqual([
      'Resumo',
      'Opções de compra',
      'Histórico de preços',
      'Análise de compra',
    ])
  })

  it('marks the chosen section as the current one, and only it', async () => {
    const nav = await renderLinks()
    fireEvent.click(within(nav).getByRole('link', { name: 'Histórico de preços' }))
    expect(within(nav).getByRole('link', { name: 'Histórico de preços' })).toHaveAttribute(
      'aria-current',
      'location',
    )
    expect(within(nav).getAllByRole('link').filter((link) => link.hasAttribute('aria-current'))).toHaveLength(1)

    fireEvent.click(within(nav).getByRole('link', { name: 'Análise de compra' }))
    expect(within(nav).getByRole('link', { name: 'Análise de compra' })).toHaveAttribute('aria-current', 'location')
    expect(within(nav).getByRole('link', { name: 'Histórico de preços' })).not.toHaveAttribute('aria-current')
  })

  describe('the section in view', () => {
    // jsdom has no layout: where each section starts is stated by the test, and the page
    // is taller than the window so "the bottom of the page" is not what decides.
    function layOut(tops: Record<string, number>) {
      vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const top = tops[this.id] ?? 0
        return { top, bottom: top + 100, left: 0, right: 0, width: 0, height: 100, x: 0, y: top, toJSON: () => ({}) }
      })
      Object.defineProperty(document.documentElement, 'scrollHeight', { configurable: true, value: 6000 })
    }

    afterEach(() => {
      vi.restoreAllMocks()
      Reflect.deleteProperty(document.documentElement, 'scrollHeight')
    })

    const current = (nav: HTMLElement) =>
      within(nav).getAllByRole('link').filter((link) => link.hasAttribute('aria-current')).map((link) => link.textContent)

    it('is marked as soon as the page has loaded, without a scroll and without a click', async () => {
      // The reader opened the page already part-way down (a restored scroll position).
      layOut({ resumo: -900, 'opcoes-de-compra': -400, 'historico-de-precos': -50, 'analise-de-compra': 600 })
      const nav = await renderLinks()
      await vi.waitFor(() => expect(current(nav)).toEqual(['Histórico de preços']))
    })

    it('is the first section in page order when the page is at its top', async () => {
      layOut({ resumo: 120, 'opcoes-de-compra': 700, 'historico-de-precos': 1500, 'analise-de-compra': 2400 })
      const nav = await renderLinks()
      await vi.waitFor(() => expect(current(nav)).toEqual(['Resumo']))
    })

    it('is the first one, in page order, when two sections start at the same top', async () => {
      layOut({ resumo: -500, 'opcoes-de-compra': 50, 'historico-de-precos': 50, 'analise-de-compra': 700 })
      const nav = await renderLinks()
      await vi.waitFor(() => expect(current(nav)).toEqual(['Opções de compra']))
    })

    it('is worked out again when the window is resized', async () => {
      layOut({ resumo: 120, 'opcoes-de-compra': 700, 'historico-de-precos': 1500, 'analise-de-compra': 2400 })
      const nav = await renderLinks()
      await vi.waitFor(() => expect(current(nav)).toEqual(['Resumo']))

      layOut({ resumo: -2000, 'opcoes-de-compra': -1400, 'historico-de-precos': -600, 'analise-de-compra': 100 })
      fireEvent(window, new Event('resize'))
      await vi.waitFor(() => expect(current(nav)).toEqual(['Análise de compra']))
    })
  })

  it('points each link at the section that is on the page', async () => {
    const nav = await renderLinks()
    for (const link of within(nav).getAllByRole('link')) {
      const id = link.getAttribute('href')?.slice(1) ?? ''
      expect(document.getElementById(id), id).not.toBeNull()
    }
  })

  it('is one row that scrolls sideways, not a block that wraps', () => {
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'wishlist.css'), 'utf8')
    const rule = /\.wishlist-sections\s*\{([^{}]*)\}/.exec(source)?.[1] ?? ''
    expect(rule).toMatch(/flex-wrap:\s*nowrap/)
    expect(rule).toMatch(/overflow-x:\s*auto/)
  })
})

describe('the delete action', () => {
  it('is quiet next to the primary action, and the confirmation keeps the solid red', async () => {
    renderPage(item(), summary())
    const remove = await screen.findByRole('button', { name: 'Excluir' })
    expect(remove).not.toHaveClass('btn-danger')
    expect(remove).toHaveClass('btn-ghost')

    fireEvent.click(remove)
    const dialog = await screen.findByRole('dialog', { name: 'Excluir item' })
    expect(within(dialog).getByRole('button', { name: 'Excluir' })).toHaveClass('btn-danger')
  })
})
