import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import CommitmentsPage from './CommitmentsPage'
import type { Commitment } from './types'
import { ConnectionProvider } from '../../offline/connection'

/**
 * Deleting, pausing or resuming a recurring commitment may be refused by the API
 * (409/422, RFC 9457 problem detail in pt-BR). The reason must be shown next to
 * the control that failed, the commitment must stay on screen, and the success
 * path (dialog closed, status badge changed) must not happen.
 */

const DELETE_DETAIL =
  'Este recorrente já tem ocorrências executadas e não pode ser excluído. Pause ou encerre.'
const TOGGLE_DETAIL = 'Não foi possível alterar o recorrente: ele foi modificado em outra sessão.'

const COMMITMENT: Commitment = {
  id: 5,
  description: 'Academia',
  amount: 100,
  currency: 'BRL',
  category: { id: 1, name: 'Assinaturas', type: 'EXPENSE' },
  cadence: 'MONTHLY',
  dueDay: 5,
  startDate: '2026-01-05',
  endDate: null,
  active: true,
  paymentMethod: null,
  nextDueDate: null,
  executionMode: 'MANUAL',
  targetKind: 'PROJECTION_ONLY',
  accountId: null,
  accountName: null,
  creditCardId: null,
  creditCardName: null,
  installmentCount: 1,
  legacyProjectionOnly: false,
  failedOccurrences: 0,
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

function mockApi(status: number) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'DELETE') {
      return json({ type: 'about:blank', title: 'Conflito', status, detail: DELETE_DETAIL }, status)
    }
    if (init?.method === 'POST' && /\/commitments\/5\/(pause|resume)$/.test(url)) {
      return json({ type: 'about:blank', title: 'Conflito', status, detail: TOGGLE_DETAIL }, status)
    }
    if (url.includes('/commitments/upcoming')) {
      return json({ from: '2026-03-01', to: '2026-06-01', totals: { byCurrency: {} }, items: [] })
    }
    if (url.includes('/occurrences')) return json({ from: '', to: '', occurrences: [] })
    if (url.includes('/commitments')) return json([COMMITMENT])
    return json([])
  })
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter>
          <CommitmentsPage />
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
}

function callsTo(fetchMock: ReturnType<typeof mockApi>, method: string) {
  return fetchMock.mock.calls.filter(([, init]) => init?.method === method)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Chooses the bill's row and returns its panel. */
async function choose(description: string) {
  await userEvent.click(
    await screen.findByRole('button', { name: `Ocorrências de ${description}` }),
  )
  return screen.getByRole('region', { name: `Ocorrências de ${description}` })
}

/** The bill's actions live in a labelled menu in its panel: open it. */
async function openMenu(description: string) {
  const panel = await choose(description)
  const trigger = within(panel).getByRole('button', { name: `Mais ações de ${description}` })
  await userEvent.click(trigger)
  return trigger
}

/** Opens the menu of a bill and picks one item by its visible text. */
async function chooseAction(description: string, item: string) {
  const trigger = await openMenu(description)
  await userEvent.click(screen.getByRole('menuitem', { name: item }))
  return trigger
}

const panelOf = (trigger: HTMLElement) => trigger.closest('section') as HTMLElement

const rowOf = (description: string) =>
  screen.getByRole('button', { name: `Ocorrências de ${description}` }).closest('li') as HTMLElement

describe.each([409, 422])('excluir recorrente recusado pela API (%i)', (status) => {
  it('mostra o motivo no diálogo, mantém o diálogo aberto e o recorrente na tela', async () => {
    const fetchMock = mockApi(status)
    renderPage()
    await chooseAction('Academia', 'Excluir')
    const dialog = await screen.findByRole('dialog', { name: 'Excluir recorrente' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(DELETE_DETAIL)
    expect(callsTo(fetchMock, 'DELETE')).toHaveLength(1)
    expect(screen.getByRole('dialog', { name: 'Excluir recorrente' })).toBeInTheDocument()
    expect(screen.getByText('Academia', { selector: '.commitment-description' })).toBeInTheDocument()
  })

  it('não repete o aviso antigo quando o diálogo é reaberto', async () => {
    mockApi(status)
    renderPage()
    await chooseAction('Academia', 'Excluir')
    const dialog = await screen.findByRole('dialog', { name: 'Excluir recorrente' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
    await within(dialog).findByRole('alert')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    await chooseAction('Academia', 'Excluir')
    const reopened = await screen.findByRole('dialog', { name: 'Excluir recorrente' })
    expect(within(reopened).queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe.each([409, 422])('pausar recorrente recusado pela API (%i)', (status) => {
  it('mostra o motivo no painel do recorrente e não troca o estado para pausado', async () => {
    const fetchMock = mockApi(status)
    renderPage()
    const trigger = await chooseAction('Academia', 'Pausar')
    const panel = panelOf(trigger)

    expect(await within(panel).findByRole('alert')).toHaveTextContent(TOGGLE_DETAIL)
    expect(
      callsTo(fetchMock, 'POST').filter(([url]) => String(url).endsWith('/commitments/5/pause')),
    ).toHaveLength(1)
    expect(within(panel).getByText('Academia')).toBeInTheDocument()
    expect(screen.queryByText('Pausada')).not.toBeInTheDocument()
    await openMenu('Academia')
    expect(screen.getByRole('menuitem', { name: 'Pausar' })).toBeInTheDocument()
  })
})

describe('pausar recorrente com resposta em andamento', () => {
  it('desabilita o botão enquanto aguarda, não envia um segundo POST e mostra o 409 no painel', async () => {
    const fetchMock = mockApi(409)
    const original = fetchMock.getMockImplementation()!
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    fetchMock.mockImplementation(async (input, init) => {
      if (init?.method === 'POST' && String(input).endsWith('/commitments/5/pause')) {
        await held
      }
      return original(input, init)
    })
    renderPage()
    const trigger = await chooseAction('Academia', 'Pausar')
    const panel = panelOf(trigger)

    // The menu closed on selection; opening it again shows the item locked.
    await userEvent.click(trigger)
    const pause = screen.getByRole('menuitem', { name: 'Pausar' })
    await waitFor(() => expect(pause).toHaveAttribute('aria-disabled', 'true'))
    await userEvent.click(pause)
    expect(
      callsTo(fetchMock, 'POST').filter(([url]) => String(url).endsWith('/commitments/5/pause')),
    ).toHaveLength(1)

    release()
    expect(await within(panel).findByRole('alert')).toHaveTextContent(TOGGLE_DETAIL)
  })

  it('com duas linhas, o segundo botão também fica desabilitado e o alerta da primeira linha permanece', async () => {
    const fetchMock = mockApi(409)
    const original = fetchMock.getMockImplementation()!
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const other: Commitment = { ...COMMITMENT, id: 6, description: 'Streaming' }
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (!init?.method && url.endsWith('/commitments')) return json([COMMITMENT, other])
      if (init?.method === 'POST' && url.endsWith('/commitments/5/pause')) await held
      return original(input, init)
    })
    renderPage()
    await chooseAction('Academia', 'Pausar')

    await openMenu('Streaming')
    const second = screen.getByRole('menuitem', { name: 'Pausar' })
    await waitFor(() => expect(second).toHaveAttribute('aria-disabled', 'true'))
    await userEvent.click(second)
    expect(callsTo(fetchMock, 'POST')).toHaveLength(1)

    release()
    // Another bill is chosen: the refusal is read under its own row.
    expect(await within(rowOf('Academia')).findByRole('alert')).toHaveTextContent(TOGGLE_DETAIL)
  })
})

describe('alerta de pausa recusada some ao abrir outro fluxo', () => {
  async function refusePause() {
    mockApi(409)
    renderPage()
    const trigger = await chooseAction('Academia', 'Pausar')
    const panel = panelOf(trigger)
    await within(panel).findByRole('alert')
    return panel
  }

  it('ao abrir Editar', async () => {
    const panel = await refusePause()
    await userEvent.click(within(panel).getByRole('button', { name: 'Editar' }))

    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('ao abrir Excluir', async () => {
    const panel = await refusePause()
    await chooseAction('Academia', 'Excluir')

    expect(within(panel).queryByRole('alert')).not.toBeInTheDocument()
  })
})

describe('retomar recorrente recusado pela API', () => {
  it('mostra o motivo no painel do recorrente pausado e o mantém pausado', async () => {
    const fetchMock = mockApi(409)
    // Same server answer, but the commitment starts out paused.
    const original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      const url = String(input)
      if (!init?.method && url.endsWith('/commitments')) {
        return json([{ ...COMMITMENT, active: false }])
      }
      return original(input, init)
    })
    renderPage()
    const trigger = await chooseAction('Academia', 'Retomar')
    const panel = panelOf(trigger)

    expect(await within(panel).findByRole('alert')).toHaveTextContent(TOGGLE_DETAIL)
    expect(within(panel).getByText('Pausada')).toBeInTheDocument()
    expect(within(rowOf('Academia')).getByText('Pausada')).toBeInTheDocument()
    await openMenu('Academia')
    expect(screen.getByRole('menuitem', { name: 'Retomar' })).toBeInTheDocument()
  })
})
