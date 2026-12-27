import { QueryClientProvider } from '@tanstack/react-query'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BrowserRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ConnectionProvider, createQueryClient } from '../offline/connection'

/** The app moving on its own must not take the frame's form from under its save. */

vi.mock('../offline/VaultProvider', () => {
  const vault = { state: 'ABSENT', owner: null, counts: { total: 0 }, entries: [], updatedAt: null }
  return { useVault: () => vault, useOptionalVault: () => vault }
})
vi.mock('../features/auth/api', () => ({
  AUTH_ME_KEY: ['auth', 'me'],
  useCurrentUser: () => ({ data: undefined }),
  useLogout: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('../pwa/PwaProvider', () => ({ usePwa: () => ({ updateAvailable: false }) }))
vi.mock('../offline/useVaultRemoval', () => ({ useVaultRemoval: () => ({}) }))
vi.mock('../features/offline-sync/useReplayTriggers', () => ({ useReplayTriggers: () => undefined }))
vi.mock('../features/offline-sync/SyncIndicator', () => ({ default: () => null }))
vi.mock('../features/notifications/NotificationBell', () => ({ default: () => null }))

const { default: AppShell } = await import('./AppShell')

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

afterEach(() => vi.unstubAllGlobals())

describe('the app navigating while "Anotar gasto" is unanswered', () => {
  it('keeps the form, which shows a refusal when it comes', async () => {
    let answer = (_response: Response) => {}
    let sends = 0
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if ((init?.method ?? 'GET') !== 'GET' && url.endsWith('/transactions')) {
        sends += 1
        return new Promise<Response>((resolve) => (answer = resolve))
      }
      if (url.includes('/categories')) return json([{ id: 1, name: 'Alimentação', type: 'EXPENSE', active: true }])
      if (url.includes('/settings')) return json({ baseCurrency: 'BRL' })
      return json(url.endsWith('/accounts') ? [] : {})
    }))
    document.cookie = 'XSRF-TOKEN=token'
    window.history.replaceState(null, '', '/goals')
    let move = () => {}
    function Page() {
      const navigate = useNavigate()
      // As a page does once a delete it sent earlier is answered.
      move = () => navigate('/dashboard', { replace: true })
      return null
    }
    const user = userEvent.setup()
    render(
      <QueryClientProvider client={createQueryClient({ queries: { retry: false } })}>
        <ConnectionProvider>
          <BrowserRouter>
            <Routes>
              <Route element={<AppShell />}>
                <Route path="*" element={<Page />} />
              </Route>
            </Routes>
          </BrowserRouter>
        </ConnectionProvider>
      </QueryClientProvider>,
    )
    await user.click(screen.getByRole('button', { name: 'Anotar gasto' }))
    const form = within(screen.getByRole('dialog', { name: 'Nova transação' }))
    await form.findByRole('option', { name: 'Alimentação' })
    await user.type(form.getByLabelText('Valor (BRL)'), '40')
    await user.type(form.getByLabelText('Descrição'), 'Mercado')
    await user.selectOptions(form.getByLabelText('Categoria'), '1')
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    await waitFor(() => expect(sends).toBe(1))

    act(() => move())

    expect(window.location.pathname).toBe('/dashboard')
    expect(screen.getByRole('dialog', { name: 'Nova transação' })).toBeInTheDocument()
    await act(async () => answer(json({ detail: 'Recusado pelo servidor.' }, 409)))
    expect(await form.findByText(/Recusado pelo servidor/)).toBeInTheDocument()
  })
})
