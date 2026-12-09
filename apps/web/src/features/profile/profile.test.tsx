import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ProfilePage from './ProfilePage'

const USER = {
  id: 1,
  displayName: 'ana exemplo',
  email: 'ana@example.com',
  createdAt: '2026-03-14T10:00:00Z',
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function mockApi(routes: Record<string, () => Response>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      for (const [suffix, handler] of Object.entries(routes)) {
        if (url.endsWith(suffix)) {
          return handler()
        }
      }
      return jsonResponse(404, {})
    }),
  )
}

function renderProfile() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <ProfilePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  document.cookie = 'XSRF-TOKEN=token-de-teste'
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ProfilePage', () => {
  it('mostra a identidade da conta no topo, com o título Perfil como h1', async () => {
    mockApi({ '/auth/me': () => jsonResponse(200, USER) })
    renderProfile()

    expect(await screen.findByRole('heading', { level: 1, name: 'Perfil' })).toBeInTheDocument()
    expect(screen.getByText('ana exemplo', { selector: 'p' })).toBeInTheDocument()
    expect(screen.getByText('ana@example.com')).toBeInTheDocument()
    expect(screen.getByText(/Conta criada em/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Nome de exibição' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Alterar senha' })).toBeInTheDocument()
  })

  it('confirma o novo nome em uma linha de status', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile': () => jsonResponse(200, { ...USER, displayName: 'Ana E.' }),
    })
    renderProfile()

    const field = await screen.findByLabelText('Nome de exibição')
    await user.clear(field)
    await user.type(field, 'Ana E.')
    await user.click(screen.getByRole('button', { name: 'Salvar nome' }))

    expect(await screen.findByText('Nome atualizado.')).toBeInTheDocument()
    expect(screen.getAllByRole('status').some((el) => el.textContent === 'Nome atualizado.')).toBe(
      true,
    )
  })

  it('anuncia o erro de validação da senha como alerta', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(200, USER) })
    renderProfile()

    await user.type(await screen.findByLabelText('Senha atual'), 'senha-atual-1')
    await user.type(screen.getByLabelText('Nova senha'), 'curta')
    await user.click(screen.getByRole('button', { name: 'Alterar senha' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A nova senha deve ter entre 8 e 72 caracteres.',
    )
  })
})
