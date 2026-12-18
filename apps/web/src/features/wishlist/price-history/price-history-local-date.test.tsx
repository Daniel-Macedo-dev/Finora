import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../../lib/money'
import type { PurchaseOption } from '../types'
import CaptureOptionPriceDialog from './CaptureOptionPriceDialog'
import { SnapshotDialog } from './PriceHistorySection'

/**
 * "Today" is the user's calendar day, not the UTC day. At 22:30 in São Paulo
 * (UTC-3) it is already tomorrow in UTC, so a UTC default date is a future date
 * the server refuses (PRICE_SNAPSHOT_FUTURE_DATE).
 */

const originalTz = process.env.TZ

beforeAll(() => {
  process.env.TZ = 'America/Sao_Paulo'
})

afterAll(() => {
  if (originalTz === undefined) delete process.env.TZ
  else process.env.TZ = originalTz
})

/** 22:30 on 2026-03-14 in São Paulo; the UTC date is already 2026-03-15. */
const LATE_EVENING = new Date('2026-03-15T01:30:00Z')

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function atLateEvening() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(LATE_EVENING)
}

function withClient(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>
}

function option(overrides: Partial<PurchaseOption>): PurchaseOption {
  return {
    id: 11, merchant: 'Loja A', kind: 'CASH', basePrice: 100, shipping: 0, fees: 0, nominalCost: 100,
    installmentCount: null, installmentAmount: null, creditCardId: null, creditCardName: null,
    notes: null, version: 1, ...overrides,
  }
}

describe('CaptureOptionPriceDialog default date', () => {
  it('sends the local day, not the UTC day, when saving at 22:30 in UTC-3', async () => {
    atLateEvening()
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') bodies.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    render(withClient(<CaptureOptionPriceDialog itemId={7} option={option({})}
      currency="BRL" onClose={() => undefined} />))

    expect(screen.getByLabelText('Data da observação')).toHaveValue('2026-03-14')
    fireEvent.click(screen.getByRole('button', { name: 'Salvar no histórico' }))
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ observedOn: '2026-03-14' })
  })
})

describe('SnapshotDialog default date', () => {
  it('pre-fills the local day, not the UTC day, when creating at 22:30 in UTC-3', () => {
    atLateEvening()
    render(withClient(<SnapshotDialog itemId={7} options={[]} currency="BRL" open
      initial={null} onClose={() => undefined} />))
    expect(screen.getByLabelText('Data')).toHaveValue('2026-03-14')
  })

  it('sends the local day, not the UTC day, when the form is submitted at 22:30 in UTC-3', async () => {
    atLateEvening()
    const bodies: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') bodies.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    render(withClient(<SnapshotDialog itemId={7} options={[]} currency="BRL" open
      initial={null} onClose={() => undefined} />))

    fireEvent.change(screen.getByLabelText('Loja'), { target: { value: 'Loja A' } })
    fireEvent.change(screen.getByLabelText('Preço'), { target: { value: '100' } })
    fireEvent.click(screen.getByRole('button', { name: 'Salvar no histórico' }))

    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ merchant: 'Loja A', basePrice: 100, observedOn: '2026-03-14' })
  })
})

describe.each<{ currency: CurrencyCode; inputMode: string }>([
  { currency: 'JPY', inputMode: 'numeric' },
  { currency: 'BRL', inputMode: 'decimal' },
])('SnapshotDialog keyboard hint ($currency)', ({ currency, inputMode }) => {
  it('asks for the keypad that fits the currency on every money input', () => {
    render(withClient(<SnapshotDialog itemId={7} options={[]} currency={currency} open
      initial={null} onClose={() => undefined} />))
    fireEvent.change(screen.getByLabelText('Pagamento'), { target: { value: 'INSTALLMENT' } })
    for (const label of ['Preço', 'Frete', 'Taxas', 'Valor da parcela']) {
      expect(screen.getByLabelText(label), label).toHaveAttribute('inputmode', inputMode)
    }
  })
})

describe.each<{ currency: CurrencyCode }>([
  { currency: 'JPY' },
  { currency: 'BRL' },
  { currency: 'USD' },
])('SnapshotDialog money inputs ($currency)', ({ currency }) => {
  function renderInstallment() {
    render(withClient(<SnapshotDialog itemId={7} options={[]} currency={currency} open
      initial={null} onClose={() => undefined} />))
    fireEvent.change(screen.getByLabelText('Pagamento'), { target: { value: 'INSTALLMENT' } })
  }

  // A native number input reads "15,50" as badInput and hands back "": the amount would be
  // lost. The fields are text, read by the same parser as every other money field.
  it('takes the amounts as text, so a typed decimal comma is never lost', () => {
    renderInstallment()
    for (const label of ['Preço', 'Frete', 'Taxas', 'Valor da parcela']) {
      const field = screen.getByLabelText(label)
      expect(field, label).toHaveAttribute('type', 'text')
      expect(field, label).not.toHaveAttribute('step')
      expect(field, label).not.toHaveAttribute('min')
    }
  })
})
