/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../../lib/month'
import type { PageResponse, PriceChartResponse, PriceHistorySummary, PriceSnapshot } from '../types'
import PriceHistorySection from './PriceHistorySection'

/**
 * The observations are ledger lines: five to start with and "Ver todas" for the
 * rest, no pager when one page holds everything, a column only when some row has
 * something in it, and one actions menu per row instead of two icon buttons.
 */

vi.mock('recharts', () => ({
  CartesianGrid: () => null, Line: () => null, ReferenceLine: () => null,
  LineChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Tooltip: () => null, XAxis: () => null, YAxis: () => null,
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function daysAgo(days: number) {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return todayIso(date)
}

const SUMMARY: PriceHistorySummary = {
  observationCount: 7, seriesCount: 1, firstObservedOn: daysAgo(9), lastObservedOn: daysAgo(1),
  bestCurrentOptionCost: 1000, latestObservedBestCost: 1000, previousComparableCost: null,
  absoluteChange: null, percentageChange: null, historicalMinimum: 1000, historicalMaximum: 1000,
  historicalAverage: 1000, targetPrice: null, distanceToTarget: null, distanceToTargetPercentage: null,
  targetReached: null, latestMerchant: 'Loja 1', latestPaymentKind: 'CASH',
  latestSeriesKey: 'MANUAL:loja 1:CASH', daysSinceLatestObservation: 1,
}

function snapshot(id: number, overrides: Partial<PriceSnapshot> = {}): PriceSnapshot {
  return {
    id, purchaseOptionId: null, linkedOptionAvailable: false, seriesKey: `MANUAL:loja ${id}:CASH`,
    merchant: `Loja ${id}`, paymentKind: 'CASH', basePrice: 0, shipping: 0, fees: 0, nominalCost: 1000 + id,
    installmentCount: null, installmentAmount: null, observedOn: daysAgo(id), offerUrl: null,
    notes: null, version: 1, ...overrides,
  }
}

function renderSection(rows: PriceSnapshot[], totalPages = 1) {
  const page: PageResponse<PriceSnapshot> = {
    content: rows, page: 0, size: 20, totalElements: rows.length, totalPages,
  }
  const chart: PriceChartResponse = { from: daysAgo(30), to: daysAgo(1), points: [] }
  const json = (body: unknown) => new Response(JSON.stringify(body), {
    status: 200, headers: { 'Content-Type': 'application/json' },
  })
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('/price-history-summary')) return json(SUMMARY)
    if (url.includes('/price-history-series')) return json(chart)
    if (url.includes('/price-snapshots')) return json(page)
    return new Response(JSON.stringify({ title: 'Não encontrado' }), { status: 404 })
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <PriceHistorySection itemId={7} options={[]} currency="BRL" />
    </QueryClientProvider>,
  )
}

const seven = Array.from({ length: 7 }, (_, index) => snapshot(index + 1))

describe('how many rows show', () => {
  it('starts with five and opens the rest on "Ver todas"', async () => {
    renderSection(seven)
    const table = await screen.findByRole('table')
    // The header row counts as one.
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 5)
    expect(screen.queryByText('Loja 6')).not.toBeInTheDocument()

    const more = screen.getByRole('button', { name: 'Ver todas (7)' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
    await userEvent.click(more)

    expect(within(table).getAllByRole('row')).toHaveLength(1 + 7)
    expect(screen.getByText('Loja 7')).toBeInTheDocument()
    const less = screen.getByRole('button', { name: 'Mostrar menos' })
    expect(less).toHaveAttribute('aria-expanded', 'true')
    await userEvent.click(less)
    expect(within(table).getAllByRole('row')).toHaveLength(1 + 5)
  })

  it('has no toggle when everything already fits', async () => {
    renderSection(seven.slice(0, 5))
    await screen.findByRole('table')
    expect(screen.queryByRole('button', { name: /Ver todas|Mostrar menos/ })).not.toBeInTheDocument()
  })
})

describe('the pager', () => {
  it('is hidden when one page holds everything', async () => {
    renderSection(seven.slice(0, 2), 1)
    await screen.findByRole('table')
    expect(screen.queryByRole('navigation', { name: 'Paginação do histórico' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Próxima' })).not.toBeInTheDocument()
  })

  it('shows up when there is more than one page', async () => {
    renderSection(seven.slice(0, 2), 3)
    await screen.findByRole('table')
    const pager = screen.getByRole('navigation', { name: 'Paginação do histórico' })
    expect(within(pager).getByText('Página 1 de 3')).toBeInTheDocument()
    expect(within(pager).getByRole('button', { name: 'Próxima' })).toBeEnabled()
  })
})

describe('the "Oferta" column', () => {
  const header = () => within(screen.getByRole('table')).getAllByRole('columnheader').map((cell) => cell.textContent)

  it('is dropped when no row has a link', async () => {
    renderSection(seven.slice(0, 2))
    await screen.findByRole('table')
    expect(header()).toEqual(['Data', 'Loja', 'Pagamento', 'Total', 'Ações'])
    expect(screen.queryByText('—')).not.toBeInTheDocument()
  })

  it('is kept, with its placeholder, when some row has one', async () => {
    renderSection([snapshot(1, { offerUrl: 'https://exemplo.test/oferta' }), snapshot(2)])
    await screen.findByRole('table')
    expect(header()).toEqual(['Data', 'Loja', 'Pagamento', 'Total', 'Oferta', 'Ações'])
    expect(screen.getByRole('link', { name: 'Abrir oferta de Loja 1' })).toHaveAttribute('href', 'https://exemplo.test/oferta')
    expect(screen.getAllByText('—')).toHaveLength(1)
  })
})

describe('the actions menu of a row', () => {
  async function openMenu() {
    renderSection(seven.slice(0, 2))
    const button = await screen.findByRole('button', { name: 'Ações da observação de Loja 1' })
    return button
  }

  it('is one button per row, and no row has loose edit and delete buttons', async () => {
    renderSection(seven.slice(0, 2))
    await screen.findByRole('table')
    expect(screen.getAllByRole('button', { name: /^Ações da observação de/ })).toHaveLength(2)
    expect(screen.queryByRole('button', { name: /^Editar observação/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Excluir observação/ })).not.toBeInTheDocument()
  })

  it('announces that it opens a menu, and whether it is open', async () => {
    const button = await openMenu()
    expect(button).toHaveAttribute('aria-haspopup', 'menu')
    expect(button).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()

    await userEvent.click(button)
    expect(button).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: 'Ações da observação de Loja 1' })
    expect(button).toHaveAttribute('aria-controls', menu.id)
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Editar', 'Excluir'])
    // Still named for the row it belongs to.
    expect(within(menu).getByRole('menuitem', { name: 'Editar observação de Loja 1' })).toBeInTheDocument()
    expect(within(menu).getByRole('menuitem', { name: 'Excluir observação de Loja 1' })).toBeInTheDocument()
  })

  it('opens on the arrow keys and moves between the items with them', async () => {
    const button = await openMenu()
    button.focus()
    await userEvent.keyboard('{ArrowDown}')
    const edit = screen.getByRole('menuitem', { name: 'Editar observação de Loja 1' })
    const remove = screen.getByRole('menuitem', { name: 'Excluir observação de Loja 1' })
    expect(edit).toHaveFocus()

    await userEvent.keyboard('{ArrowDown}')
    expect(remove).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(edit).toHaveFocus()
    await userEvent.keyboard('{ArrowUp}')
    expect(remove).toHaveFocus()
    await userEvent.keyboard('{Home}')
    expect(edit).toHaveFocus()
    await userEvent.keyboard('{End}')
    expect(remove).toHaveFocus()
  })

  it('opens on Enter, closes on Escape and gives the focus back to its button', async () => {
    const button = await openMenu()
    button.focus()
    await userEvent.keyboard('{Enter}')
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Editar observação de Loja 1' })).toHaveFocus()

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(button).toHaveFocus()
    expect(button).toHaveAttribute('aria-expanded', 'false')
  })

  it('closes when the press lands outside it', async () => {
    const button = await openMenu()
    await userEvent.click(button)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await userEvent.click(document.body)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('has a button and items that are at least 44px tall', () => {
    // jsdom has no layout: the size is a rule of the stylesheet.
    const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'priceHistory.css'), 'utf8')
    const body = (selector: RegExp) => {
      const match = [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((rule) => selector.test(rule[1].trim()))
      return match?.[2] ?? ''
    }
    expect(body(/^\.price-table \.row-menu-button$/)).toMatch(/min-height:\s*var\(--target-min\)/)
    expect(body(/^\.price-table \.row-menu-button$/)).toMatch(/min-width:\s*var\(--target-min\)/)
    expect(body(/^\.row-menu-item$/)).toMatch(/min-height:\s*var\(--target-min\)/)
  })

  it('opens the edit dialog of its own row', async () => {
    const button = await openMenu()
    await userEvent.click(button)
    await userEvent.click(screen.getByRole('menuitem', { name: 'Editar observação de Loja 1' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    const dialog = await screen.findByRole('dialog', { name: 'Editar observação' })
    expect(within(dialog).getByLabelText('Loja')).toHaveValue('Loja 1')
  })

  it('asks before deleting, naming the row', async () => {
    const button = await openMenu()
    await userEvent.click(button)
    await userEvent.click(screen.getByRole('menuitem', { name: 'Excluir observação de Loja 1' }))
    const dialog = await screen.findByRole('dialog', { name: 'Excluir observação' })
    expect(dialog).toHaveTextContent('Excluir a observação de Loja 1')
  })
})

describe('a long note', () => {
  // Comments carry no braces, so left in they would be read as part of the next selector.
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'priceHistory.css'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
  const body = (selector: string) =>
    [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((rule) => rule[1].trim() === selector)?.[2] ?? ''
  const LONG = 'nota-sem-nenhum-espaco-'.repeat(20)

  it('wraps inside its column: it can break anywhere and shrink to nothing', () => {
    const rule = body('.price-table .price-notes')
    expect(rule).not.toMatch(/white-space:\s*nowrap/)
    expect(rule).toMatch(/min-width:\s*0/)
    expect(rule).toMatch(/overflow-wrap:\s*anywhere/)
    expect(rule).toMatch(/overflow:\s*hidden/)
  })

  it('has the sideways overflow of the table wrap handled, without cutting the actions menu', () => {
    const rule = body('.price-table-wrap')
    // `clip` leaves the vertical axis alone; `auto` or `hidden` would turn the wrap
    // into a scroll box that cuts the menu off where it opens over the rows below.
    expect(rule).toMatch(/overflow-x:\s*clip/)
    expect(rule).not.toMatch(/overflow(-y)?:\s*(auto|hidden|scroll)/)
  })

  it('keeps the whole note as the title of its element, so nothing is lost by the clamp', async () => {
    renderSection([snapshot(1, { notes: LONG })])
    const note = await screen.findByText(LONG)
    expect(note).toHaveClass('price-notes')
    expect(note).toHaveAttribute('title', LONG)
  })
})
