import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PurchaseOption, WishlistItemDetail } from './types'
import WishlistItemPage from './WishlistItemPage'

/**
 * A delete confirmation may be closed while the request is still on its way.
 * Whatever the server then answers must still reach the page: a deleted item
 * leaves it, a refused delete shows its reason.
 */

// Set by a test to stand for "offline with the vault unlocked": writes queue.
const offline = vi.hoisted(() => ({ enqueue: null as null | ((request: unknown) => unknown) }))
vi.mock('../../offline/outbox/useOutbox', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../offline/outbox/useOutbox')>()
  return {
    ...actual,
    useOfflineOutbox: () => {
      const real = actual.useOfflineOutbox()
      return offline.enqueue ? { ...real, enabled: true, enqueue: offline.enqueue } : real
    },
  }
})

// The children are not under test and fetch on their own.
vi.mock('./price-history/PriceHistorySection', () => ({ default: () => null }))
vi.mock('./price-history/LocalPriceHistory', () => ({ default: () => null }))
vi.mock('./price-history/CaptureOptionPriceDialog', () => ({ default: () => null }))
vi.mock('./ExecutePurchaseDialog', () => ({ default: () => null }))
vi.mock('./AnalysisPanel', () => ({ default: () => null }))

const DETAIL = 'Recusa sintética do servidor.'

function option(id: number, merchant: string): PurchaseOption {
  return {
    id,
    merchant,
    kind: 'CASH',
    basePrice: 1000,
    shipping: 0,
    fees: 0,
    nominalCost: 1000,
    installmentCount: null,
    installmentAmount: null,
    creditCardId: null,
    creditCardName: null,
    notes: null,
    version: 1,
  }
}

const ITEM: WishlistItemDetail = {
  id: 7,
  name: 'Camera sintética',
  notes: null,
  category: null,
  currency: 'BRL',
  referencePrice: 1500,
  targetPrice: 900,
  priority: 'HIGH',
  desiredDate: null,
  status: 'PLANNING',
  options: [option(11, 'Loja A'), option(12, 'Loja B')],
  version: 2,
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

/** Every write stays pending until the test says how the server answered. */
function installApi() {
  let item = ITEM
  const writes: Array<{ succeed: () => Promise<void>; refuse: () => Promise<void> }> = []

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      const method = init?.method ?? 'GET'
      if (path === '/auth/csrf') return json({})
      if (method !== 'GET') {
        return new Promise<Response>((resolve) => {
          const answer = (response: () => Response) => async () => {
            await act(async () => resolve(response()))
          }
          writes.push({
            succeed: answer(() => {
              item = {
                ...item,
                options: item.options.filter((entry) => !path.endsWith(`/options/${entry.id}`)),
              }
              return new Response(null, { status: 204 })
            }),
            refuse: answer(() => json({ title: 'Conflito', status: 409, detail: DETAIL }, 409)),
          })
        })
      }
      if (path === '/wishlist/7') return json(item)
      return json({})
    }),
  )
  return { writes }
}

function ListStub() {
  const navigate = useNavigate()
  return (
    <>
      <p>Rota da lista de desejos</p>
      <button type="button" onClick={() => navigate(-1)}>
        Voltar
      </button>
    </>
  )
}

/** The person opened the item from the home page. */
function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/inicio', '/wishlist/7']}>
        <Routes>
          <Route path="/inicio" element={<p>Início</p>} />
          <Route path="/wishlist" element={<ListStub />} />
          <Route path="/wishlist/:id" element={<WishlistItemPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  offline.enqueue = null
  vi.unstubAllGlobals()
})

type Close = (dialog: HTMLElement) => unknown

const closeWithX: Close = (dialog) =>
  userEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))
/** Escape raises a cancelable `cancel` on a native dialog; jsdom has no such key handling. */
const closeWithEscape: Close = (dialog) =>
  fireEvent(dialog, new Event('cancel', { cancelable: true }))

const CLOSERS: Array<[string, Close]> = [
  ['X', closeWithX],
  ['Escape', closeWithEscape],
]

/** Presses the confirm button and waits until the request is on its way. */
async function send(title: string) {
  const dialog = screen.getByRole('dialog', { name: title })
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
  await within(dialog).findByRole('button', { name: 'Aguarde…' })
  return dialog
}

async function close(dialog: HTMLElement, how: Close) {
  await how(dialog)
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
}

async function askToDeleteItem() {
  await userEvent.click(await screen.findByRole('button', { name: 'Excluir' }))
}

describe('excluir o item e fechar a confirmação durante o envio', () => {
  it.each(CLOSERS)('%s e depois sucesso: sai da página', async (_name, how) => {
    const server = installApi()
    renderPage()
    await askToDeleteItem()
    await close(await send('Excluir item'), how)

    await server.writes[0].succeed()

    expect(await screen.findByText('Rota da lista de desejos')).toBeInTheDocument()
  })

  it.each(CLOSERS)('%s e depois recusa: o item fica, com o motivo', async (_name, how) => {
    const server = installApi()
    renderPage()
    await askToDeleteItem()
    await close(await send('Excluir item'), how)

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    expect(screen.getByRole('heading', { name: 'Camera sintética' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('reabrir durante o envio não perde a resposta', async () => {
    const server = installApi()
    renderPage()
    await askToDeleteItem()
    await close(await send('Excluir item'), closeWithX)
    await askToDeleteItem()

    await server.writes[0].succeed()

    expect(await screen.findByText('Rota da lista de desejos')).toBeInTheDocument()
  })
})

describe('voltar depois de excluir o item', () => {
  it('não volta para o item apagado', async () => {
    const server = installApi()
    renderPage()
    await askToDeleteItem()
    await send('Excluir item')
    await server.writes[0].succeed()
    await screen.findByText('Rota da lista de desejos')

    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))

    // The list took the item's place in history, so "back" goes to what came before it.
    expect(screen.getByText('Início')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Camera sintética' })).not.toBeInTheDocument()
  })

  it('só enfileirada (offline): o histórico continua como antes', async () => {
    installApi()
    renderPage()
    await screen.findByRole('heading', { name: 'Camera sintética' })
    offline.enqueue = async () => ({ queued: true, clientResourceId: '7', clientMutationId: null })
    await askToDeleteItem()
    const dialog = screen.getByRole('dialog', { name: 'Excluir item' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
    await screen.findByText('Rota da lista de desejos')

    await userEvent.click(screen.getByRole('button', { name: 'Voltar' }))

    expect(await screen.findByRole('heading', { name: 'Camera sintética' })).toBeInTheDocument()
  })
})

describe('excluir uma opção e fechar a confirmação durante o envio', () => {
  async function askToDeleteOption(merchant: string) {
    await userEvent.click(
      await screen.findByRole('button', { name: `Excluir opção de ${merchant}` }),
    )
  }

  async function sendFirst(how: Close) {
    await askToDeleteOption('Loja A')
    await close(await send('Excluir opção'), how)
  }

  it('recusa: o motivo aparece na página e some ao abrir de novo', async () => {
    const server = installApi()
    renderPage()
    await sendFirst(closeWithEscape)

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    await askToDeleteOption('Loja A')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('recusa: o motivo aparece na linha da opção', async () => {
    const server = installApi()
    renderPage()
    await sendFirst(closeWithX)

    await server.writes[0].refuse()

    expect(
      screen.getByRole('button', { name: 'Excluir opção de Loja A' }).closest('li'),
    ).toContainElement(await screen.findByRole('alert'))
  })

  it('a recusa de uma não aparece na confirmação de outra', async () => {
    const server = installApi()
    renderPage()
    await sendFirst(closeWithX)
    await askToDeleteOption('Loja B')

    await server.writes[0].refuse()

    expect(await screen.findByRole('alert')).toHaveTextContent(DETAIL)
    const dialog = screen.getByRole('dialog', { name: 'Excluir opção' })
    expect(dialog).not.toHaveTextContent(DETAIL)
    expect(dialog).toHaveTextContent('Loja B')
    // Closing the other confirmation keeps the first one's refusal, by name.
    await closeWithX(dialog)
    expect(screen.getByRole('alert')).toHaveTextContent('“Loja A”')
  })

  it('o sucesso de uma não fecha a confirmação de outra', async () => {
    const server = installApi()
    renderPage()
    await sendFirst(closeWithX)
    await askToDeleteOption('Loja B')

    await server.writes[0].succeed()

    await waitFor(() =>
      expect(
        screen.queryByRole('button', { name: 'Excluir opção de Loja A' }),
      ).not.toBeInTheDocument(),
    )
    expect(screen.getByRole('dialog', { name: 'Excluir opção' })).toHaveTextContent('Loja B')
  })
})
