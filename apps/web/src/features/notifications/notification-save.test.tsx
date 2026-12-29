import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import NotificationPreferences from './NotificationPreferences'
import type { NotificationPreferences as Preferences } from './types'

/** "Salvar notificações" writes once for each save, however it is pressed. */

const preferences: Preferences = {
  enabled: true,
  upcomingLeadDays: 3,
  recurringDueEnabled: true,
  invoiceDueEnabled: true,
  executionFailureEnabled: true,
  cashRiskEnabled: true,
  browserEnabled: false,
  browserMinimumSeverity: 'WARNING',
  browserShowAmounts: false,
  browserEnabledAt: null,
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => {
  vi.unstubAllGlobals()
})

/** Every PUT is held until the test answers it. */
async function setup() {
  const puts: Array<(response: Response) => void> = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') return new Promise<Response>((answer) => puts.push(answer))
      return String(input).includes('/notification-preferences') ? json(preferences) : json({})
    }),
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <NotificationPreferences />
    </QueryClientProvider>,
  )
  const save = await screen.findByRole('button', { name: 'Salvar notificações' })
  return { puts, save, user: userEvent.setup() }
}

/** Long enough for a second PUT to have left, had there been one. */
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 20)))

async function expectOneHeldSave(puts: unknown[], save: HTMLElement) {
  await waitFor(() => expect(save).toHaveAttribute('aria-disabled', 'true'))
  await settle()
  expect(puts).toHaveLength(1)
  // Waiting, not disabled: the focus stays where the person left it.
  expect(save).not.toBeDisabled()
  expect(save).toHaveFocus()
}

describe('saving the notification preferences', () => {
  it('sends one PUT for Enter pressed twice', async () => {
    const { puts, save, user } = await setup()
    act(() => save.focus())
    await user.keyboard('{Enter}{Enter}')
    await expectOneHeldSave(puts, save)
  })

  it('sends one PUT for a double click', async () => {
    const { puts, save, user } = await setup()
    await user.dblClick(save)
    await expectOneHeldSave(puts, save)
  })

  it('sends one PUT for Enter and then a click while the PUT is held', async () => {
    const { puts, save, user } = await setup()
    act(() => save.focus())
    await user.keyboard('{Enter}')
    await waitFor(() => expect(puts).toHaveLength(1))
    await user.click(save)
    await expectOneHeldSave(puts, save)
  })

  it('can be sent again after a refusal', async () => {
    const { puts, save, user } = await setup()
    await user.click(save)
    await waitFor(() => expect(puts).toHaveLength(1))
    await act(async () => puts[0](json({ detail: 'Recusado.' }, 409)))
    expect(await screen.findByRole('alert')).toHaveTextContent('Recusado.')
    expect(save).not.toHaveAttribute('aria-disabled', 'true')

    await user.click(save)
    await waitFor(() => expect(puts).toHaveLength(2))
  })
})
