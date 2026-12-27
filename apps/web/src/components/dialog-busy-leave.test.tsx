import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import AccountsPage from '../features/accounts/AccountsPage'
import { useLatestExchangeRates } from '../features/exchange-rates/api'
import ExchangeRatesPage from '../features/exchange-rates/ExchangeRatesPage'
import ImportDialog from '../features/exchange-rates/ImportDialog'
import { ConnectionProvider, createQueryClient } from '../offline/connection'

/**
 * A save the server has answered holds nothing, however long what it reads
 * again takes. Synthetic data.
 */

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })

const TOTALS = {
  baseCurrency: 'BRL', byCurrency: [], homogeneous: true, homogeneousCurrency: 'BRL',
  nativeTotal: 0, baseComplete: true, baseTotal: 0, unconvertedCurrencies: [],
}
const RATE = { id: 1, from: 'USD', to: 'BRL', rateDate: '2026-03-10', rate: '5.40000000', source: 'MANUAL', version: 1 }
const PREVIEW = {
  totalRows: 1, valid: [{ line: 2, from: 'USD', to: 'BRL', rateDate: '2026-03-10', rate: '5' }],
  invalid: [], duplicates: [],
}
const WRITTEN = { totalRows: 1, created: 1, overwritten: 0, skipped: 0, duplicatesInFile: 0, invalid: 0 }

/** The write waits for `answer`; from then on no read is answered. */
const server = { answered: false, writes: 0, answer: () => {} }

beforeEach(() => {
  Object.assign(server, { answered: false, writes: 0, answer: () => {} })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0].replace(/^.*\/api/, '')
    if (path === '/exchange-rates/import/preview') return json(PREVIEW)
    if ((init?.method ?? 'GET') !== 'GET') {
      server.writes += 1
      return new Promise<Response>((resolve) => {
        server.answer = () => {
          server.answered = true
          resolve(json(path.endsWith('/import') ? WRITTEN : { ...RATE, name: 'Carteira' }))
        }
      })
    }
    if (server.answered) return new Promise<Response>(() => {})
    if (path === '/accounts/overview') return json({ accounts: [], totals: TOTALS, archivedTotals: TOTALS })
    if (path === '/exchange-rates') {
      return json({ content: [RATE], page: 0, size: 20, totalElements: 1, totalPages: 1 })
    }
    return json([])
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

type User = ReturnType<typeof userEvent.setup>

/** Something on screen for the import to read again. */
function Ledger() {
  useLatestExchangeRates()
  return null
}

const inDialog = () => within(screen.getByRole('dialog'))

const CASES: { what: string; ui: ReactNode; send: (user: User) => Promise<void>; cancel?: string }[] = [
  {
    what: 'a new account',
    ui: <AccountsPage />,
    cancel: 'Cancelar',
    send: async (user) => {
      await user.click(await screen.findByRole('button', { name: 'Nova conta' }))
      await user.type(inDialog().getByLabelText('Nome da conta'), 'Carteira')
      await user.click(inDialog().getByRole('button', { name: /Criar|Salvar|Adicionar/ }))
    },
  },
  {
    what: 'a corrected rate',
    ui: <ExchangeRatesPage />,
    cancel: 'Cancelar',
    send: async (user) => {
      await user.click(await screen.findByRole('button', { name: /^Ações da cotação USD/ }))
      await user.click(screen.getByRole('menuitem', { name: /Editar|Corrigir/ }))
      await user.click(inDialog().getByRole('button', { name: /Salvar|Atualizar|Corrigir/ }))
    },
  },
  {
    what: 'a rate import',
    ui: (
      <>
        <Ledger />
        <ImportDialog open onClose={() => closed()} onImported={() => {}} />
      </>
    ),
    send: async (user) => {
      await user.upload(
        inDialog().getByLabelText('Arquivo CSV'),
        new File(['data'], 'cotacoes.csv', { type: 'text/csv' }),
      )
      await user.click(inDialog().getByRole('button', { name: 'Pré-visualizar' }))
      await user.click(await inDialog().findByRole('button', { name: 'Importar cotações' }))
    },
  },
]

const closed = vi.fn()

describe.each(CASES)('$what, answered while the reads are not', ({ what, ui, send, cancel }) => {
  it('is closed at once by Esc, Fechar and Cancelar, and was sent once', async () => {
    closed.mockClear()
    const user = userEvent.setup()
    render(
      <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
        <ConnectionProvider>
          <MemoryRouter>{ui}</MemoryRouter>
        </ConnectionProvider>
      </QueryClientProvider>,
    )
    await send(user)
    await waitFor(() => expect(server.writes).toBe(1))
    const close = () => inDialog().getByRole('button', { name: 'Fechar' })
    expect(close()).toBeDisabled()

    await act(async () => server.answer())

    await waitFor(() => expect(close()).toBeEnabled())
    if (cancel) expect(inDialog().getByRole('button', { name: cancel })).toBeEnabled()
    // Still pending: nothing sends it a second time.
    expect(inDialog().getByRole('button', { name: /Salvando…|Salvar|Criar|Adicionar|Atualizar|Corrigir|Importando…/ }))
      .toBeDisabled()
    expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true)
    await user.click(close())
    if (what === 'a rate import') expect(closed).toHaveBeenCalled()
    else expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(server.writes).toBe(1)
  })
})
