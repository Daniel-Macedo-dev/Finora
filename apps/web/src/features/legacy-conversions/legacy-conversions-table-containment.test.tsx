import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import LegacyConversionsPage from './LegacyConversionsPage'
import type { ConversionInventoryItem } from './types'

/**
 * The legacy inventory table never widens the page: it sits inside a local
 * `.table-wrap` (only the wrapper scrolls sideways, so it is a keyboard-focusable
 * named region), and the category and state badges clip with an ellipsis while
 * the full text stays in the DOM and in the title. The filter bar sits in its
 * own size container so the layout follows the room the page has. jsdom has no
 * layout; the pixels are measured in the browser.
 */

const LONG_CATEGORY = 'Equipamentos de informática e acessórios de escritório'

const REVERSED_ITEM: ConversionInventoryItem = {
  transactionId: 103,
  description: 'Notebook antigo',
  amount: 12500,
  currency: 'JPY',
  date: '2025-11-20',
  category: { id: 1, name: LONG_CATEGORY },
  accountName: null,
  state: 'REVERSED',
  stateReasonCode: null,
  stateMessage: 'A conversão foi estornada e a compra pode ser convertida de novo.',
  conversionId: 7,
  generatedCardPurchaseId: null,
  cardId: null,
}

const INVENTORY = {
  summary: {
    eligibleCount: 0,
    convertedCount: 0,
    reversedCount: 1,
    pendingAmount: 0,
    pendingTotals: null,
  },
  page: { content: [REVERSED_ITEM], page: 0, size: 20, totalElements: 1, totalPages: 1 },
}

function stubApi() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const body =
        url.includes('/legacy-conversions') ? INVENTORY : url.includes('/categories') ? [] : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
}

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LegacyConversionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('LegacyConversionsPage table containment', () => {
  it('puts the inventory table inside a scroll wrapper', async () => {
    stubApi()
    const { container } = renderPage()
    const table = await screen.findByRole('table')
    expect(table.parentElement).toHaveClass('table-wrap')
    expect(container.querySelectorAll('table.lc-table')).toHaveLength(1)
  })

  it('names the scroll wrapper as a focusable region', async () => {
    stubApi()
    renderPage()
    const table = await screen.findByRole('table')
    const wrapper = screen.getByRole('region', { name: 'Compras antigas no crédito' })
    expect(wrapper).toBe(table.parentElement)
    expect(wrapper).toHaveClass('table-wrap')
    expect(wrapper).toHaveAttribute('tabindex', '0')
  })

  it('clips a long category badge but keeps its full text and title', async () => {
    stubApi()
    renderPage()
    const table = within(await screen.findByRole('table'))
    const badge = table.getByText(LONG_CATEGORY)
    expect(badge).toHaveAttribute('title', LONG_CATEGORY)
    expect(badge).toHaveClass('lc-badge-fit')
    expect(badge).not.toHaveAttribute('aria-hidden')
  })

  it('keeps the state badge clipped, with the explanation still in its name', async () => {
    stubApi()
    renderPage()
    const table = within(await screen.findByRole('table'))
    const badge = table.getByText(/Estornada/, { selector: '.badge' })
    expect(badge).toHaveClass('lc-badge-fit')
    expect(badge).toHaveAttribute('title', `Estornada. ${REVERSED_ITEM.stateMessage}`)
    expect(badge.textContent).toContain(REVERSED_ITEM.stateMessage)
  })

  it('wraps the filter bar in a size container host', async () => {
    stubApi()
    renderPage()
    await screen.findByRole('table')
    fireEvent.click(screen.getByRole('button', { name: 'Filtrar' }))
    // Each control sits in its own labelled field, inside the filter grid.
    const filters = screen.getByLabelText('Filtrar por categoria').closest('.lc-filters')
    expect(filters).not.toBeNull()
    expect(filters?.parentElement).toHaveClass('lc-filters-host')
  })
})
