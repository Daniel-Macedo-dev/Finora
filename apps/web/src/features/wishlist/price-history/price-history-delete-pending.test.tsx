import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../../lib/month'
import type { PriceSnapshot } from '../types'
import PriceHistorySection from './PriceHistorySection'

const DETAIL = 'Recusa sintética do servidor.'

vi.mock('recharts', () => ({
  CartesianGrid: () => null, Line: () => null, ReferenceLine: () => null,
  LineChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Tooltip: () => null, XAxis: () => null, YAxis: () => null,
}))

function snapshot(id: number): PriceSnapshot {
  return {
    id, purchaseOptionId: null, linkedOptionAvailable: false, seriesKey: `MANUAL:loja ${id}:CASH`,
    merchant: `Loja ${id}`, paymentKind: 'CASH', basePrice: 0, shipping: 0, fees: 0,
    nominalCost: 1000 + id, installmentCount: null, installmentAmount: null, observedOn: todayIso(),
    offerUrl: null, notes: null, version: 1,
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })
}

/** Every delete stays pending until the test says how the server answered. */
function installApi() {
  let rows = [snapshot(1), snapshot(2)]
  const writes: Array<{ succeed: () => Promise<void>; refuse: () => Promise<void> }> = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/auth/csrf')) return json({})
    if (init?.method === 'DELETE') {
      return new Promise<Response>((resolve) => {
        const answer = (response: () => Response) => async () => {
          await act(async () => resolve(response()))
        }
        writes.push({
          succeed: answer(() => {
            rows = rows.filter((row) => !url.split('?')[0].endsWith(`/price-snapshots/${row.id}`))
            return new Response(null, { status: 204 })
          }),
          refuse: answer(() => json({ title: 'Conflito', status: 409, detail: DETAIL }, 409)),
        })
      })
    }
    // The summary and the chart are not under test.
    if (/\/price-snapshots(\?|$)/.test(url)) {
      return json({ content: rows, page: 0, size: 20, totalElements: rows.length, totalPages: 1 })
    }
    return json({ title: 'Não encontrado', status: 404 }, 404)
  }))
  return writes
}

function renderSection() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <PriceHistorySection itemId={7} options={[]} currency="BRL" />
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

async function askToDelete(merchant: string) {
  await userEvent.click(
    await screen.findByRole('button', { name: `Ações da observação de ${merchant}` }),
  )
  await userEvent.click(screen.getByRole('menuitem', { name: `Excluir observação de ${merchant}` }))
  return screen.findByRole('dialog', { name: 'Excluir observação' })
}

async function send(merchant: string) {
  const dialog = await askToDelete(merchant)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir observação' }))
  await within(dialog).findByRole('button', { name: 'Aguarde…' })
  return dialog
}

const close = (dialog: HTMLElement) =>
  userEvent.click(within(dialog).getByRole('button', { name: 'Fechar' }))

describe('excluir uma observação de preço', () => {
  it('recusa com a confirmação aberta: o motivo aparece nela', async () => {
    const writes = installApi()
    renderSection()
    const dialog = await send('Loja 1')

    await writes[0].refuse()

    await waitFor(() => expect(dialog).toHaveTextContent(DETAIL))
  })

  it('recusa depois de fechar: aparece na seção com o nome e fechar outra não a apaga', async () => {
    const writes = installApi()
    renderSection()
    await close(await send('Loja 1'))
    const other = await askToDelete('Loja 2')
    const confirm = within(other).getByRole('button', { name: 'Excluir observação' })
    expect(confirm).toBeDisabled()

    await writes[0].refuse()

    // The unanswered panels of the section raise alerts of their own.
    const refusal = new RegExp(`“Loja 1”: ${DETAIL}`)
    expect(await screen.findByText(refusal)).toHaveAttribute('role', 'alert')
    expect(other).not.toHaveTextContent(DETAIL)
    await waitFor(() => expect(confirm).toBeEnabled())
    await close(other)
    expect(screen.getByText(refusal)).toBeInTheDocument()
  })

  it('o sucesso de uma não fecha a confirmação de outra', async () => {
    const writes = installApi()
    renderSection()
    await close(await send('Loja 1'))
    await askToDelete('Loja 2')

    await writes[0].succeed()

    await waitFor(() => expect(screen.queryByText('Loja 1')).not.toBeInTheDocument())
    expect(screen.getByRole('dialog', { name: 'Excluir observação' })).toHaveTextContent('Loja 2')
  })
})
