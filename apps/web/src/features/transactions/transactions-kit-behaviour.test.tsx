import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { formatMoney } from '../../lib/money'
import { ConnectionProvider } from '../../offline/connection'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'

/**
 * What the list, its filters and its row menu do for the person, whatever parts
 * draw them.
 */

const queue = vi.hoisted(() => ({ vault: null as unknown }))

vi.mock('../../offline/VaultProvider', () => ({
  useVault: () => queue.vault,
  useOptionalVault: () => queue.vault,
}))

function transaction(id: number, description: string): Transaction {
  return {
    id,
    type: 'EXPENSE',
    amount: 80,
    currency: 'BRL',
    description,
    date: '2026-08-10',
    category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
    account: null,
    paymentMethod: null,
    legacyCredit: false,
    financiallyActive: true,
    legacyConversionStatus: null,
    generatedCardPurchaseId: null,
    wishlistItemId: null,
    notes: null,
    version: 1,
  }
}

/** A server with the given pages; a filter by type or by name matches nothing. */
function renderPage(...pages: Transaction[][]) {
  const server = { pages }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      let body: unknown = []
      if (url.pathname.endsWith('/transactions')) {
        const page = Number(url.searchParams.get('page') ?? 0)
        const none = url.searchParams.has('type') || url.searchParams.has('search')
        const total = server.pages.flat().length
        body = {
          content: none ? [] : (server.pages[page] ?? []),
          page,
          size: 1,
          totalElements: none ? 0 : total,
          totalPages: none ? 0 : server.pages.length,
        }
      }
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter>
          <TransactionsPage />
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  const readAgain = () => act(() => client.refetchQueries({ queryKey: ['transactions'] }))
  return { server, readAgain }
}

afterEach(() => {
  queue.vault = null
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const menuButton = (name: string) => screen.findByRole('button', { name: `Ações de ${name}` })
const item = (name: string) => screen.getByRole('menuitem', { name })
/** Longer than a frame: whatever a press schedules has run. */
const aFrame = () => act(() => new Promise((resolve) => setTimeout(resolve, 50)))

describe('o menu da linha', () => {
  it('abre só no clique, com o primeiro item em foco, e o mesmo botão fecha', async () => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    const button = await menuButton('Padaria')
    expect(button).toHaveAttribute('aria-haspopup', 'menu')

    fireEvent.pointerDown(button, { button: 0, pointerType: 'touch' })
    fireEvent.mouseDown(button, { button: 0 })
    await aFrame()
    expect(screen.queryByRole('menu')).toBeNull()
    fireEvent.mouseUp(button, { button: 0 })

    await user.click(button)
    expect(screen.getByRole('menu', { name: 'Ações de Padaria' })).toBeInTheDocument()
    expect(button).toHaveAttribute('aria-expanded', 'true')
    await waitFor(() => expect(item('Editar')).toHaveFocus())

    await user.click(button)
    await aFrame()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it.each([
    ['{Enter}', 'Editar'],
    [' ', 'Editar'],
    ['{ArrowDown}', 'Editar'],
    ['{ArrowUp}', 'Excluir'],
  ])('abre com %j no item %s', async (key, first) => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    ;(await menuButton('Padaria')).focus()

    await user.keyboard(key)

    await waitFor(() => expect(item(first)).toHaveFocus())
  })

  it('anda com as setas, Home, End e a letra inicial, e Esc volta ao botão', async () => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    const button = await menuButton('Padaria')
    button.focus()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(item('Editar')).toHaveFocus())

    for (const [key, name] of [
      ['{ArrowUp}', 'Excluir'],
      ['{ArrowDown}', 'Editar'],
      ['{End}', 'Excluir'],
      ['{Home}', 'Editar'],
      ['ex', 'Excluir'],
    ]) {
      await user.keyboard(key)
      await waitFor(() => expect(item(name)).toHaveFocus())
    }

    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await waitFor(() => expect(button).toHaveFocus())
  })

  it.each([
    [false, true],
    [true, false],
  ])('Tab (com shift: %s) sai do menu pelo botão (o navegador segue: %s)', async (shiftKey, movesOn) => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    const button = await menuButton('Padaria')
    await user.click(button)
    await waitFor(() => expect(item('Editar')).toHaveFocus())

    const notPrevented = fireEvent.keyDown(item('Editar'), { key: 'Tab', shiftKey })

    expect(notPrevented).toBe(movesOn)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await aFrame()
    expect(button).toHaveFocus()
  })

  it('some sem erro quando a lista é lida de novo sem a linha dele', async () => {
    const user = userEvent.setup()
    const failures = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { server, readAgain } = renderPage([transaction(1, 'Padaria'), transaction(2, 'Feira')])
    await user.click(await menuButton('Padaria'))
    expect(screen.getByRole('menu')).toBeInTheDocument()

    server.pages = [[transaction(2, 'Feira')]]
    await readAgain()

    await waitFor(() => expect(screen.queryByText('Padaria')).toBeNull())
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.getByRole('button', { name: 'Ações de Feira' })).toBeInTheDocument()
    expect(failures).not.toHaveBeenCalled()
  })
})

describe('os filtros e a fila offline', () => {
  it('um filtro sem resultado na página 2 diz isso, e "Limpar filtros" volta ao mês na página 1', async () => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')], [transaction(2, 'Feira')])
    await user.click(await screen.findByRole('button', { name: 'Próxima' }))
    await screen.findByText('Feira')

    await user.selectOptions(screen.getByRole('combobox', { name: 'Filtrar por tipo' }), 'INCOME')
    expect(await screen.findByText('Nada por aqui com esses filtros')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    expect(await screen.findByText('Padaria')).toBeInTheDocument()
    expect(screen.getByText('Página 1 de 2')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Filtrar por tipo' })).toHaveValue('')
  })

  it('uma alteração na fila segue marcada, com o aviso dos totais, quando a lista é lida de novo', async () => {
    const saved = transaction(1, 'Padaria')
    queue.vault = {
      entries: [
        {
          clientMutationId: 'm-1',
          resourceType: 'TRANSACTION',
          operation: 'UPDATE',
          status: 'PENDING',
          clientResourceId: '1',
          target: { serverId: 1, clientResourceId: '1' },
          baseVersion: 1,
          payload: {
            type: 'EXPENSE',
            amount: 95,
            description: 'Padaria',
            date: saved.date,
            categoryId: 1,
          },
          label: 'Padaria',
          createdAt: '2026-08-11T12:00:00.000Z',
          updatedAt: '2026-08-11T12:00:00.000Z',
          conflict: null,
        },
      ],
      mappings: [],
      counts: { total: 1 },
    }
    const { readAgain } = renderPage([saved])
    const row = async () => (await screen.findByText('Padaria')).closest('li') as HTMLElement
    const shown = async () => {
      expect(within(await row()).getByText('Pendente')).toBeInTheDocument()
      expect((await row()).querySelector('.tx-amount')?.textContent).toBe(formatMoney(-95, 'BRL'))
      expect(screen.getByRole('note')).toHaveTextContent('Alguns totais ainda não incluem')
    }
    await shown()

    await readAgain()

    await shown()
  })
})

describe('o alcance das peças novas', () => {
  it('marca a página e o menu, e deixa o formulário e a confirmação de fora', async () => {
    const user = userEvent.setup()
    renderPage([transaction(1, 'Padaria')])
    const button = await menuButton('Padaria')

    expect(screen.getByRole('heading', { name: 'Transações' }).closest('[data-kit]')).not.toBeNull()
    expect(button.closest('[data-kit]')).not.toBeNull()
    // The kit's 24px icon button.
    expect(button).toHaveClass('size-6')

    await user.click(button)
    expect(screen.getByRole('menu').closest('[data-kit]')).not.toBeNull()
    await user.click(item('Excluir'))
    const confirmation = await screen.findByRole('dialog', { name: 'Excluir transação' })
    expect(confirmation.closest('[data-kit]')).toBeNull()
    await user.click(within(confirmation).getByRole('button', { name: 'Cancelar' }))

    await user.click(screen.getByRole('button', { name: 'Nova transação' }))
    expect((await screen.findByRole('dialog')).closest('[data-kit]')).toBeNull()
  })
})
