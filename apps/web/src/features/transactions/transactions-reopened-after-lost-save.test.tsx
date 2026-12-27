import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api } from '../../lib/api'
import { ConnectionProvider, createQueryClient } from '../../offline/connection'
import TransactionsPage from './TransactionsPage'

/**
 * Windows app. A save is sent and its answer is lost. With the API still out,
 * a list the form never read cannot load: it says that, and nothing about
 * saving, since what was sent may have been recorded.
 */

const CATEGORY = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }
const NO_LIST = 'As categorias não carregaram porque o Finora não respondeu.'
const ROW = {
  id: 1, type: 'EXPENSE', amount: 40, currency: 'BRL', description: 'Aluguel', date: '2026-08-10',
  category: { id: 1, name: 'Alimentação', type: 'EXPENSE' }, account: null, paymentMethod: null,
  legacyCredit: false, financiallyActive: true, legacyConversionStatus: null,
  generatedCardPurchaseId: null, wishlistItemId: null, notes: null, version: 1,
}
const browserAgent = navigator.userAgent

let down = false

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  Object.defineProperty(navigator, 'userAgent', {
    value: 'Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36',
    configurable: true,
  })
  down = false
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (down) throw new TypeError('Failed to fetch')
      const url = String(input)
      // The write reaches the API, which stops right after.
      if (init?.method && init.method !== 'GET') {
        down = true
        throw new TypeError('Failed to fetch')
      }
      if (url.includes('/settings')) return json({ baseCurrency: 'BRL' })
      // Only the expense list is ever read: the income one fails once the API is out.
      if (url.includes('/categories')) {
        if (url.includes('INCOME')) throw new TypeError('Failed to fetch')
        return json([CATEGORY])
      }
      if (url.includes('/transactions')) {
        return json({ content: [ROW], page: 0, size: 20, totalElements: 1, totalPages: 1 })
      }
      return json([])
    }),
  )
})

afterEach(async () => {
  // A lost save is remembered until one like it is answered.
  vi.stubGlobal('fetch', vi.fn(async () => json({})))
  await api.post('/transactions', {})
  await api.put('/transactions/1', {})
  Object.defineProperty(navigator, 'userAgent', { value: browserAgent, configurable: true })
  document.cookie = 'XSRF-TOKEN=; expires=Thu, 01 Jan 1970 00:00:00 GMT'
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

function renderPage() {
  const client = createQueryClient({ queries: { retry: false, staleTime: 30_000 } })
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

describe('o formulário reaberto depois de um envio sem resposta', () => {
  it('diz que as categorias não carregaram e nada sobre ter salvo', async () => {
    const user = renderPage()
    await screen.findByText('Aluguel')
    await user.click(screen.getByRole('button', { name: 'Nova transação' }))
    let form = dialogNamed('Nova transação')
    await user.type(form.getByLabelText('Valor (BRL)'), '12,50')
    await user.type(form.getByLabelText('Descrição'), 'Café')
    await form.findByRole('option', { name: 'Alimentação' })
    await user.selectOptions(form.getByLabelText('Categoria'), 'Alimentação')
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    expect(await form.findByRole('alert')).toHaveTextContent('Não deu para confirmar se foi salvo.')
    await user.click(form.getByRole('button', { name: 'Fechar' }))
    // What was sent may have been recorded: the question cannot say otherwise.
    expect(screen.getByRole('alertdialog')).not.toHaveTextContent('não foram salvos')
    await user.click(screen.getByRole('button', { name: 'Descartar' }))

    await user.click(screen.getByRole('button', { name: 'Nova transação' }))
    form = dialogNamed('Nova transação')
    await user.click(form.getByRole('button', { name: 'Receita' }))

    expect(await form.findByText(NO_LIST)).toBeInTheDocument()
    expect(form.queryByRole('alert')).not.toBeInTheDocument()
    // Trying again sends nothing, and still cannot say that nothing was saved.
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    expect(form.getByText(NO_LIST)).toBeInTheDocument()
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/nada foi salvo/)
  })

  it('na edição, diz ao lado do campo que as categorias não carregaram e nada sobre ter salvo', async () => {
    const user = renderPage()
    const openEdit = async () => {
      await user.click(await screen.findByRole('button', { name: 'Ações de Aluguel' }))
      await user.click(await screen.findByRole('menuitem', { name: 'Editar' }))
      return dialogNamed('Editar transação')
    }
    let form = await openEdit()
    await form.findByRole('option', { name: 'Alimentação' })
    await user.click(form.getByRole('button', { name: 'Salvar alterações' }))
    expect(await form.findByRole('alert')).toHaveTextContent('Não deu para confirmar se foi salvo.')
    await user.click(form.getByRole('button', { name: 'Fechar' }))

    form = await openEdit()
    await user.click(form.getByRole('button', { name: 'Receita' }))

    expect(await form.findByText(NO_LIST)).toBeInTheDocument()
    expect(form.getByLabelText('Categoria')).toHaveAccessibleDescription(NO_LIST)
    expect(form.queryByRole('alert')).not.toBeInTheDocument()
    await user.click(form.getByRole('button', { name: 'Salvar alterações' }))
    expect(screen.getByRole('dialog')).not.toHaveTextContent(/nada foi salvo/)
  })
})
