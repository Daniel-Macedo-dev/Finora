import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

function renderPage(
  accounts: Account[],
  activeTotals: CurrencyTotals,
  /** The balance a save answers with, when the test moves one. */
  savedBalance?: number,
) {
  let stored = accounts.map((item) => ({ ...item }))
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
        target.archived = (JSON.parse(String(init.body)) as { archived: boolean }).archived
        if (savedBalance !== undefined) target.currentBalance = savedBalance
        return json(target)
      }
      if (match && init?.method === 'DELETE') {
        stored = stored.filter((item) => item.id !== Number(match[1]))
        return new Response(null, { status: 204 })
      }
      return json({})
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <AccountsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  /** The data changes on the server and the page reads it again. */
  async function refresh(change: (rows: Account[]) => void) {
    change(stored)
    await act(() => client.refetchQueries())
  }
  return { refresh }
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
const HOUSE_TOTALS = totals([['BRL', 294979.56]])

/** Twelve accounts above zero, "Conta 1" the largest: more than there are colours. */
const MANY = Array.from({ length: 12 }, (_, index) =>
  account(index + 1, `Conta ${index + 1}`, (12 - index) * 100),
)
const MANY_TOTALS = totals([['BRL', 7800]])

function row(name: string): HTMLElement {
  return screen.getByRole('heading', { name }).closest('li')!
}

function part(name: string): SVGElement {
  return screen.getByRole('button', { name: `${name}: ver na lista` }) as unknown as SVGElement
}

function ring(currency: CurrencyCode): HTMLElement {
  return screen.getByRole('figure', { name: `Partes das contas em ${currency}` })
}

function partNames(currency: CurrencyCode): Array<string | null> {
  return within(ring(currency))
    .getAllByRole('button')
    .map((item) => item.getAttribute('aria-label'))
}

/** The arcs outside the ring that show what is marked. */
function marks(currency: CurrencyCode = 'BRL'): number {
  return ring(currency).querySelectorAll('.accounts-ring-mark').length
}

/** How much of the circle a part takes, from where its outer arc starts and ends. */
function sweep(element: Element): number {
  const d = element.getAttribute('d')!
  const turnOf = (point: string) => {
    const [x, y] = point.split(' ').map(Number)
    return (Math.atan2(x, -y) / (2 * Math.PI) + 1) % 1
  }
  const from = turnOf(d.match(/^M (\S+ \S+)/)![1])
  const to = turnOf([...d.matchAll(/A 52 52 0 0 1 (\S+ \S+)/g)][1][1])
  return (to - from + 1) % 1
}

async function ready(name = 'Carteira') {
  await screen.findByRole('heading', { name })
}

async function chooseFromMenu(name: string, item: string) {
  await user.click(screen.getByRole('button', { name: `Mais ações de ${name}` }))
  await user.click(
    within(screen.getByRole('menu', { name: `Ações de ${name}` })).getByRole('menuitem', {
      name: item,
    }),
  )
}

async function save(name: string) {
  await user.click(screen.getByRole('button', { name: `Editar ${name}` }))
  await user.click(
    within(screen.getByRole('dialog', { name: 'Editar conta' })).getByRole('button', {
      name: 'Salvar',
    }),
  )
}

describe('the ring', () => {
  it('has a part for each account above zero, largest first, and none for zero or below', async () => {
    renderPage(HOUSE, HOUSE_TOTALS)
    await ready()

    expect(partNames('BRL')).toEqual(['Aposentadoria: ver na lista', 'Carteira: ver na lista'])
    // Zero stays in the list, after the accounts that have a part.
    expect(
      screen.getAllByRole('heading', { level: 3 }).map((heading) => heading.textContent),
    ).toEqual(['Conta da casa', 'Conta antiga', 'Aposentadoria', 'Carteira', 'Cofrinho'])
    expect(row('Cofrinho').querySelector('.account-type-tile-part')).toBeNull()
    expect(row('Carteira').querySelector('.account-type-tile-part')).not.toBeNull()
  })

  it('keeps the colour of a tiny part in sight beside one that holds almost everything', async () => {
    renderPage(HOUSE, HOUSE_TOTALS)
    await ready()

    // 5,25 in 299.055 would be a hair: it is drawn with a least length.
    expect(sweep(part('Carteira'))).toBeGreaterThan(0.01)
    expect(sweep(part('Aposentadoria'))).toBeGreaterThan(0.95)
  })

  it.each([
    ['one account', [account(1, 'Carteira', 80)]],
    ['one above zero', [account(1, 'Carteira', 80), account(2, 'Conta', -10)]],
    ['none above zero', [account(1, 'Carteira', 0), account(2, 'Conta', -10)]],
  ])('is not drawn with %s, and the list has the room', async (_case, accounts) => {
    renderPage(accounts, totals([['BRL', 70]]))
    await ready()

    expect(screen.queryByRole('figure')).not.toBeInTheDocument()
    expect(document.querySelector('.accounts-picture')).toBeNull()
    expect(document.querySelector('.account-type-tile-part')).toBeNull()
    expect(screen.getByRole('group', { name: 'Contas em BRL' }).firstElementChild).not.toHaveClass(
      'accounts-group-pictured',
    )
  })

  it('prints no share or percentage', async () => {
    renderPage(HOUSE, HOUSE_TOTALS)
    await ready()
    expect(document.body).not.toHaveTextContent('%')
  })
})

describe('more accounts than colours', () => {
  it('gathers the smallest into "Outras", repeats no colour and keeps every row', async () => {
    renderPage(MANY, MANY_TOTALS)
    await ready('Conta 1')

    const names = partNames('BRL')
    expect(names).toHaveLength(10)
    expect(names.at(-1)).toBe('Outras, 3 contas: ver na lista')
    const colours = within(ring('BRL'))
      .getAllByRole('button')
      .map((item) => item.style.fill)
    expect(new Set(colours).size).toBe(10)
    expect(ring('BRL')).toHaveTextContent(
      'Outras: as 3 menores contas acima de zero, juntas numa só parte.',
    )
    // No sum is printed for the gathered part (300 + 200 + 100).
    expect(ring('BRL')).not.toHaveTextContent(/600/)
    expect(screen.getAllByRole('heading', { level: 3 })).toHaveLength(12)
  })

  it('has no "Outras" while there is a colour for each', async () => {
    renderPage(MANY.slice(0, 10), MANY_TOTALS)
    await ready('Conta 1')
    expect(partNames('BRL')).toHaveLength(10)
    expect(ring('BRL')).not.toHaveTextContent('Outras')
  })

  it('marks the "Outras" part from a row in it, and its rows from the part', async () => {
    renderPage(MANY, MANY_TOTALS)
    await ready('Conta 1')

    await user.hover(row('Conta 11'))
    expect(part('Outras, 3 contas')).toHaveAttribute('data-marked')
    expect(row('Conta 10')).not.toHaveAttribute('data-marked')
    await user.unhover(row('Conta 11'))

    await user.hover(part('Outras, 3 contas'))
    for (const name of ['Conta 10', 'Conta 11', 'Conta 12']) {
      expect(row(name)).toHaveAttribute('data-marked')
    }
    expect(row('Conta 9')).not.toHaveAttribute('data-marked')

    await user.click(part('Outras, 3 contas'))
    expect(row('Conta 10')).toHaveFocus()
  })

  it('keeps the mark on its account when new data takes it out of "Outras"', async () => {
    const page = renderPage(MANY, MANY_TOTALS)
    await ready('Conta 1')

    act(() => screen.getByRole('button', { name: 'Editar Conta 12' }).focus())
    expect(part('Outras, 3 contas')).toHaveAttribute('data-marked')

    await page.refresh((rows) => {
      rows[11].currentBalance = 5000
    })

    await waitFor(() => expect(part('Conta 12')).toHaveAttribute('data-marked'))
    expect(part('Outras, 3 contas')).not.toHaveAttribute('data-marked')
    expect(row('Conta 12')).toHaveAttribute('data-marked')
    expect(marks()).toBe(1)
  })
})

describe('accounts below zero', () => {
  it('have a place of their own, before the list, the deepest first', async () => {
    renderPage(HOUSE, HOUSE_TOTALS)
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
    expect(screen.getByText('O total já desconta o que está abaixo de zero')).toBeInTheDocument()
    expect(screen.queryByText('Nenhuma conta abaixo de zero')).not.toBeInTheDocument()
  })

  it('are said to be none when there are none, zero included', async () => {
    renderPage([account(1, 'Carteira', 80), account(2, 'Cofrinho', 0)], totals([['BRL', 80]]))
    await ready()
    expect(screen.queryByText(/Abaixo de zero/)).not.toBeInTheDocument()
    expect(screen.getByText('Nenhuma conta abaixo de zero')).toBeInTheDocument()
    expect(screen.queryByText(/já desconta/)).not.toBeInTheDocument()
  })

  it.each([
    [80, 'Nenhuma conta abaixo de zero'],
    [-80, 'O total já desconta o que está abaixo de zero'],
  ])('are spoken of once for several currencies (balance %s)', async (balance, sentence) => {
    renderPage(
      [
        account(1, 'Carteira', balance),
        account(2, 'Conta em dólar', 250, { currency: 'USD' }),
        account(3, 'Conta em euro', 90, { currency: 'EUR' }),
      ],
      totals([
        ['BRL', balance],
        ['USD', 250],
        ['EUR', 90],
      ]),
    )
    await ready()
    expect(screen.getAllByText(sentence)).toHaveLength(1)
    expect(screen.getByText(sentence).closest('.accounts-group')).toBeNull()
  })

  it('keeps the focus on "Editar" when a save moves the account there', async () => {
    renderPage(HOUSE, HOUSE_TOTALS, -5)
    await ready()

    await save('Carteira')

    expect(await screen.findByText('Abaixo de zero: 3 contas')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Editar Carteira' })).toHaveFocus(),
    )
  })

  it('moves an account back to the list, and into the ring, when a save lifts it', async () => {
    renderPage(HOUSE, HOUSE_TOTALS, 40)
    await ready()

    await save('Conta antiga')

    expect(await screen.findByText('Abaixo de zero: 1 conta')).toBeInTheDocument()
    expect(row('Conta antiga').closest('.accounts-held')).not.toBeNull()
    expect(part('Conta antiga')).toBeInTheDocument()
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Editar Conta antiga' })).toHaveFocus(),
    )
  })
})

describe('a ring that loses its second part', () => {
  const PAIR = [account(1, 'Carteira', 80), account(2, 'Poupança', 20), account(3, 'Conta', -10)]

  it('goes away after an archive, with the focus on the archived disclosure', async () => {
    renderPage(PAIR, totals([['BRL', 90]]))
    await ready()
    expect(ring('BRL')).toBeInTheDocument()

    await chooseFromMenu('Poupança', 'Arquivar')

    const disclosure = await screen.findByRole('button', { name: 'Contas arquivadas (1)' })
    expect(screen.queryByRole('figure')).not.toBeInTheDocument()
    await waitFor(() => expect(disclosure).toHaveFocus())
  })

  it('goes away after a delete, with the focus on the list heading', async () => {
    renderPage(PAIR, totals([['BRL', 90]]))
    await ready()

    await chooseFromMenu('Poupança', 'Excluir')
    await user.click(
      within(screen.getByRole('dialog', { name: 'Excluir conta' })).getByRole('button', {
        name: 'Excluir',
      }),
    )

    await waitFor(() => expect(screen.queryByRole('figure')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Contas ativas' })).toHaveFocus(),
    )
  })
})

describe('several currencies', () => {
  const MIXED = [
    account(1, 'Carteira', 100),
    account(2, 'Conta em dólar', 250, { currency: 'USD' }),
    account(3, 'Poupança em dólar', 750, { currency: 'USD' }),
    account(4, 'Cofre', 40),
    account(5, 'Conta em euro', 90, { currency: 'EUR' }),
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
    'draws one ring for each with two accounts, never one for both, %s',
    async (_case, converted) => {
      renderPage(
        MIXED,
        totals(
          [
            ['BRL', 140],
            ['USD', 1000],
            ['EUR', 90],
          ],
          converted,
        ),
      )
      await ready()

      expect(screen.getAllByRole('figure')).toHaveLength(2)
      expect(partNames('BRL')).toEqual(['Carteira: ver na lista', 'Cofre: ver na lista'])
      expect(partNames('USD')).toEqual([
        'Poupança em dólar: ver na lista',
        'Conta em dólar: ver na lista',
      ])
      // The lone euro account has no ring.
      expect(screen.queryByRole('figure', { name: /EUR/ })).not.toBeInTheDocument()
    },
  )
})

describe('the mark between ring and list', () => {
  it('follows the pointer from the list to the ring and back', async () => {
    renderPage(HOUSE, HOUSE_TOTALS)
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

  it('is drawn outside the ring, with no other part covered or faded', async () => {
    renderPage(HOUSE, HOUSE_TOTALS)
    await ready()
    expect(marks()).toBe(0)

    fireEvent.mouseEnter(row('Aposentadoria'))

    expect(marks()).toBe(1)
    const mark = ring('BRL').querySelector('.accounts-ring-mark')!
    // Every arc of the mark is further out than the ring's own radius of 52.
    expect(mark.getAttribute('d')).toMatch(/A 55\.5 55\.5/)
    expect(mark.getAttribute('d')).not.toMatch(/A 52 |A 31 /)
    expect(ring('BRL').querySelector('.accounts-ring-pointer')).toBeInTheDocument()
    expect(ring('BRL').querySelector('svg')).not.toHaveAttribute('class')
  })

  it.each(['part', 'row'])('goes away after a click on a %s once the pointer leaves', async (where) => {
    renderPage(HOUSE, HOUSE_TOTALS)
    await ready()
    const target = where === 'part' ? part('Carteira') : row('Carteira')

    await user.click(target)
    expect(row('Carteira')).toHaveFocus()
    expect(row('Carteira')).toHaveAttribute('data-marked')
    await user.unhover(target)

    expect(row('Carteira')).not.toHaveAttribute('data-marked')
    expect(marks()).toBe(0)
  })

  it('follows the focus of a row to its part', async () => {
    renderPage(HOUSE, HOUSE_TOTALS)
    await ready()

    act(() => screen.getByRole('button', { name: 'Editar Carteira' }).focus())
    expect(part('Carteira')).toHaveAttribute('data-marked')
    await user.tab()
    // Still the same row.
    expect(part('Carteira')).toHaveAttribute('data-marked')
    await user.tab()
    await waitFor(() => expect(part('Carteira')).not.toHaveAttribute('data-marked'))
  })

  it('announces the arrows, walks the parts, marks each row and goes to it with Enter', async () => {
    renderPage(HOUSE, HOUSE_TOTALS)
    await ready()

    expect(screen.getByRole('toolbar', { name: 'Anel das contas em BRL' })).toBeInTheDocument()
    expect(part('Aposentadoria')).toHaveAccessibleDescription(
      'Setas mudam de parte; Enter leva à conta na lista.',
    )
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

  it('keeps the focused part marked while the pointer marks another', async () => {
    renderPage(HOUSE, HOUSE_TOTALS)
    await ready()

    act(() => (part('Aposentadoria') as SVGElement).focus())
    await user.hover(row('Carteira'))

    expect(part('Carteira')).toHaveAttribute('data-marked')
    expect(marks()).toBe(2)
  })

  it('marks a line that has no part without drawing on the ring', async () => {
    renderPage(HOUSE, HOUSE_TOTALS)
    await ready()

    await user.hover(row('Conta da casa'))
    expect(row('Conta da casa')).toHaveAttribute('data-marked')
    expect(marks()).toBe(0)
  })
})
