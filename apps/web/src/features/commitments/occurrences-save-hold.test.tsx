import { onlineManager, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../lib/month'
import { ConnectionProvider, createQueryClient } from '../../offline/connection'
import Occurrences from './OccurrencesDialog'
import type { Commitment } from './types'

/** A link the server has answered holds nothing while the lists are read again. */

const TODAY = todayIso()

const COMMITMENT = {
  id: 2, description: 'Internet', amount: 99.9, currency: 'BRL',
  category: { id: 1, name: 'Casa', type: 'EXPENSE' }, cadence: 'MONTHLY', dueDay: 5,
  startDate: TODAY, endDate: null, active: true, targetKind: 'ACCOUNT_TRANSACTION',
} as unknown as Commitment

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** The link waits for `refuse`; from then on no read is answered. */
const server = { refused: false, refuse: undefined as undefined | (() => void) }

beforeEach(() => {
  Object.assign(server, { refused: false, refuse: undefined })
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input).split('?')[0].replace(/^.*\/api/, '')
    if ((init?.method ?? 'GET') !== 'GET') {
      return new Promise<Response>((resolve) => {
        server.refuse = () => {
          server.refused = true
          resolve(json({ detail: 'Recusado pelo servidor.' }, 409))
        }
      })
    }
    if (server.refused) return new Promise<Response>(() => {})
    if (path.endsWith('/link-candidates')) {
      return json([{ source: 'TRANSACTION', id: 7, description: 'Fibra', date: TODAY, amount: 99.9, currency: 'BRL', likely: true }])
    }
    return json({
      from: TODAY, to: TODAY,
      occurrences: [{
        commitmentId: 2, scheduledDate: TODAY, effectiveDate: TODAY, status: 'SCHEDULED',
        transactionId: null, cardPurchaseId: null, purchaseCardId: null, linked: false,
        confirmationDue: true, afterEnd: false, failureMessage: null,
      }],
    })
  }))
})

afterEach(() => {
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

describe('a refused link while the lists are still being read again', () => {
  it.each(['Esc', 'Fechar', 'Cancelar'])('is closed by %s', async (way) => {
    const user = userEvent.setup()
    render(
      <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
        <ConnectionProvider>
          <MemoryRouter>
            <Occurrences commitment={COMMITMENT} />
          </MemoryRouter>
        </ConnectionProvider>
      </QueryClientProvider>,
    )
    await user.click(await screen.findByRole('button', { name: 'Já está lançado' }))
    const dialog = screen.getByRole('dialog')
    await within(dialog).findByText('Fibra')
    await user.click(within(dialog).getByRole('button', { name: 'Vincular' }))
    await waitFor(() => expect(server.refuse).toBeDefined())
    expect(within(dialog).getByRole('button', { name: 'Fechar' })).toBeDisabled()

    await act(async () => server.refuse!())

    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Fechar' })).toBeEnabled())
    expect(within(dialog).getByRole('button', { name: 'Vinculando…' })).toBeDisabled()
    if (way === 'Esc') {
      // Chromium: the keydown, then `cancel` unless it was refused.
      expect(fireEvent.keyDown(document.body, { key: 'Escape' })).toBe(true)
      fireEvent(dialog, new Event('cancel', { cancelable: true }))
    } else {
      await user.click(within(dialog).getByRole('button', { name: way }))
    }

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})
