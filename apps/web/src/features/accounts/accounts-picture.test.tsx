import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConvertedTotal, CurrencyCode, CurrencyTotals } from '../../lib/money'
import type { Account } from '../shared/types'
import AccountsPage from './AccountsPage'

/**
 * The accounts as parts of a whole: one ring per currency, the accounts below
 * zero apart from it, and a mark that goes from the ring to the list and back.
 */

function account(
  id: number,
  name: string,
  currentBalance: number,
  overrides: Partial<Account> = {},
): Account {
  return {
    id,
    name,
    type: 'CHECKING',
    openingBalance: 10,
    currentBalance,
    currency: 'BRL',
    archived: false,
    displayOrder: id,
    ...overrides,
  }
}

/** The API's own totals are whatever the test says: the page only repeats them. */
function totals(
  byCurrency: Array<[CurrencyCode, number]>,
  converted?: ConvertedTotal,
): CurrencyTotals {
  const only = byCurrency.length === 1 ? byCurrency[0] : null
  const baseComplete = byCurrency.every(([currency]) => currency === 'BRL')
  return {
    baseCurrency: 'BRL',
    byCurrency: byCurrency.map(([currency, amount]) => ({ currency, amount })),
    homogeneous: only !== null,
    homogeneousCurrency: only ? only[0] : null,
    nativeTotal: only ? only[1] : null,
    baseComplete,
    baseTotal: baseComplete ? (only?.[1] ?? 0) : null,
    unconvertedCurrencies: byCurrency.map(([currency]) => currency).filter((code) => code !== 'BRL'),
    ...(converted ? { converted } : {}),
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function renderPage(accounts: Account[], activeTotals: CurrencyTotals) {
  const stored = accounts.map((item) => ({ ...item }))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/api/, '')
      if (path === '/accounts/overview') {
        return json({ accounts: stored, totals: activeTotals, archivedTotals: totals([]) })
      }
      const match = path.match(/^\/accounts\/(\d+)$/)
      if (match && init?.method === 'PUT') {
        const target = stored.find((item) => item.id === Number(match[1]))!
        // The save answers with the line now below zero.
        target.currentBalance = -5
        return json(target)
      }
      return json({})
    }),
  )
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <AccountsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const user = userEvent.setup()

afterEach(() => {
  vi.unstubAllGlobals()
})

const HOUSE = [
  account(1, 'Carteira', 5.25, { type: 'CASH' }),
  account(2, 'Cofrinho', 0, { type: 'CASH' }),
  account(3, 'Conta da casa', -3185.62),
  account(4, 'Aposentadoria', 299050.33, { type: 'SAVINGS' }),
  account(5, 'Conta antiga', -890.4),
]

function row(name: string): HTMLElement {
  return screen.getByRole('heading', { name }).closest('li')!
}

function part(name: string): Element {
  return screen.getByRole('button', { name: `${name}: ver na lista` })
}

function ring(currency: CurrencyCode): HTMLElement {
  return screen.getByRole('figure', { name: `Partes das contas em ${currency}` })
}

function partNames(currency: CurrencyCode): Array<string | null> {
  return within(ring(currency))
    .getAllByRole('button')
    .map((item) => item.getAttribute('aria-label'))
}

/** The points where the outer arcs of a part end. */
function outerArcs(element: Element): string[] {
  return [...element.getAttribute('d')!.matchAll(/A 52 52 0 0 1 (\S+ \S+)/g)].map((m) => m[1])
}

async function ready() {
  await screen.findByRole('heading', { name: 'Carteira' })
}

describe('the ring', () => {
  it('has a part for each account above zero, largest first, and none for zero or below', async () => {
    renderPage(HOUSE, totals([['BRL', 294979.56]]))
    await ready()

    expect(partNames('BRL')).toEqual(['Aposentadoria: ver na lista', 'Carteira: ver na lista'])
    // Zero stays in the list, after the accounts that have a part.
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toEqual(['Conta da casa', 'Conta antiga', 'Aposentadoria', 'Carteira', 'Cofrinho'])
    expect(row('Cofrinho').querySelector('.account-type-tile-part')).toBeNull()
    expect(row('Carteira').querySelector('.account-type-tile-part')).not.toBeNull()
  })

  it('draws one account that holds almost everything and keeps the tiny one findable', async () => {
    renderPage(HOUSE, totals([['BRL', 294979.56]]))
    await ready()

    // Each part is two arcs: neither can start where it ends and vanish.
    for (const name of ['Aposentadoria', 'Carteira']) {
      const [middle, end] = outerArcs(part(name))
      expect(middle).not.toBe(end)
    }

    fireEvent.mouseEnter(row('Carteira'))
    expect(part('Carteira')).toHaveAttribute('data-marked')
    expect(ring('BRL').querySelector('.accounts-ring-pointer')).toBeInTheDocument()
  })

  it('draws the only account as a full circle', async () => {
    renderPage([account(1, 'Carteira', 80)], totals([['BRL', 80]]))
    await ready()
    expect(outerArcs(part('Carteira'))).toEqual(['0.000 52.000', '-0.000 -52.000'])
  })

  it('prints no share or percentage', async () => {
    renderPage(HOUSE, totals([['BRL', 294979.56]]))
    await ready()
    expect(document.body).not.toHaveTextContent('%')
  })

  it('says why there is no ring when nothing is above zero', async () => {
    renderPage([account(1, 'Carteira', 0), account(2, 'Conta', -10)], totals([['BRL', -10]]))
    await ready()
    expect(screen.queryByRole('figure')).not.toBeInTheDocument()
    expect(screen.getByText(/Nenhuma conta com saldo acima de zero/)).toBeInTheDocument()
  })
})

describe('accounts below zero', () => {
  it('have a place of their own, before the list, the deepest first', async () => {
    renderPage(HOUSE, totals([['BRL', 294979.56]]))
    await ready()

    const title = screen.getByText('Abaixo de zero: 2 contas')
    const box = title.closest('.accounts-below') as HTMLElement
    expect(
      within(box)
        .getAllByRole('heading')
        .map((heading) => heading.textContent),
    ).toEqual(['Conta da casa', 'Conta antiga'])
    expect(box.compareDocumentPosition(row('Aposentadoria'))).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
    expect(row('Conta da casa')).toHaveTextContent(/-R\$\s3\.185,62/)
  })

  it('are not announced when there are none', async () => {
    renderPage([account(1, 'Carteira', 80)], totals([['BRL', 80]]))
    await ready()
    expect(screen.queryByText(/Abaixo de zero/)).not.toBeInTheDocument()
  })

  it('keeps the focus on "Editar" when a save moves the account there', async () => {
    renderPage(HOUSE, totals([['BRL', 294979.56]]))
    await ready()

    await user.click(screen.getByRole('button', { name: 'Editar Carteira' }))
    await user.click(
      within(screen.getByRole('dialog', { name: 'Editar conta' })).getByRole('button', {
        name: 'Salvar',
      }),
    )

    expect(await screen.findByText('Abaixo de zero: 3 contas')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Editar Carteira' })).toHaveFocus(),
    )
  })
})

describe('several currencies', () => {
  const MIXED = [
    account(1, 'Carteira', 100),
    account(2, 'Conta em dólar', 250, { currency: 'USD' }),
    account(3, 'Poupança em dólar', 750, { currency: 'USD' }),
  ]

  it.each([
    [
      'with a total',
      { currency: 'BRL', amount: 5300, status: 'COMPLETE', appliedRates: [], missing: [] },
    ],
    [
      'without a total',
      {
        currency: 'BRL',
        amount: null,
        status: 'RATE_MISSING',
        appliedRates: [],
        missing: [{ from: 'USD', to: 'BRL', fromDate: '2026-12-09', toDate: '2026-12-09' }],
      },
    ],
  ] satisfies Array<[string, ConvertedTotal]>)(
    'draws one ring for each, never one for both, %s',
    async (_case, converted) => {
      renderPage(
        MIXED,
        totals(
          [
            ['BRL', 100],
            ['USD', 1000],
          ],
          converted,
        ),
      )
      await ready()

      expect(screen.getAllByRole('figure')).toHaveLength(2)
      expect(partNames('BRL')).toEqual(['Carteira: ver na lista'])
      expect(partNames('USD')).toEqual([
        'Poupança em dólar: ver na lista',
        'Conta em dólar: ver na lista',
      ])
      // Alone in its currency, the real account is its whole ring.
      expect(outerArcs(part('Carteira'))[0]).toBe('0.000 52.000')
    },
  )
})

describe('the mark between ring and list', () => {
  it('follows the pointer from the list to the ring and back', async () => {
    renderPage(HOUSE, totals([['BRL', 294979.56]]))
    await ready()

    await user.hover(row('Carteira'))
    expect(part('Carteira')).toHaveAttribute('data-marked')
    expect(part('Aposentadoria')).not.toHaveAttribute('data-marked')
    await user.unhover(row('Carteira'))
    expect(part('Carteira')).not.toHaveAttribute('data-marked')

    await user.hover(part('Aposentadoria'))
    expect(row('Aposentadoria')).toHaveAttribute('data-marked')
    await user.unhover(part('Aposentadoria'))
    expect(row('Aposentadoria')).not.toHaveAttribute('data-marked')
  })

  it('follows the focus of a row to its part', async () => {
    renderPage(HOUSE, totals([['BRL', 294979.56]]))
    await ready()

    screen.getByRole('button', { name: 'Editar Carteira' }).focus()
    await waitFor(() => expect(part('Carteira')).toHaveAttribute('data-marked'))
    await user.tab()
    // Still the same row.
    expect(part('Carteira')).toHaveAttribute('data-marked')
    await user.tab()
    await waitFor(() => expect(part('Carteira')).not.toHaveAttribute('data-marked'))
  })

  it('walks the parts with the arrows, marks each row and goes to it with Enter', async () => {
    renderPage(HOUSE, totals([['BRL', 294979.56]]))
    await ready()

    // The ring is a single tab stop.
    expect(part('Aposentadoria')).toHaveAttribute('tabindex', '0')
    expect(part('Carteira')).toHaveAttribute('tabindex', '-1')

    await user.tab()
    await user.tab()
    expect(part('Aposentadoria')).toHaveFocus()
    expect(row('Aposentadoria')).toHaveAttribute('data-marked')

    await user.keyboard('{ArrowRight}')
    expect(part('Carteira')).toHaveFocus()
    expect(row('Carteira')).toHaveAttribute('data-marked')
    expect(row('Aposentadoria')).not.toHaveAttribute('data-marked')
    await user.keyboard('{ArrowRight}')
    expect(part('Aposentadoria')).toHaveFocus()

    await user.keyboard('{Enter}')
    expect(row('Aposentadoria')).toHaveFocus()
    expect(row('Aposentadoria')).toHaveAttribute('data-marked')
  })

  it('marks a line that has no part without dimming the ring', async () => {
    renderPage(HOUSE, totals([['BRL', 294979.56]]))
    await ready()

    await user.hover(row('Conta da casa'))
    expect(row('Conta da casa')).toHaveAttribute('data-marked')
    expect(ring('BRL').querySelector('svg')).not.toHaveClass('accounts-ring-marking')
  })
})
