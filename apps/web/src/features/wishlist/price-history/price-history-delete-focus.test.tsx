import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../../lib/month'
import type { PriceSnapshot } from '../types'
import PriceHistorySection from './PriceHistorySection'

/**
 * A deleted observation takes its menu button with it. The keyboard must land
 * on a control that still exists, never on <body>.
 */

vi.mock('recharts', () => ({
  CartesianGrid: () => null, Line: () => null, ReferenceLine: () => null,
  LineChart: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Tooltip: () => null, XAxis: () => null, YAxis: () => null,
}))

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function snapshot(id: number): PriceSnapshot {
  return {
    id, purchaseOptionId: null, linkedOptionAvailable: false, seriesKey: `MANUAL:loja ${id}:CASH`,
    merchant: `Loja ${id}`, paymentKind: 'CASH', basePrice: 0, shipping: 0, fees: 0, nominalCost: 1000 + id,
    installmentCount: null, installmentAmount: null, observedOn: todayIso(), offerUrl: null,
    notes: null, version: 1,
  }
}

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function renderSection(initial: PriceSnapshot[]) {
  let rows = initial
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (init?.method === 'DELETE') {
      rows = rows.filter((row) => !url.endsWith(`/price-snapshots/${row.id}`))
      return new Response(null, { status: 204 })
    }
    // The summary and the chart are not under test: they stay unanswered.
    if (url.includes('/price-snapshots')) {
      return json({ content: rows, page: 0, size: 20, totalElements: rows.length, totalPages: 1 })
    }
    return new Response(JSON.stringify({ title: 'Não encontrado' }), { status: 404 })
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <PriceHistorySection itemId={7} options={[]} currency="BRL" />
    </QueryClientProvider>,
  )
}

async function askToDelete(merchant: string) {
  const trigger = await screen.findByRole('button', { name: `Ações da observação de ${merchant}` })
  trigger.focus()
  await userEvent.keyboard('{Enter}')
  await userEvent.click(screen.getByRole('menuitem', { name: `Excluir observação de ${merchant}` }))
  return { trigger, dialog: await screen.findByRole('dialog', { name: 'Excluir observação' }) }
}

async function confirmDelete(merchant: string) {
  const { dialog } = await askToDelete(merchant)
  await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir observação' }))
  await waitFor(() => expect(screen.queryByText(merchant)).not.toBeInTheDocument())
}

const heading = () => screen.getByRole('heading', { name: 'Histórico de preços' })

describe('the focus after deleting an observation', () => {
  it('goes to the section heading when rows are left', async () => {
    renderSection([snapshot(1), snapshot(2)])
    await confirmDelete('Loja 1')

    await waitFor(() => expect(heading()).toHaveFocus())
  })

  it('goes to the section heading when it was the last row', async () => {
    renderSection([snapshot(1)])
    await confirmDelete('Loja 1')

    expect(await screen.findByText('Nenhum preço observado')).toBeInTheDocument()
    await waitFor(() => expect(heading()).toHaveFocus())
  })

  it('goes back to the menu button when the delete is cancelled', async () => {
    renderSection([snapshot(1)])
    const { trigger, dialog } = await askToDelete('Loja 1')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    expect(trigger).toHaveFocus()
  })
})
