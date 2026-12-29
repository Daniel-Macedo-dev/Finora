import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import LoginPage from './LoginPage'

/** A new or broken installation is restored from the login page, in the Windows app only. */

const NAME = 'Restaurar cópia de segurança'

const browserAgent = navigator.userAgent
const requestBackup = vi.fn()
const requestRestore = vi.fn()

function useAgent(value: string) {
  Object.defineProperty(navigator, 'userAgent', { value, configurable: true })
}

const useWindowsApp = () => useAgent('Mozilla/5.0 Chrome/140.0 Electron/38.0.0 Safari/537.36')
const lendBridge = () => {
  window.finoraDesktop = { requestBackup, requestRestore }
}

beforeEach(() => {
  requestBackup.mockReset()
  requestRestore.mockReset()
  // Signed out.
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })))
})

afterEach(() => {
  useAgent(browserAgent)
  delete window.finoraDesktop
  vi.unstubAllGlobals()
})

function renderLogin() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/login']}>
        <LoginPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe('restoring from the login page', () => {
  beforeEach(() => {
    useWindowsApp()
    lendBridge()
  })

  it('is the next tab stop after the create-account link', async () => {
    const user = userEvent.setup()
    renderLogin()

    screen.getByRole('link', { name: 'Criar conta' }).focus()
    await user.tab()

    expect(screen.getByRole('button', { name: NAME })).toHaveFocus()
  })

  it.each(['{Enter}', ' '])('asks the app to restore once, with nothing (key "%s")', async (key) => {
    const user = userEvent.setup()
    renderLogin()

    screen.getByRole('button', { name: NAME }).focus()
    await user.keyboard(key)

    expect(requestRestore.mock.calls).toEqual([[]])
    expect(requestBackup).not.toHaveBeenCalled()
  })

  it('does the same on a click, without sending the login form', async () => {
    const user = userEvent.setup()
    renderLogin()
    await user.type(screen.getByLabelText('Usuário'), 'maria')
    await user.type(screen.getByLabelText('Senha'), 'senha-longa-1')

    await user.click(screen.getByRole('button', { name: NAME }))

    expect(requestRestore.mock.calls).toEqual([[]])
    expect(screen.getByLabelText('Usuário')).toHaveValue('maria')
    expect(screen.getByLabelText('Senha')).toHaveValue('senha-longa-1')
    const asked = vi.mocked(fetch).mock.calls.map(([url]) => String(url))
    expect(asked.filter((url) => url.includes('/auth/login'))).toEqual([])
  })
})

describe('where the login page offers no restore', () => {
  it.each([
    ['the Windows app without the bridge', useWindowsApp],
    ['a browser that happens to have the bridge', lendBridge],
    ['a plain browser', () => undefined],
  ])('%s', (_, arrange) => {
    arrange()
    renderLogin()

    expect(screen.getByRole('link', { name: 'Criar conta' })).toBeInTheDocument()
    expect(screen.queryByText(NAME)).not.toBeInTheDocument()
  })
})
