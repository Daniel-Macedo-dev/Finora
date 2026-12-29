import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Category } from '../shared/types'

/**
 * Categories feed every select in the app, so this screen has to do three
 * things: keep income and expense apart, never lose a row on a refused delete,
 * and tell every list in the app to re-read after a change.
 */

const { apiGet, apiPost, apiPut, apiDelete } = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
  apiDelete: vi.fn(),
}))

vi.mock('../../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../lib/api')>()
  return { ...actual, api: { get: apiGet, post: apiPost, put: apiPut, delete: apiDelete } }
})

const { ApiError, NetworkError } = await import('../../lib/api')
const { default: CategoryManager } = await import('./CategoryManager')

const SALARY: Category = { id: 1, name: 'Salário', type: 'INCOME', active: true, isDefault: true }
const FREELANCE: Category = {
  id: 2,
  name: 'Freelance',
  type: 'INCOME',
  active: true,
  isDefault: false,
}
const GROCERIES: Category = {
  id: 3,
  name: 'Mercado',
  type: 'EXPENSE',
  active: true,
  isDefault: false,
}
const RENT: Category = { id: 4, name: 'Aluguel', type: 'EXPENSE', active: true, isDefault: true }
const OLD: Category = { id: 5, name: 'Antiga', type: 'EXPENSE', active: false, isDefault: false }

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
}

function renderManager(categories: unknown = [SALARY, FREELANCE, GROCERIES, RENT, OLD]) {
  apiGet.mockResolvedValue(categories)
  const client = newClient()
  const invalidate = vi.spyOn(client, 'invalidateQueries')
  render(
    <QueryClientProvider client={client}>
      <CategoryManager />
    </QueryClientProvider>,
  )
  return { client, invalidate }
}

function group(name: 'Receitas' | 'Despesas') {
  return screen.getByRole('group', { name })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  apiGet.mockReset()
  apiPost.mockReset()
  apiPut.mockReset()
  apiDelete.mockReset()
})

describe('CategoryManager: listing', () => {
  it('splits the categories into income and expense groups', async () => {
    renderManager()

    await screen.findByText('Mercado')
    const income = within(group('Receitas'))
    const expense = within(group('Despesas'))
    expect(income.getAllByRole('listitem')).toHaveLength(2)
    expect(income.getByText('Salário')).toBeInTheDocument()
    expect(income.getByText('Freelance')).toBeInTheDocument()
    expect(income.queryByText('Mercado')).toBeNull()
    expect(expense.getAllByRole('listitem')).toHaveLength(3)
    expect(expense.getByText('Mercado')).toBeInTheDocument()
    expect(expense.getByText('Aluguel')).toBeInTheDocument()
  })

  it('marks the default and the inactive ones in words, not colour', async () => {
    renderManager()

    await screen.findByText('Mercado')
    const salary = screen.getByText('Salário').closest('li') as HTMLElement
    expect(within(salary).getByText('Padrão')).toBeInTheDocument()
    const old = screen.getByText('Antiga').closest('li') as HTMLElement
    expect(within(old).getByText('Inativa')).toBeInTheDocument()
    const groceries = screen.getByText('Mercado').closest('li') as HTMLElement
    expect(within(groceries).queryByText('Padrão')).toBeNull()
    expect(within(groceries).queryByText('Inativa')).toBeNull()
  })

  it('gives every row action its own accessible name', async () => {
    renderManager()

    await screen.findByText('Mercado')
    expect(screen.getByRole('button', { name: 'Renomear Mercado' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Excluir Mercado' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Renomear Salário' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /^Renomear / })).toHaveLength(5)
  })

  it('says so when a group has no category', async () => {
    renderManager([GROCERIES])

    await screen.findByText('Mercado')
    expect(within(group('Receitas')).getByText(/nenhuma categoria de receita/i)).toBeInTheDocument()
    expect(within(group('Receitas')).queryAllByRole('listitem')).toHaveLength(0)
    expect(within(group('Despesas')).getAllByRole('listitem')).toHaveLength(1)
  })

  it('shows a loading state while the list is on its way', () => {
    apiGet.mockReturnValue(new Promise(() => undefined))
    render(
      <QueryClientProvider client={newClient()}>
        <CategoryManager />
      </QueryClientProvider>,
    )

    expect(screen.getByText('Carregando…')).toBeInTheDocument()
  })

  it('offers a retry when the list cannot be loaded, and recovers', async () => {
    apiGet.mockRejectedValueOnce(new NetworkError())
    apiGet.mockResolvedValue([GROCERIES])
    render(
      <QueryClientProvider client={newClient()}>
        <CategoryManager />
      </QueryClientProvider>,
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(/o finora não respondeu\. tente de novo/i)
    await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))

    expect(await screen.findByText('Mercado')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('does not crash when the endpoint answers with something that is not a list', async () => {
    renderManager({ baseCurrency: 'BRL' })

    expect(await screen.findByRole('group', { name: 'Receitas' })).toBeInTheDocument()
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)
  })

  it('does not crash when the request resolves with nothing', async () => {
    apiGet.mockResolvedValue(undefined)
    render(
      <QueryClientProvider client={newClient()}>
        <CategoryManager />
      </QueryClientProvider>,
    )

    expect(await screen.findByRole('alert')).toHaveTextContent(/erro inesperado/i)
    expect(screen.getByRole('button', { name: 'Tentar novamente' })).toBeInTheDocument()
  })

  it('wraps a very long name inside its row', async () => {
    const long = 'Contas '.repeat(8).trim() + 'X'.repeat(40)
    renderManager([{ ...GROCERIES, name: long.slice(0, 60) }])

    const name = await screen.findByText(long.slice(0, 60))
    expect(name).toHaveClass('category-name')
  })
})

describe('CategoryManager: creating', () => {
  it('sends the name and type, clears the field and refreshes every categories list', async () => {
    apiPost.mockResolvedValue({ id: 9, name: 'Bônus', type: 'INCOME', active: true, isDefault: false })
    const { invalidate } = renderManager()
    await screen.findByText('Mercado')

    await userEvent.type(screen.getByLabelText('Nome da nova categoria'), '  Bônus ')
    await userEvent.selectOptions(screen.getByLabelText('Tipo'), 'INCOME')
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar categoria' }))

    await waitFor(() => expect(apiPost).toHaveBeenCalledTimes(1))
    expect(apiPost).toHaveBeenCalledWith('/categories', { name: 'Bônus', type: 'INCOME' })
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['categories'] }))
    expect(await screen.findByRole('status')).toHaveTextContent('Categoria “Bônus” criada.')
    expect(screen.getByLabelText('Nome da nova categoria')).toHaveValue('')
    expect(screen.getByLabelText('Nome da nova categoria')).toHaveFocus()
  })

  it('creates an expense by default and with the Enter key', async () => {
    apiPost.mockResolvedValue({ ...GROCERIES, id: 10, name: 'Padaria' })
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.type(screen.getByLabelText('Nome da nova categoria'), 'Padaria{Enter}')

    await waitFor(() =>
      expect(apiPost).toHaveBeenCalledWith('/categories', { name: 'Padaria', type: 'EXPENSE' }),
    )
  })

  it('re-reads the list after a create, so the new row shows up', async () => {
    const server = [GROCERIES]
    apiGet.mockImplementation(() => Promise.resolve([...server]))
    apiPost.mockImplementation(() => {
      server.push({ ...FREELANCE, id: 11, name: 'Extras' })
      return Promise.resolve(server[server.length - 1])
    })
    render(
      <QueryClientProvider client={newClient()}>
        <CategoryManager />
      </QueryClientProvider>,
    )
    await screen.findByText('Mercado')

    await userEvent.type(screen.getByLabelText('Nome da nova categoria'), 'Extras')
    await userEvent.selectOptions(screen.getByLabelText('Tipo'), 'INCOME')
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar categoria' }))

    expect(await within(group('Receitas')).findByText('Extras')).toBeInTheDocument()
    expect(apiGet).toHaveBeenCalledTimes(2)
  })

  it('shows the server message when the name is already taken, and keeps what was typed', async () => {
    const message = 'Já existe uma categoria com esse nome para esse tipo.'
    apiPost.mockRejectedValue(new ApiError(422, 'Regra de negócio', message, 'CATEGORY_NAME_TAKEN'))
    const { invalidate } = renderManager()
    await screen.findByText('Mercado')

    await userEvent.type(screen.getByLabelText('Nome da nova categoria'), 'Mercado')
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar categoria' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByLabelText('Nome da nova categoria')).toHaveValue('Mercado')
    expect(screen.queryByRole('status')).toBeNull()
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('shows the validation messages of the server field by field', async () => {
    apiPost.mockRejectedValue(
      new ApiError(400, 'Dados inválidos', 'Dados inválidos.', 'VALIDATION_ERROR', [
        { field: 'name', message: 'O nome pode ter no máximo 60 caracteres.' },
        { field: 'type', message: 'Informe o tipo da categoria.' },
      ]),
    )
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.type(screen.getByLabelText('Nome da nova categoria'), 'Qualquer')
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar categoria' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('O nome pode ter no máximo 60 caracteres.')
    expect(alert).toHaveTextContent('Informe o tipo da categoria.')
  })

  it('refuses a blank name without calling the API', async () => {
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.type(screen.getByLabelText('Nome da nova categoria'), '   ')
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar categoria' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Informe o nome da categoria.')
    expect(apiPost).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Nome da nova categoria')).toHaveFocus()
  })

  it('caps the name at 60 characters in the field itself', async () => {
    renderManager()
    await screen.findByText('Mercado')

    expect(screen.getByLabelText('Nome da nova categoria')).toHaveAttribute('maxlength', '60')
  })

  it('blocks a second submit while the first is in flight', async () => {
    const pending = deferred<Category>()
    apiPost.mockReturnValue(pending.promise)
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.type(screen.getByLabelText('Nome da nova categoria'), 'Lazer')
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar categoria' }))

    const busy = await screen.findByRole('button', { name: 'Adicionando…' })
    expect(busy).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Excluir Mercado' })).toBeDisabled()
    await userEvent.type(screen.getByLabelText('Nome da nova categoria'), '{Enter}')
    expect(apiPost).toHaveBeenCalledTimes(1)

    pending.resolve({ ...GROCERIES, id: 12, name: 'Lazer' })
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Adicionar categoria' })).toBeEnabled(),
    )
  })

  it('says so when there is no connection', async () => {
    apiPost.mockRejectedValue(new NetworkError())
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.type(screen.getByLabelText('Nome da nova categoria'), 'Lazer')
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar categoria' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(/o finora não respondeu\. tente de novo/i)
  })
})

/**
 * A message belongs next to what the person just did. Above the lists it can end
 * up off-screen after deleting the last row of a long list, so it is placed by
 * what was acted on: the add form, the row, or (when the row is gone) the list.
 */
describe('CategoryManager: where the feedback appears', () => {
  const before = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

  it('answers a create right under the add form, before any list', async () => {
    apiPost.mockResolvedValue({ ...GROCERIES, id: 20, name: 'Padaria' })
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.type(screen.getByLabelText('Nome da nova categoria'), 'Padaria{Enter}')

    const status = await screen.findByRole('status')
    const form = screen.getByLabelText('Nome da nova categoria').closest('form') as HTMLElement
    expect(before(form, status)).toBe(true)
    expect(before(status, group('Receitas'))).toBe(true)
    expect(screen.queryByRole('group', { name: 'Receitas' })?.contains(status)).toBe(false)
  })

  it('shows a refused delete inside the row that was acted on', async () => {
    apiDelete.mockRejectedValue(
      new ApiError(422, 'Regra de negócio', 'Esta categoria possui transações.', 'CATEGORY_HAS_TRANSACTIONS'),
    )
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))

    const alert = await screen.findByRole('alert')
    expect(alert.closest('li')).toBe(screen.getByText('Mercado').closest('li'))
    expect(within(group('Receitas')).queryByRole('alert')).toBeNull()
  })

  it('shows a rename result inside the renamed row, and a refused one too', async () => {
    apiPut.mockResolvedValueOnce({ ...GROCERIES, name: 'Supermercado' })
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Mercado' }))
    const field = screen.getByLabelText('Novo nome de Mercado')
    await userEvent.clear(field)
    await userEvent.type(field, 'Supermercado{Enter}')

    const status = await screen.findByRole('status')
    expect(status.closest('li')).toContainElement(screen.getByRole('button', { name: 'Renomear Mercado' }))

    apiPut.mockRejectedValueOnce(new ApiError(422, 'Regra de negócio', 'Nome em uso.', 'CATEGORY_NAME_TAKEN'))
    await userEvent.click(screen.getByRole('button', { name: 'Renomear Salário' }))
    await userEvent.type(screen.getByLabelText('Novo nome de Salário'), '2{Enter}')

    const alert = await screen.findByRole('alert')
    expect(alert.closest('li')).toContainElement(screen.getByLabelText('Novo nome de Salário'))
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('answers a delete that worked under the heading of the list the row left', async () => {
    const server = [GROCERIES, RENT]
    apiGet.mockImplementation(() => Promise.resolve([...server]))
    apiDelete.mockImplementation(() => {
      server.shift()
      return Promise.resolve(undefined)
    })
    render(
      <QueryClientProvider client={newClient()}>
        <CategoryManager />
      </QueryClientProvider>,
    )
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))

    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent('Categoria “Mercado” excluída.')
    expect(group('Despesas')).toContainElement(status)
    expect(status.closest('li')).toBeNull()
    // The heading that takes focus and the answer to the delete are neighbours.
    expect(screen.getByRole('heading', { name: 'Despesas' })).toHaveFocus()
  })

  it('keeps a message in view when its row has gone elsewhere (404)', async () => {
    const server = [GROCERIES, RENT]
    apiGet.mockImplementation(() => Promise.resolve([...server]))
    apiDelete.mockImplementation(() => {
      server.shift()
      return Promise.reject(new ApiError(404, 'Não encontrado', 'Categoria não encontrada.'))
    })
    render(
      <QueryClientProvider client={newClient()}>
        <CategoryManager />
      </QueryClientProvider>,
    )
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))

    await waitFor(() => expect(screen.queryByText('Mercado')).toBeNull())
    expect(group('Despesas')).toContainElement(await screen.findByRole('alert'))
    expect(screen.getByRole('alert')).toHaveTextContent('Categoria não encontrada.')
  })
})

describe('CategoryManager: renaming', () => {
  it('sends the new name with the category own type and keeps active', async () => {
    apiPut.mockResolvedValue({ ...GROCERIES, name: 'Supermercado' })
    const { invalidate } = renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Mercado' }))
    const field = screen.getByLabelText('Novo nome de Mercado')
    expect(field).toHaveFocus()
    expect(field).toHaveValue('Mercado')
    await userEvent.clear(field)
    await userEvent.type(field, 'Supermercado')
    await userEvent.click(screen.getByRole('button', { name: 'Salvar nome' }))

    await waitFor(() => expect(apiPut).toHaveBeenCalledTimes(1))
    expect(apiPut).toHaveBeenCalledWith('/categories/3', {
      name: 'Supermercado',
      type: 'EXPENSE',
      active: true,
    })
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['categories'] }))
    expect(await screen.findByRole('status')).toHaveTextContent('Categoria renomeada para “Supermercado”.')
    expect(screen.queryByLabelText('Novo nome de Mercado')).toBeNull()
  })

  it('does not turn an inactive category back on', async () => {
    apiPut.mockResolvedValue({ ...OLD, name: 'Velha' })
    renderManager()
    await screen.findByText('Antiga')

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Antiga' }))
    const field = screen.getByLabelText('Novo nome de Antiga')
    await userEvent.clear(field)
    await userEvent.type(field, 'Velha{Enter}')

    await waitFor(() =>
      expect(apiPut).toHaveBeenCalledWith('/categories/5', {
        name: 'Velha',
        type: 'EXPENSE',
        active: false,
      }),
    )
  })

  it('cancels with Escape or the button, with no request, and returns focus to the row', async () => {
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Mercado' }))
    await userEvent.type(screen.getByLabelText('Novo nome de Mercado'), 'zzz')
    await userEvent.keyboard('{Escape}')

    expect(apiPut).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Novo nome de Mercado')).toBeNull()
    expect(screen.getByText('Mercado')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Renomear Mercado' })).toHaveFocus()

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar renomeação' }))
    expect(apiPut).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Novo nome de Mercado')).toBeNull()
  })

  it('does not call the API when the name did not change', async () => {
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Salvar nome' }))

    expect(apiPut).not.toHaveBeenCalled()
    expect(screen.queryByLabelText('Novo nome de Mercado')).toBeNull()
  })

  it('keeps the field open and shows the message when the new name is taken', async () => {
    const message = 'Já existe uma categoria com esse nome para esse tipo.'
    apiPut.mockRejectedValue(new ApiError(422, 'Regra de negócio', message, 'CATEGORY_NAME_TAKEN'))
    const { invalidate } = renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Mercado' }))
    const field = screen.getByLabelText('Novo nome de Mercado')
    await userEvent.clear(field)
    await userEvent.type(field, 'Aluguel{Enter}')

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
    expect(screen.getByLabelText('Novo nome de Mercado')).toHaveValue('Aluguel')
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('shows the type message if the server refuses a type change', async () => {
    const message = 'O tipo de uma categoria não pode ser alterado.'
    apiPut.mockRejectedValue(new ApiError(422, 'Regra de negócio', message, 'CATEGORY_TYPE_IMMUTABLE'))
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Mercado' }))
    await userEvent.type(screen.getByLabelText('Novo nome de Mercado'), ' 2{Enter}')

    expect(await screen.findByRole('alert')).toHaveTextContent(message)
  })

  it('refuses a blank new name without calling the API', async () => {
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Mercado' }))
    await userEvent.clear(screen.getByLabelText('Novo nome de Mercado'))
    await userEvent.click(screen.getByRole('button', { name: 'Salvar nome' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Informe o nome da categoria.')
    expect(apiPut).not.toHaveBeenCalled()
  })
})

describe('CategoryManager: the words and places of each state', () => {
  it('offers Despesa first, then Receita, under "Tipo"', async () => {
    renderManager()
    await screen.findByText('Mercado')

    const options = within(screen.getByRole('combobox', { name: 'Tipo' })).getAllByRole('option')
    expect(options.map((option) => option.textContent)).toEqual(['Despesa', 'Receita'])
  })

  it('returns focus to the name after a refused create', async () => {
    apiPost.mockRejectedValue(new ApiError(422, 'Regra de negócio', 'Nome em uso.', 'CATEGORY_NAME_TAKEN'))
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.type(screen.getByLabelText('Nome da nova categoria'), 'Mercado')
    await userEvent.click(screen.getByRole('button', { name: 'Adicionar categoria' }))

    await screen.findByRole('alert')
    expect(screen.getByLabelText('Nome da nova categoria')).toHaveFocus()
  })

  it('says it is saving a new name, then puts focus on the rename button', async () => {
    const pending = deferred<Category>()
    apiPut.mockReturnValue(pending.promise)
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Mercado' }))
    await userEvent.type(screen.getByLabelText('Novo nome de Mercado'), '2{Enter}')
    expect(await screen.findByRole('button', { name: 'Salvando…' })).toBeDisabled()

    pending.resolve({ ...GROCERIES, name: 'Mercado2' })
    await screen.findByRole('status')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Renomear Mercado' })).toHaveFocus())
  })

  it('shows a blank new name inside the row, and Cancel returns focus to the row', async () => {
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Mercado' }))
    const field = screen.getByLabelText('Novo nome de Mercado')
    await userEvent.clear(field)
    await userEvent.click(screen.getByRole('button', { name: 'Salvar nome' }))
    expect((await screen.findByRole('alert')).closest('li')).toContainElement(field)

    await userEvent.click(screen.getByRole('button', { name: 'Cancelar renomeação' }))
    expect(screen.getByRole('button', { name: 'Renomear Mercado' })).toHaveFocus()
  })

  it('does nothing on Enter or Space over a blocked delete', async () => {
    apiDelete.mockRejectedValue(
      new ApiError(422, 'Regra de negócio', 'Possui transações.', 'CATEGORY_HAS_TRANSACTIONS'),
    )
    renderManager()
    await screen.findByText('Mercado')
    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))
    await screen.findByRole('alert')

    expect(screen.getByRole('button', { name: 'Excluir Mercado' })).toHaveFocus()
    await userEvent.keyboard('{Enter}')
    await userEvent.keyboard(' ')

    expect(screen.queryByRole('group', { name: /Excluir a categoria/ })).toBeNull()
    expect(apiDelete).toHaveBeenCalledTimes(1)
  })

  it('counts a list of several own, and of several default categories', async () => {
    renderManager([SALARY, { ...SALARY, id: 6, name: 'Renda' }, GROCERIES, OLD])
    await screen.findByText('Mercado')

    expect(within(group('Receitas')).getByText('2 categorias · todas padrão')).toBeInTheDocument()
    expect(within(group('Despesas')).getByText('2 categorias')).toBeInTheDocument()
  })

  it('says in full what to do with an empty list, of either type', async () => {
    renderManager([])

    expect(
      await screen.findByText('Nenhuma categoria de receita. Use o formulário acima para criar a primeira.'),
    ).toBeInTheDocument()
    expect(
      screen.getByText('Nenhuma categoria de despesa. Use o formulário acima para criar a primeira.'),
    ).toBeInTheDocument()
  })
})

describe('CategoryManager: the default marker', () => {
  it('says "padrão" once per list, in the caption, instead of on every row', async () => {
    renderManager()
    await screen.findByText('Mercado')

    expect(within(group('Receitas')).getByText('2 categorias · 1 padrão')).toBeInTheDocument()
    expect(within(group('Despesas')).getByText('3 categorias · 1 padrão')).toBeInTheDocument()
    // No row carries a visible "Padrão" chip; the default rows are the ones
    // without a marker, and the odd ones out say what they are.
    for (const chip of document.querySelectorAll('.badge')) {
      expect(chip).not.toHaveTextContent('Padrão')
    }
    const freelance = screen.getByText('Freelance').closest('li') as HTMLElement
    expect(within(freelance).getByText('Personalizada')).toBeInTheDocument()
    const salary = screen.getByText('Salário').closest('li') as HTMLElement
    expect(within(salary).queryByText('Personalizada')).toBeNull()
  })

  it('needs no marker at all when every category of a list is a default', async () => {
    renderManager([SALARY, RENT])
    await screen.findByText('Aluguel')

    expect(within(group('Receitas')).getByText('1 categoria · padrão')).toBeInTheDocument()
    expect(within(group('Despesas')).getByText('1 categoria · padrão')).toBeInTheDocument()
    expect(screen.queryByText('Personalizada')).toBeNull()
  })

  it('reads a list of only own categories as a plain count', async () => {
    renderManager([FREELANCE, GROCERIES])
    await screen.findByText('Mercado')

    expect(within(group('Receitas')).getByText('1 categoria')).toBeInTheDocument()
    expect(screen.queryByText('Personalizada')).toBeNull()
  })
})

describe('CategoryManager: a delete the server refused', () => {
  it('turns the delete button into an aria-disabled one that says why, and does not reopen the confirmation', async () => {
    apiDelete.mockRejectedValue(
      new ApiError(422, 'Regra de negócio', 'Esta categoria possui transações.', 'CATEGORY_HAS_TRANSACTIONS'),
    )
    renderManager()
    await screen.findByText('Mercado')
    expect(screen.getByRole('button', { name: 'Excluir Mercado' })).not.toHaveAttribute('aria-disabled')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))
    await screen.findByRole('alert')

    const blocked = screen.getByRole('button', { name: 'Excluir Mercado' })
    expect(blocked).toHaveAttribute('aria-disabled', 'true')
    expect(blocked).toHaveAccessibleDescription('Não pode ser excluída: a categoria tem transações.')
    expect(blocked).toHaveAttribute('title', 'Não pode ser excluída: a categoria tem transações.')
    // Still reachable by keyboard, so the reason can be read.
    expect(blocked).toHaveFocus()

    await userEvent.click(blocked)
    expect(screen.queryByRole('group', { name: /Excluir a categoria/ })).toBeNull()
    expect(apiDelete).toHaveBeenCalledTimes(1)
    // The others are untouched.
    expect(screen.getByRole('button', { name: 'Excluir Aluguel' })).not.toHaveAttribute('aria-disabled')
  })

  it('does not block a category over some other failure', async () => {
    apiDelete.mockRejectedValue(new NetworkError())
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))
    await screen.findByRole('alert')

    expect(screen.getByRole('button', { name: 'Excluir Mercado' })).not.toHaveAttribute('aria-disabled')
  })
})

describe('CategoryManager: the rename row', () => {
  it('keeps the field, Save and Cancel in one form, in that order', async () => {
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Renomear Mercado' }))
    const field = screen.getByLabelText('Novo nome de Mercado')
    const form = field.closest('form') as HTMLElement
    const controls = Array.from(form.querySelectorAll('input, button'))

    expect(controls).toHaveLength(3)
    expect(controls[0]).toBe(field)
    expect(controls[1]).toHaveTextContent('Salvar nome')
    expect(controls[2]).toHaveTextContent('Cancelar')
    expect(controls[2]).toHaveAccessibleName('Cancelar renomeação')
  })
})

describe('CategoryManager: deleting', () => {
  it('asks for confirmation first and does not call the API until it is given', async () => {
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))

    const confirm = screen.getByRole('group', { name: 'Excluir a categoria “Mercado”?' })
    expect(confirm).toHaveTextContent(/não pode ser desfeita/i)
    expect(apiDelete).not.toHaveBeenCalled()
    expect(within(confirm).getByRole('button', { name: 'Cancelar exclusão' })).toHaveFocus()
  })

  it('keeps the category when the exclusion is cancelled', async () => {
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancelar exclusão' }))

    expect(apiDelete).not.toHaveBeenCalled()
    expect(screen.getByText('Mercado')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: /Excluir a categoria/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Excluir Mercado' })).toHaveFocus()
  })

  it('deletes after the confirmation, refreshes the lists and announces it', async () => {
    const server = [GROCERIES, RENT]
    apiGet.mockImplementation(() => Promise.resolve([...server]))
    apiDelete.mockImplementation(() => {
      server.shift()
      return Promise.resolve(undefined)
    })
    const client = newClient()
    const invalidate = vi.spyOn(client, 'invalidateQueries')
    render(
      <QueryClientProvider client={client}>
        <CategoryManager />
      </QueryClientProvider>,
    )
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))

    await waitFor(() => expect(apiDelete).toHaveBeenCalledWith('/categories/3'))
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ['categories'] }))
    await waitFor(() => expect(screen.queryByText('Mercado')).toBeNull())
    expect(await screen.findByRole('status')).toHaveTextContent('Categoria “Mercado” excluída.')
    expect(screen.getByText('Aluguel')).toBeInTheDocument()
  })

  it('keeps the row and shows the server message when the category is in use', async () => {
    const message =
      'Esta categoria possui transações e não pode ser excluída. Desative a categoria para preservá-la no histórico.'
    apiDelete.mockRejectedValue(
      new ApiError(422, 'Regra de negócio', message, 'CATEGORY_HAS_TRANSACTIONS'),
    )
    const { invalidate } = renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent(message)
    expect(screen.getByText('Mercado')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: /Excluir a categoria/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Excluir Mercado' })).toHaveFocus()
    expect(screen.queryByRole('status')).toBeNull()
    expect(invalidate).not.toHaveBeenCalled()
  })

  it('refreshes the lists when the category is already gone (404)', async () => {
    apiDelete.mockRejectedValue(new ApiError(404, 'Não encontrado', 'Categoria não encontrada.'))
    const { invalidate } = renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Categoria não encontrada.')
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['categories'] })
  })

  it('moves focus to the list heading when the category is already gone (404)', async () => {
    apiDelete.mockRejectedValue(new ApiError(404, 'Não encontrado', 'Categoria não encontrada.'))
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Categoria não encontrada.')
    expect(screen.getByRole('heading', { name: 'Despesas' })).toHaveFocus()
  })

  it('blocks a second confirmation while the delete is in flight', async () => {
    const pending = deferred<undefined>()
    apiDelete.mockReturnValue(pending.promise)
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))

    const busy = await screen.findByRole('button', { name: 'Excluindo…' })
    expect(busy).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Cancelar exclusão' })).toBeDisabled()
    expect(apiDelete).toHaveBeenCalledTimes(1)

    pending.resolve(undefined)
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Excluindo…' })).toBeNull())
  })

  it('shows only one confirmation at a time and drops a stale error when a new action starts', async () => {
    apiDelete.mockRejectedValue(
      new ApiError(422, 'Regra de negócio', 'Esta categoria possui transações.', 'CATEGORY_HAS_TRANSACTIONS'),
    )
    renderManager()
    await screen.findByText('Mercado')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Mercado' }))
    await userEvent.click(screen.getByRole('button', { name: 'Confirmar exclusão' }))
    await screen.findByRole('alert')

    await userEvent.click(screen.getByRole('button', { name: 'Excluir Aluguel' }))
    expect(screen.queryByRole('alert')).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Excluir Salário' }))
    expect(screen.getAllByRole('group', { name: /Excluir a categoria/ })).toHaveLength(1)
  })
})
