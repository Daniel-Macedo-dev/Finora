import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider } from '../../offline/connection'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'

/**
 * An expense is typed from the keyboard: the dialog opens on the amount, Tab
 * goes on from there, and closing gives the focus back to what opened it.
 */

const CATEGORY = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }

const ROW: Transaction = {
  id: 1,
  type: 'EXPENSE',
  amount: 40,
  currency: 'BRL',
  description: 'Padaria',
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

beforeEach(() => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.includes('/settings')
        ? { baseCurrency: 'BRL' }
        : url.includes('/categories')
          ? [CATEGORY]
          : url.includes('/transactions')
            ? { content: [ROW], page: 0, size: 20, totalElements: 1, totalPages: 1 }
            : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

function renderPage() {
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
  return userEvent.setup()
}

const dialogNamed = (name: string) => within(screen.getByRole('dialog', { name }))

describe('o foco no formulário de transação', () => {
  it('uma transação nova abre no valor e, ao fechar, devolve o foco a quem abriu', async () => {
    const user = renderPage()
    await screen.findByText('Padaria')
    const opener = screen.getByRole('button', { name: 'Nova transação' })

    await user.click(opener)
    expect(dialogNamed('Nova transação').getByLabelText('Valor (BRL)')).toHaveFocus()
    await user.click(dialogNamed('Nova transação').getByRole('button', { name: 'Fechar' }))
    expect(opener).toHaveFocus()

    await user.click(opener)
    expect(dialogNamed('Nova transação').getByLabelText('Valor (BRL)')).toHaveFocus()
    await user.click(dialogNamed('Nova transação').getByRole('button', { name: 'Cancelar' }))
    expect(opener).toHaveFocus()
  })

  it('a edição abre no valor, já selecionado, e devolve o foco ao menu da linha', async () => {
    const user = renderPage()
    const menu = await screen.findByRole('button', { name: 'Ações de Padaria' })

    await user.click(menu)
    await user.click(await screen.findByRole('menuitem', { name: 'Editar' }))
    const amount = dialogNamed('Editar transação').getByLabelText<HTMLInputElement>('Valor (BRL)')
    expect(amount).toHaveFocus()
    expect([amount.selectionStart, amount.selectionEnd]).toEqual([0, amount.value.length])
    // What is typed next is the new amount.
    await user.keyboard('55')
    expect(amount).toHaveValue('55')

    await user.click(dialogNamed('Editar transação').getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Descartar' }))
    expect(menu).toHaveFocus()
  })

  it('o Tab segue do valor até o botão de adicionar, na ordem da tela', async () => {
    const user = renderPage()
    await screen.findByText('Padaria')
    await user.click(screen.getByRole('button', { name: 'Nova transação' }))
    const form = dialogNamed('Nova transação')
    await form.findByRole('option', { name: 'Alimentação' })

    for (const stop of [
      form.getByLabelText('Moeda'),
      form.getByLabelText('Descrição'),
      form.getByLabelText('Categoria'),
      form.getByLabelText('Conta (opcional)'),
      form.getByLabelText('Forma de pagamento (opcional)'),
      form.getByRole('link', { name: 'Registre na área de Cartões' }),
      form.getByLabelText('Observações (opcional)'),
      form.getByRole('button', { name: 'Cancelar' }),
      form.getByRole('button', { name: 'Adicionar transação' }),
    ]) {
      await user.tab()
      expect(stop).toHaveFocus()
    }
  })
})
