import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import LoginPage from './LoginPage'
import RegisterPage from './RegisterPage'
import RequireAuth from './RequireAuth'

/** The field is flagged invalid and describedby points at its own message. */
function expectErrorUnderField(field: HTMLElement, message: string) {
  expect(field).toHaveAttribute('aria-invalid', 'true')
  const ids = (field.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
  // No dangling reference: every id the field points at is in the document.
  for (const id of ids) {
    expect(document.getElementById(id), `aria-describedby id "${id}"`).not.toBeNull()
  }
  const texts = ids.map((id) => document.getElementById(id)?.textContent)
  expect(texts).toContain(message)
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const AUTHENTICATED_USER = {
  id: 1,
  displayName: 'Usuária Teste',
  email: 'user@test.dev',
  createdAt: '2026-07-01T00:00:00Z',
}

function mockApi(routes: Record<string, () => Response | Promise<Response>>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      for (const [suffix, handler] of Object.entries(routes)) {
        if (url.includes(suffix)) {
          return handler()
        }
      }
      return jsonResponse(404, {})
    }),
  )
}

/** No request reached the API path (the form was stopped on the client). */
function expectNoRequestTo(path: string) {
  const urls = vi.mocked(fetch).mock.calls.map(([input]) => String(input))
  expect(urls.filter((url) => url.includes(path))).toEqual([])
}

function renderWithProviders(ui: React.ReactElement, initialPath = '/') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  document.cookie = 'XSRF-TOKEN=token-de-teste'
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('LoginPage', () => {
  it('marca os campos vazios, cada um com a sua mensagem, sem chamar a API', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(<LoginPage />)

    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    const email = screen.getByLabelText('E-mail')
    const senha = screen.getByLabelText('Senha')
    expectErrorUnderField(email, 'Informe seu e-mail.')
    expectErrorUnderField(senha, 'Informe sua senha.')
    expectNoRequestTo('/auth/login')
  })

  it('marca só o campo que falta', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(<LoginPage />)

    await user.type(screen.getByLabelText('E-mail'), 'user@test.dev')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    expect(screen.getByLabelText('E-mail')).not.toHaveAttribute('aria-invalid')
    expectErrorUnderField(screen.getByLabelText('Senha'), 'Informe sua senha.')
  })

  it('mostra erro genérico para credenciais inválidas', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/login': () =>
        jsonResponse(401, { code: 'AUTH_INVALID_CREDENTIALS', detail: 'E-mail ou senha inválidos.' }),
    })
    renderWithProviders(<LoginPage />)

    await user.type(screen.getByLabelText('E-mail'), 'user@test.dev')
    await user.type(screen.getByLabelText('Senha'), 'senha-errada')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('E-mail ou senha inválidos.')
  })

  async function failLogin(user: ReturnType<typeof userEvent.setup>) {
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/login': () =>
        jsonResponse(401, { code: 'AUTH_INVALID_CREDENTIALS', detail: 'E-mail ou senha inválidos.' }),
    })
    renderWithProviders(<LoginPage />)
    await user.type(screen.getByLabelText('E-mail'), 'user@test.dev')
    await user.type(screen.getByLabelText('Senha'), 'senha-errada')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('E-mail ou senha inválidos.')
  }

  it('o alerta do servidor some quando o usuário volta a digitar', async () => {
    const user = userEvent.setup()
    await failLogin(user)

    await user.type(screen.getByLabelText('Senha'), 'x')

    expect(screen.queryByText('E-mail ou senha inválidos.')).not.toBeInTheDocument()
  })

  it('o alerta do servidor não fica ao lado de um erro de campo novo', async () => {
    const user = userEvent.setup()
    await failLogin(user)

    // Clearing the field resets the alert; submitting empty must show only the
    // field message.
    await user.clear(screen.getByLabelText('Senha'))
    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    expectErrorUnderField(screen.getByLabelText('Senha'), 'Informe sua senha.')
    expect(screen.queryByText('E-mail ou senha inválidos.')).not.toBeInTheDocument()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('anuncia sessão expirada quando redirecionado com o estado', async () => {
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={[{ pathname: '/login', state: { sessionExpired: true } }]}
        >
          <LoginPage />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('status')).toHaveTextContent('Sua sessão expirou')
  })

  it('alterna a visibilidade da senha de forma acessível', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(<LoginPage />)

    const senha = screen.getByLabelText('Senha')
    expect(senha).toHaveAttribute('type', 'password')
    // A toggle button keeps its name; only aria-pressed carries the state.
    const toggle = screen.getByRole('button', { name: 'Mostrar senha' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await user.click(toggle)
    expect(senha).toHaveAttribute('type', 'text')
    expect(toggle).toHaveAccessibleName('Mostrar senha')
    expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await user.click(toggle)
    expect(senha).toHaveAttribute('type', 'password')
    expect(toggle).toHaveAccessibleName('Mostrar senha')
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
  })
})

describe('RegisterPage', () => {
  it('oferece o botão de mostrar senha nos dois campos de senha, cada um independente', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(<RegisterPage />)

    const senha = screen.getByLabelText('Senha')
    const confirmar = screen.getByLabelText('Confirmar senha')
    // One distinct name per field, so a screen reader user knows which one.
    const toggleSenha = screen.getByRole('button', { name: 'Mostrar senha' })
    const toggleConfirmar = screen.getByRole('button', { name: 'Mostrar confirmação da senha' })

    await user.click(toggleConfirmar)
    expect(confirmar).toHaveAttribute('type', 'text')
    expect(senha).toHaveAttribute('type', 'password')
    expect(toggleConfirmar).toHaveAccessibleName('Mostrar confirmação da senha')
    expect(toggleConfirmar).toHaveAttribute('aria-pressed', 'true')
    expect(toggleSenha).toHaveAttribute('aria-pressed', 'false')
  })

  it('mostra cada erro sob o campo que o causou, sem chamar a API', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(<RegisterPage />)

    await user.type(screen.getByLabelText('Senha'), 'curta')
    await user.type(screen.getByLabelText('Confirmar senha'), 'outra')
    await user.click(screen.getByRole('button', { name: 'Criar conta' }))

    expectErrorUnderField(screen.getByLabelText('Nome'), 'Informe seu nome.')
    expectErrorUnderField(screen.getByLabelText('E-mail'), 'Informe um e-mail válido.')
    expectErrorUnderField(
      screen.getByLabelText('Senha'),
      'A senha deve ter entre 8 e 72 caracteres.',
    )
    expectErrorUnderField(screen.getByLabelText('Confirmar senha'), 'As senhas não coincidem.')
    expectNoRequestTo('/auth/register')
  })

  async function failRegister(user: ReturnType<typeof userEvent.setup>) {
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/register': () => jsonResponse(500, { title: 'Erro interno', detail: 'Falha no servidor.' }),
    })
    renderWithProviders(<RegisterPage />)

    await user.type(screen.getByLabelText('Nome'), 'Ana Exemplo')
    await user.type(screen.getByLabelText('E-mail'), 'ana@example.com')
    await user.type(screen.getByLabelText('Senha'), 'senha-longa-1')
    await user.type(screen.getByLabelText('Confirmar senha'), 'senha-longa-1')
    await user.click(screen.getByRole('button', { name: 'Criar conta' }))
    return screen.findByRole('alert')
  }

  it.each(['Nome', 'E-mail', 'Senha', 'Confirmar senha'])(
    'o alerta do servidor some quando o campo "%s" é editado',
    async (label) => {
      const user = userEvent.setup()
      const stale = await failRegister(user)

      await user.type(screen.getByLabelText(label), 'x')

      expect(stale).not.toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    },
  )

  it('o alerta do servidor não fica ao lado de um erro de campo novo', async () => {
    const user = userEvent.setup()
    const stale = await failRegister(user)

    await user.clear(screen.getByLabelText('Nome'))
    await user.click(screen.getByRole('button', { name: 'Criar conta' }))

    expectErrorUnderField(screen.getByLabelText('Nome'), 'Informe seu nome.')
    expect(stale).not.toBeInTheDocument()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('com erro de tamanho, a senha só aponta para mensagens que existem', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(<RegisterPage />)

    await user.type(screen.getByLabelText('Senha'), 'curta')
    await user.click(screen.getByRole('button', { name: 'Criar conta' }))

    const senha = screen.getByLabelText('Senha')
    expectErrorUnderField(senha, 'A senha deve ter entre 8 e 72 caracteres.')
    expect(senha.getAttribute('aria-describedby')).not.toContain('hint')
    expect(screen.queryByText('Entre 8 e 72 caracteres.')).not.toBeInTheDocument()
  })

  it('e-mail repetido: o erro fica sob o e-mail e "entrar" é um link para /login', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/register': () =>
        jsonResponse(409, { code: 'EMAIL_ALREADY_REGISTERED', detail: 'E-mail já cadastrado.' }),
    })
    renderWithProviders(<RegisterPage />)

    await user.type(screen.getByLabelText('Nome'), 'Ana Exemplo')
    await user.type(screen.getByLabelText('E-mail'), 'ana@example.com')
    await user.type(screen.getByLabelText('Senha'), 'senha-longa-1')
    await user.type(screen.getByLabelText('Confirmar senha'), 'senha-longa-1')
    await user.click(screen.getByRole('button', { name: 'Criar conta' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Este e-mail já possui uma conta. Tente entrar.')
    expect(within(alert).getByRole('link', { name: 'entrar' })).toHaveAttribute('href', '/login')
    const email = screen.getByLabelText('E-mail')
    expect(email).toHaveAttribute('aria-invalid', 'true')
    expect(email.getAttribute('aria-describedby')).toContain(alert.id)
  })
})

describe('RequireAuth', () => {
  function protectedApp() {
    return (
      <Routes>
        <Route path="/login" element={<p>Página de login</p>} />
        <Route
          path="/dashboard"
          element={
            <RequireAuth>
              <p>Conteúdo protegido</p>
            </RequireAuth>
          }
        />
      </Routes>
    )
  }

  it('redireciona usuário não autenticado para o login', async () => {
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(protectedApp(), '/dashboard')

    expect(await screen.findByText('Página de login')).toBeInTheDocument()
    expect(screen.queryByText('Conteúdo protegido')).not.toBeInTheDocument()
  })

  it('renderiza o conteúdo para usuário autenticado', async () => {
    mockApi({ '/auth/me': () => jsonResponse(200, AUTHENTICATED_USER) })
    renderWithProviders(protectedApp(), '/dashboard')

    expect(await screen.findByText('Conteúdo protegido')).toBeInTheDocument()
  })

  it('falha de rede mostra retry em vez de redirecionar para login', async () => {
    mockApi({
      '/auth/me': () => {
        throw new TypeError('fetch failed')
      },
    })
    renderWithProviders(protectedApp(), '/dashboard')

    expect(
      await screen.findByRole('button', { name: 'Tentar novamente' }),
    ).toBeInTheDocument()
    expect(screen.queryByText('Página de login')).not.toBeInTheDocument()
  })

  it('não expõe conteúdo protegido durante a hidratação', async () => {
    let resolveMe: (response: Response) => void = () => {}
    mockApi({
      '/auth/me': () => new Promise<Response>((resolve) => (resolveMe = resolve)),
    })
    renderWithProviders(protectedApp(), '/dashboard')

    expect(screen.queryByText('Conteúdo protegido')).not.toBeInTheDocument()
    resolveMe(jsonResponse(200, AUTHENTICATED_USER))
    await waitFor(() =>
      expect(screen.getByText('Conteúdo protegido')).toBeInTheDocument(),
    )
  })
})
