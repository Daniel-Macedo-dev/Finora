import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import GoalsPage from './GoalsPage'

/** The goal dialogs on the shared date and money fields. */

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })

const DETAIL = 'Recusa sintética do servidor.'

function mockApi() {
  const bodies: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') {
        bodies.push(JSON.parse(String(init.body)))
        return json({ title: 'Conflito', status: 409, detail: DETAIL }, 409)
      }
      return String(input).includes('/settings') ? json({ baseCurrency: 'BRL' }) : json([])
    }),
  )
  return bodies
}

async function openCreate() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <GoalsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await user.click((await screen.findAllByRole('button', { name: 'Nova meta' }))[0])
  const dialog = await screen.findByRole('dialog', { name: 'Nova meta' })
  return { user, dialog, form: within(dialog) }
}

/** Chromium's Esc: the keydown and, unless refused, the dialog's `cancel`. */
function pressEscape(dialog: HTMLElement) {
  if (!fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })) return
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  document.cookie = 'XSRF-TOKEN=; max-age=0'
})

/** A month of day buttons makes each query by role slow in jsdom. */
const SLOW = { timeout: 20_000 }

describe('os campos da meta', SLOW, () => {
  it('o dia escolhido no calendário conta como preenchido', async () => {
    mockApi()
    const { user, dialog, form } = await openCreate()

    await user.click(form.getByRole('button', { name: 'Abrir calendário' }))
    const grid = await screen.findByRole('grid')
    expect(dialog).toContainElement(grid)
    await user.click(within(grid).getAllByRole('button', { name: /\b10 de / })[0])
    await waitFor(() => expect(screen.queryByRole('grid')).toBeNull())
    expect(form.getByLabelText<HTMLInputElement>('Data alvo (opcional)').value).toMatch(/^10\/\d{2}\/\d{4}$/)

    pressEscape(dialog)

    expect(screen.getByRole('alertdialog', { name: 'Descartar o que você preencheu?' })).toBeInTheDocument()
  })

  it('um salvamento recusado deixa o texto digitado, e o pedido leva o que foi escrito', async () => {
    const bodies = mockApi()
    document.cookie = 'XSRF-TOKEN=token'
    const { user, form } = await openCreate()

    await user.type(form.getByLabelText('Nome da meta'), 'Viagem')
    await user.type(form.getByLabelText('Valor alvo (BRL)'), '1.500,50')
    await user.type(form.getByLabelText('Data alvo (opcional)'), '5/3/2029')
    await user.click(form.getByRole('button', { name: 'Criar meta' }))

    expect(await form.findByRole('alert')).toHaveTextContent(DETAIL)
    expect(bodies).toEqual([expect.objectContaining({ targetAmount: 1500.5, targetDate: '2029-03-05' })])
    expect(form.getByLabelText('Valor alvo (BRL)')).toHaveValue('1.500,50')
    expect(form.getByLabelText('Data alvo (opcional)')).toHaveValue('05/03/2029')
  })

  it('uma data ilegível recebe a mensagem da meta, sem pedido', async () => {
    const bodies = mockApi()
    const { user, form } = await openCreate()

    await user.type(form.getByLabelText('Nome da meta'), 'Viagem')
    await user.type(form.getByLabelText('Valor alvo (BRL)'), '10')
    await user.type(form.getByLabelText('Data alvo (opcional)'), '31022029')
    await user.click(form.getByRole('button', { name: 'Criar meta' }))

    expect(form.getByRole('alert')).toHaveTextContent(
      'Informe a data alvo como dia/mês/ano, por exemplo 15/06/2028.',
    )
    expect(bodies).toEqual([])
  })
})
