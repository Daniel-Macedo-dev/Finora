import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import TransactionForm from './TransactionForm'
import type { Transaction, TransactionRequest } from './types'
import type { Category } from '../shared/types'

/**
 * The date is typed as dd/mm/aaaa (the native control follows the browser's
 * locale and can show mm/dd/yyyy on a pt-BR page); the request still carries
 * the ISO date the API reads.
 */

const CATEGORY: Category = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }

function mockApi() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const body = url.includes('/settings')
        ? { baseCurrency: 'BRL' }
        : url.includes('/categories')
          ? [CATEGORY]
          : []
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }),
  )
}

function renderForm(initial?: Transaction) {
  const onSubmit = vi.fn<(request: TransactionRequest) => void>()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TransactionForm
          initial={initial}
          busy={false}
          submitError={null}
          onSubmit={onSubmit}
          onCancel={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onSubmit, user: userEvent.setup() }
}

async function fillRest(user: ReturnType<typeof userEvent.setup>) {
  await screen.findByRole('option', { name: 'Alimentação' })
  await user.type(screen.getByLabelText('Descrição'), 'Almoço')
  await user.selectOptions(screen.getByLabelText('Categoria'), 'Alimentação')
  await user.type(screen.getByLabelText(/^Valor/), '12,34')
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('TransactionForm — campo de data', () => {
  it('é um campo de texto com a máscara dd/mm/aaaa, não o seletor nativo', () => {
    mockApi()
    renderForm()

    const field = screen.getByLabelText('Data') as HTMLInputElement
    expect(field.type).toBe('text')
    expect(field.placeholder).toBe('dd/mm/aaaa')
    expect(field.value).toMatch(/^\d{2}\/\d{2}\/\d{4}$/)
  })

  it('envia a data digitada em formato ISO', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)

    const field = screen.getByLabelText('Data')
    await user.clear(field)
    await user.type(field, '09122026')
    expect(field).toHaveValue('09/12/2026')
    await user.click(screen.getByRole('button', { name: 'Adicionar transação' }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0].date).toBe('2026-12-09')
  })

  it('aceita uma data colada com espaços em volta, sem perder o fim', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)

    const field = screen.getByLabelText('Data')
    await user.clear(field)
    await user.click(field)
    await user.paste(' 09/12/2026 ')
    expect(field).toHaveValue('09/12/2026')
    await user.click(screen.getByRole('button', { name: 'Adicionar transação' }))

    expect(onSubmit).toHaveBeenCalledTimes(1)
    expect(onSubmit.mock.calls[0][0].date).toBe('2026-12-09')
  })

  it('aceita uma data colada só com dígitos e com outro separador', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)

    const field = screen.getByLabelText('Data')
    await user.clear(field)
    await user.click(field)
    await user.paste('09-12-2026')
    // Left as pasted while the field has the focus, rewritten on leaving it.
    expect(field).toHaveValue('09-12-2026')
    await user.click(screen.getByRole('button', { name: 'Adicionar transação' }))
    expect(field).toHaveValue('09/12/2026')

    expect(onSubmit.mock.calls[0][0].date).toBe('2026-12-09')
  })

  it('recusa um ano anterior a 1900, em português, sem enviar', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)

    const field = screen.getByLabelText('Data')
    await user.clear(field)
    await user.type(field, '01011899')
    await user.click(screen.getByRole('button', { name: 'Adicionar transação' }))

    expect(await screen.findByText('Use uma data válida, como 09/12/2026.')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('recusa uma data que não existe, em português, sem enviar', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)

    const field = screen.getByLabelText('Data')
    await user.clear(field)
    await user.type(field, '31022026')
    await user.click(screen.getByRole('button', { name: 'Adicionar transação' }))

    expect(await screen.findByText('Use uma data válida, como 09/12/2026.')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('pede a data quando o campo está vazio', async () => {
    mockApi()
    const { onSubmit, user } = renderForm()
    await fillRest(user)

    await user.clear(screen.getByLabelText('Data'))
    await user.click(screen.getByRole('button', { name: 'Adicionar transação' }))

    expect(await screen.findByText('Informe a data.')).toBeTruthy()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('mostra a data de uma transação existente como dd/mm/aaaa', () => {
    mockApi()
    renderForm({
      id: 1,
      type: 'EXPENSE',
      amount: 10,
      currency: 'BRL',
      description: 'Compra sintética',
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
    })

    expect(screen.getByLabelText('Data')).toHaveValue('10/08/2026')
  })
})
