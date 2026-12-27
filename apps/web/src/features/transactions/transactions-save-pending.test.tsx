import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NetworkError } from '../../lib/api'
import { ConnectionProvider, createQueryClient, reportApiReachability } from '../../offline/connection'
import TransactionDialog from './TransactionDialog'
import type { Transaction } from './types'

/** The offline copy's state, which picks the wording of the form's refusal. */
const vault = vi.hoisted(() => ({ state: null as string | null }))
vi.mock('../../offline/VaultProvider', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../offline/VaultProvider')>()),
  useOptionalVault: () => (vault.state ? { state: vault.state, entries: [], mappings: [] } : null),
}))

/** Chromium's Esc: the keydown and, unless refused, `cancel` and the native close. */
function pressEscape(dialog: HTMLElement, { refusable = true } = {}) {
  if (!fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })) return
  const cancel = new Event('cancel', { cancelable: refusable })
  fireEvent(dialog, cancel)
  if (!cancel.defaultPrevented) act(() => (dialog as HTMLDialogElement).close())
}

/** A new transaction that Finora has not answered yet cannot be left behind. */

const LOST = 'Não deu para confirmar se foi salvo. Confira antes de tentar de novo.'
const REFUSED = 'A categoria está arquivada.'
const NAME = 'Nova transação'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const server = {
  down: false,
  posted: 0,
  answer: null as null | ((response: Response) => void),
}

beforeEach(() => {
  Object.assign(server, { down: false, posted: 0, answer: null })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).replace(/^\/api/, '').split('?')[0]
      if (server.down) throw new TypeError('Failed to fetch')
      if ((init?.method ?? 'GET') !== 'GET') {
        server.posted += 1
        return new Promise<Response>((resolve) => (server.answer = resolve))
      }
      if (path === '/categories') return json([{ id: 1, name: 'Alimentação', type: 'EXPENSE', active: true }])
      if (path === '/settings') return json({ baseCurrency: 'BRL' })
      if (path === '/accounts') return json([])
      return json({})
    }),
  )
})

afterEach(() => {
  vault.state = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

function Harness({ editing }: { editing?: Transaction }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>Anotar gasto</button>
      <TransactionDialog open={open} editing={editing} onClose={() => setOpen(false)} />
    </>
  )
}

function show(editing?: Transaction) {
  const client = createQueryClient({ queries: { retry: false } })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter>
          <Harness editing={editing} />
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  return client
}

const RECORD: Transaction = {
  id: 7, type: 'EXPENSE', amount: 40, currency: 'BRL', description: 'Mercado', date: '2031-03-12',
  category: { id: 1, name: 'Alimentação' }, account: null, paymentMethod: null, legacyCredit: false,
  notes: null, createdAt: '2031-03-12T12:00:00Z', version: 0,
} as unknown as Transaction

async function send(editing?: Transaction) {
  const user = userEvent.setup()
  const client = show(editing)
  await user.click(screen.getByRole('button', { name: 'Anotar gasto' }))
  const form = within(screen.getByRole('dialog', { name: editing ? 'Editar transação' : NAME }))
  await form.findByRole('option', { name: 'Alimentação' })
  if (!editing) {
    await user.type(form.getByLabelText('Valor (BRL)'), '40')
    await user.type(form.getByLabelText('Descrição'), 'Mercado')
    await user.selectOptions(form.getByLabelText('Categoria'), '1')
  }
  await user.click(
    form.getByRole('button', { name: editing ? 'Salvar alterações' : 'Adicionar transação' }),
  )
  await form.findByRole('button', { name: 'Salvando…' })
  await waitFor(() => expect(server.posted).toBe(1))
  return { user, form, client }
}

/** Finora stops answering, in the browser. */
function goSilent() {
  server.down = true
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
  act(() => reportApiReachability(false))
}

const asWindowsApp = () =>
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 Electron/40.0')

async function tryToLeave(user: ReturnType<typeof userEvent.setup>) {
  const dialog = screen.getByRole('dialog', { name: NAME })
  pressEscape(dialog)
  pressEscape(dialog, { refusable: false })
  await user.click(within(dialog).getByRole('button', { name: 'Fechar' }))
  await user.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
}

describe('a new transaction still being answered', () => {
  it('keeps its dialog through Esc, Fechar and Cancelar, and is sent once', async () => {
    const { user } = await send()

    await tryToLeave(user)

    expect(screen.getByRole('dialog', { name: NAME })).toBeInTheDocument()
    expect(server.posted).toBe(1)
  })

  it('shows a refusal in the same dialog, values intact, and can be closed again', async () => {
    const { user, form } = await send()
    await tryToLeave(user)

    await act(async () => server.answer!(json({ detail: REFUSED }, 422)))

    expect(await form.findByRole('alert')).toHaveTextContent(REFUSED)
    expect(form.getByLabelText('Descrição')).toHaveValue('Mercado')
    await user.click(form.getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Descartar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('can be left once Finora stops answering, and opens clean again', async () => {
    const { user, form } = await send()

    goSilent()

    expect(form.getByRole('alert')).toHaveTextContent(LOST)
    expect(form.queryByText(/não dá para salvar agora/)).not.toBeInTheDocument()
    await user.click(form.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    server.down = false
    act(() => reportApiReachability(true))
    await user.click(screen.getByRole('button', { name: 'Anotar gasto' }))
    const again = within(screen.getByRole('dialog', { name: NAME }))
    expect(again.getByRole('button', { name: 'Adicionar transação' })).toBeEnabled()
    expect(again.queryByRole('alert')).not.toBeInTheDocument()
  })
})

/** Each copy state the web app refuses a save in, with what only it says. */
const REFUSALS: Array<[string | null, string]> = [
  [null, 'O Finora não está respondendo: não dá para salvar agora.'],
  ['ABSENT', 'este computador não tem cópia offline: não dá para salvar agora.'],
  ['LOCKED', 'e a cópia offline está bloqueada.'],
  ['CORRUPTED', 'e a cópia offline está bloqueada.'],
  ['UNLOCKED_ONLINE', 'ela não recebe lançamentos agora.'],
]

const FORMS: Array<[string, Transaction | undefined]> = [
  ['a new transaction', undefined],
  ['an edit', RECORD],
]

describe.each(FORMS)('what %s says while Finora does not answer', (_what, editing) => {
  const title = editing ? 'Editar transação' : NAME

  it.each(REFUSALS)('copy %s: only that the save is unconfirmed, while it is out', async (state) => {
    vault.state = state
    const { form } = await send(editing)

    goSilent()

    expect(form.getByRole('alert')).toHaveTextContent(LOST)
    expect(form.queryByText(/salve quando o Finora responder/)).not.toBeInTheDocument()
  })

  it.each(REFUSALS)('copy %s: the refusal, when nothing is being saved', async (state, wording) => {
    vault.state = state
    const user = userEvent.setup()
    show(editing)
    goSilent()

    await user.click(screen.getByRole('button', { name: 'Anotar gasto' }))

    const form = within(screen.getByRole('dialog', { name: title }))
    expect(form.getByRole('alert')).toHaveTextContent(wording)
    expect(form.queryByText(LOST)).not.toBeInTheDocument()
  })

  // The Windows app words it from the list that would not load: switching the
  // type during the save asks for a list it does not have.
  it('in the Windows app, never that nothing was saved, while it is out', async () => {
    asWindowsApp()
    const { user, form, client } = await send(editing)
    server.down = true
    act(() => reportApiReachability(false))

    await user.click(form.getByRole('button', { name: 'Receita' }))
    await waitFor(() =>
      expect(
        client.getQueryCache().getAll().some((query) => query.state.error instanceof NetworkError),
      ).toBe(true),
    )

    expect(form.getByRole('alert')).toHaveTextContent(LOST)
    expect(form.queryByText(/nada foi salvo/)).not.toBeInTheDocument()
  })

  it('in the Windows app, that nothing was saved, when nothing is being saved', async () => {
    asWindowsApp()
    const user = userEvent.setup()
    show(editing)
    server.down = true

    await user.click(screen.getByRole('button', { name: 'Anotar gasto' }))

    const form = within(screen.getByRole('dialog', { name: title }))
    expect(await form.findByRole('alert')).toHaveTextContent(
      'O Finora não respondeu: nada foi salvo.',
    )
  })
})
