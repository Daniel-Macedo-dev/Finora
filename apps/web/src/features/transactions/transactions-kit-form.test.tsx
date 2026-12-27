import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../lib/month'
import { ConnectionProvider } from '../../offline/connection'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'

/**
 * What changes state in the form and in the delete confirmation: the calendar,
 * a second send and a second confirmation.
 */

const CATEGORY = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }
const DETAIL = 'Recusa sintética do servidor.'

const ROW: Transaction = {
  id: 1,
  type: 'EXPENSE',
  amount: 40,
  currency: 'BRL',
  description: 'Padaria',
  date: todayIso(),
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

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })

/** Every write stays pending until the test says how the server answered. */
const writes: Array<{ method: string; body: unknown; answer: (response: Response) => Promise<void> }> = []

beforeEach(() => {
  writes.length = 0
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      const method = init?.method ?? 'GET'
      if (method !== 'GET') {
        return new Promise<Response>((resolve) => {
          writes.push({
            method,
            body: init?.body ? JSON.parse(String(init.body)) : undefined,
            answer: (response) => act(async () => resolve(response)),
          })
        })
      }
      if (path === '/settings') return json({ baseCurrency: 'BRL' })
      if (path === '/categories') return json([CATEGORY])
      if (path === '/transactions') {
        return json({ content: [ROW], page: 0, size: 20, totalElements: 1, totalPages: 1 })
      }
      return json([])
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function openForm() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter>
          <TransactionsPage />
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await screen.findByText('Padaria')
  await user.click(screen.getByRole('button', { name: 'Nova transação' }))
  const dialog = screen.getByRole('dialog', { name: 'Nova transação' })
  const form = within(dialog)
  await form.findByRole('option', { name: 'Alimentação' })
  return { user, dialog, form }
}

async function fill(user: ReturnType<typeof userEvent.setup>, form: ReturnType<typeof within>) {
  await user.type(form.getByLabelText('Valor (BRL)'), '12,34')
  await user.type(form.getByLabelText('Descrição'), 'Almoço')
  await user.selectOptions(form.getByLabelText('Categoria'), '1')
}

/** Chromium's Esc: the keydown and, unless refused, the dialog's `cancel`. */
function pressEscape(dialog: HTMLElement) {
  if (!fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })) return
  const cancel = new Event('cancel', { cancelable: true })
  fireEvent(dialog, cancel)
}

const calendarOf = () => screen.queryByRole('grid')

/** A month of day buttons makes each query by role slow in jsdom. */
const SLOW = { timeout: 20_000 }

describe('o calendário do formulário', SLOW, () => {
  it('abre dentro do diálogo; Esc fecha só ele, e o Esc seguinte pergunta antes de descartar', async () => {
    const { user, dialog, form } = await openForm()
    await fill(user, form)
    const opener = form.getByRole('button', { name: 'Abrir calendário' })

    await user.click(opener)
    const grid = await screen.findByRole('grid')
    // On the body it would sit behind the modal dialog, inert.
    expect(dialog).toContainElement(grid)
    expect(grid.closest('[data-kit]')).not.toBeNull()
    await waitFor(() => expect(grid).toContainElement(document.activeElement as HTMLElement))

    pressEscape(dialog)
    await waitFor(() => expect(calendarOf()).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(opener).toHaveFocus())

    pressEscape(dialog)
    const question = await screen.findByRole('alertdialog', { name: 'Descartar o que você preencheu?' })
    await user.click(within(question).getByRole('button', { name: 'Continuar preenchendo' }))

    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(form.getByLabelText('Valor (BRL)')).toHaveValue('12,34')
    expect(form.getByLabelText('Descrição')).toHaveValue('Almoço')
    expect(opener).toHaveFocus()
  })

  it('o dia escolhido é escrito como dd/mm/aaaa e enviado como o digitado', async () => {
    const { user, form } = await openForm()
    await fill(user, form)
    const field = form.getByLabelText('Data')
    await user.clear(field)
    await user.type(field, '12032026')

    await user.click(form.getByRole('button', { name: 'Abrir calendário' }))
    // The calendar shows the month of what is typed.
    const grid = await screen.findByRole('grid', { name: 'março 2026' })
    await user.click(within(grid).getByRole('button', { name: /\b9 de março de 2026/ }))

    await waitFor(() => expect(calendarOf()).toBeNull())
    expect(field).toHaveValue('09/03/2026')
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0].body).toMatchObject({ date: '2026-03-09' })
  })

  it('escolher o dia já escolhido o mantém, e uma data inválida dá o mesmo erro de antes', async () => {
    const { user, form } = await openForm()
    await fill(user, form)
    const field = form.getByLabelText('Data')
    await user.clear(field)
    await user.type(field, '09032026')

    await user.click(form.getByRole('button', { name: 'Abrir calendário' }))
    await user.click(await screen.findByRole('button', { name: /\b9 de março de 2026/ }))
    await waitFor(() => expect(calendarOf()).toBeNull())
    expect(field).toHaveValue('09/03/2026')

    await user.clear(field)
    await user.type(field, '31022026')
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    expect(await form.findByText('Use uma data válida, como 09/12/2026.')).toBeInTheDocument()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(writes).toHaveLength(0)
  })
})

describe('um envio sem resposta', () => {
  it('prende os botões, e um segundo envio não manda nada', async () => {
    const { user, form } = await openForm()
    await fill(user, form)
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    const send = await form.findByRole('button', { name: 'Salvando…' })

    expect(send).toBeDisabled()
    expect(send).toHaveAttribute('type', 'submit')
    expect(form.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    expect(form.getByRole('button', { name: 'Fechar' })).toBeDisabled()
    await user.click(send)
    await user.type(form.getByLabelText('Descrição'), '{Enter}')

    expect(writes).toHaveLength(1)
  })
})

describe('excluir confirmado duas vezes', () => {
  it('manda um pedido só; recusado, o diálogo fica com o motivo', async () => {
    const { user, form } = await openForm()
    await user.click(form.getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Ações de Padaria' }))
    await user.click(screen.getByRole('menuitem', { name: 'Excluir' }))
    const confirmation = screen.getByRole('dialog', { name: 'Excluir transação' })

    await user.dblClick(within(confirmation).getByRole('button', { name: 'Excluir' }))

    expect(writes.map((write) => write.method)).toEqual(['DELETE'])
    await writes[0].answer(json({ title: 'Conflito', status: 409, detail: DETAIL }, 409))
    expect(await within(confirmation).findByRole('alert')).toHaveTextContent(DETAIL)
    expect(screen.getByRole('dialog', { name: 'Excluir transação' })).toBe(confirmation)
  })
})
