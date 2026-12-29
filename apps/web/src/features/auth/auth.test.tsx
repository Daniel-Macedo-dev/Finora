/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compile } from 'tailwindcss'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BrowserRouter, MemoryRouter, Route, Routes } from 'react-router-dom'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import LoginPage from './LoginPage'
import RegisterPage from './RegisterPage'
import ForgotPasswordPage from './ForgotPasswordPage'
import RequireAuth from './RequireAuth'
import { cssRules, declaredValue } from '../../components/cascadeForTests'
import { isDialogHeld } from '../../components/dialogBusy'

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
  username: 'usuaria.teste',
  hasRecoveryCode: true,
  createdAt: '2026-07-01T00:00:00Z',
}

const CODE = '7K3QM-9TZ4A-BC2DE-F8GHJ'

const USERNAME_HINT = 'De 3 a 32 caracteres: letras sem acento, números, ponto, hífen ou sublinhado.'
const USERNAME_ERROR =
  'O usuário deve ter de 3 a 32 caracteres: letras sem acento, números, ponto, hífen ou sublinhado.'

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

function requestsTo(path: string) {
  return vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes(path))
}

function bodySentTo(path: string): unknown {
  return JSON.parse(String(requestsTo(path)[0][1]?.body))
}

/** No request reached the API path (the form was stopped on the client). */
function expectNoRequestTo(path: string) {
  expect(requestsTo(path)).toEqual([])
}

function newClient() {
  return new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
}

function renderWithProviders(ui: React.ReactElement, initialPath = '/') {
  const queryClient = newClient()
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialPath]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

/** The public pages on their real paths, with a stand-in for the signed-in area. */
function renderAuthRoutes(initialPath: string) {
  const client = newClient()
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[initialPath]}>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/forgot-password" element={<ForgotPasswordPage />} />
          <Route path="/dashboard" element={<p>Área da conta</p>} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { client, ...view }
}

/** Everything the query and mutation caches hold, as text. */
function cachedState(client: QueryClient): string {
  return JSON.stringify([
    client.getQueryCache().getAll().map((query) => query.state),
    client.getMutationCache().getAll().map((mutation) => mutation.state),
  ])
}

/** Browser storage that only records writes. */
function watchStorage() {
  const writes = vi.fn()
  const storage = { getItem: () => null, setItem: writes, removeItem: vi.fn(), clear: vi.fn() }
  const open = vi.fn()
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('sessionStorage', storage)
  vi.stubGlobal('indexedDB', { open })
  return { writes, open }
}

beforeEach(() => {
  document.cookie = 'XSRF-TOKEN=token-de-teste'
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  onlineManager.setOnline(true)
})

describe('LoginPage', () => {
  it('marca os campos vazios, cada um com a sua mensagem, sem chamar a API', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(<LoginPage />)

    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    const usuario = screen.getByLabelText('Usuário')
    const senha = screen.getByLabelText('Senha')
    expectErrorUnderField(usuario, 'Informe seu usuário.')
    expectErrorUnderField(senha, 'Informe sua senha.')
    expectNoRequestTo('/auth/login')
  })

  it('marca só o campo que falta', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(<LoginPage />)

    await user.type(screen.getByLabelText('Usuário'), 'usuaria.teste')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    expect(screen.getByLabelText('Usuário')).not.toHaveAttribute('aria-invalid')
    expectErrorUnderField(screen.getByLabelText('Senha'), 'Informe sua senha.')
  })

  it('mostra erro genérico para credenciais inválidas', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/login': () =>
        jsonResponse(401, { code: 'AUTH_INVALID_CREDENTIALS', detail: 'Usuário ou senha inválidos.' }),
    })
    renderWithProviders(<LoginPage />)

    await user.type(screen.getByLabelText('Usuário'), 'usuaria.teste')
    await user.type(screen.getByLabelText('Senha'), 'senha-errada')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('Usuário ou senha inválidos.')
  })

  async function failLogin(user: ReturnType<typeof userEvent.setup>) {
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/login': () =>
        jsonResponse(401, { code: 'AUTH_INVALID_CREDENTIALS', detail: 'Usuário ou senha inválidos.' }),
    })
    renderWithProviders(<LoginPage />)
    await user.type(screen.getByLabelText('Usuário'), 'usuaria.teste')
    await user.type(screen.getByLabelText('Senha'), 'senha-errada')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Usuário ou senha inválidos.')
  }

  it('o alerta do servidor some quando o usuário volta a digitar', async () => {
    const user = userEvent.setup()
    await failLogin(user)

    await user.type(screen.getByLabelText('Senha'), 'x')

    expect(screen.queryByText('Usuário ou senha inválidos.')).not.toBeInTheDocument()
  })

  it('o alerta do servidor não fica ao lado de um erro de campo novo', async () => {
    const user = userEvent.setup()
    await failLogin(user)

    // Clearing the field resets the alert; submitting empty must show only the
    // field message.
    await user.clear(screen.getByLabelText('Senha'))
    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    expectErrorUnderField(screen.getByLabelText('Senha'), 'Informe sua senha.')
    expect(screen.queryByText('Usuário ou senha inválidos.')).not.toBeInTheDocument()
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

  it('pede o usuário num campo de texto, sem maiúscula automática e sem falar em e-mail', () => {
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(<LoginPage />)

    const usuario = screen.getByLabelText('Usuário')
    expect(usuario).toHaveAttribute('type', 'text')
    expect(usuario).toHaveAttribute('autocomplete', 'username')
    expect(usuario).toHaveAttribute('autocapitalize', 'none')
    expect(document.body).not.toHaveTextContent(/e-mail/i)
  })

  it('leva um usuário de 255 caracteres, com espaços nas pontas, inteiro até o login', async () => {
    const user = userEvent.setup()
    const longName = `${'u'.repeat(242)}@example.test`
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/login': () => jsonResponse(401, { code: 'AUTH_INVALID_CREDENTIALS' }),
    })
    renderWithProviders(<LoginPage />)

    await user.click(screen.getByLabelText('Usuário'))
    await user.paste(`  ${longName}  `)
    await user.type(screen.getByLabelText('Senha'), 'senha-longa-1')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    await screen.findByRole('alert')
    expect(longName).toHaveLength(255)
    expect(bodySentTo('/auth/login')).toEqual({ username: longName, password: 'senha-longa-1' })
  })

  it('mostra sob o campo o erro de usuário que o servidor devolveu', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/login': () =>
        jsonResponse(400, {
          title: 'Dados inválidos',
          errors: [{ field: 'username', message: 'O usuário pode ter no máximo 255 caracteres.' }],
        }),
    })
    renderWithProviders(<LoginPage />)

    await user.type(screen.getByLabelText('Usuário'), 'usuaria')
    await user.type(screen.getByLabelText('Senha'), 'senha-longa-1')
    await user.click(screen.getByRole('button', { name: 'Entrar' }))

    await waitFor(() =>
      expectErrorUnderField(
        screen.getByLabelText('Usuário'),
        'O usuário pode ter no máximo 255 caracteres.',
      ),
    )
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('tem o link para quem esqueceu a senha', () => {
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(<LoginPage />)

    expect(screen.getByRole('link', { name: 'Esqueci minha senha' })).toHaveAttribute(
      'href',
      '/forgot-password',
    )
  })
})

describe('RegisterPage', () => {
  async function fillRegister(
    user: ReturnType<typeof userEvent.setup>,
    username = 'ana.exemplo',
  ) {
    await user.type(screen.getByLabelText('Nome'), 'Ana Exemplo')
    await user.type(screen.getByLabelText('Usuário'), username)
    await user.type(screen.getByLabelText('Senha'), 'senha-longa-1')
    await user.type(screen.getByLabelText('Confirmar senha'), 'senha-longa-1')
    await user.click(screen.getByRole('button', { name: 'Criar conta' }))
  }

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
    expectErrorUnderField(screen.getByLabelText('Usuário'), USERNAME_ERROR)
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

    await fillRegister(user)
    return screen.findByRole('alert')
  }

  it.each(['Nome', 'Usuário', 'Senha', 'Confirmar senha'])(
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

  it('usuário repetido: o erro fica sob o usuário e "entrar" é um link para /login', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/register': () =>
        jsonResponse(422, { code: 'USERNAME_ALREADY_TAKEN', detail: 'Este usuário já existe.' }),
    })
    renderWithProviders(<RegisterPage />)

    await fillRegister(user)

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Este usuário já existe. Tente entrar.')
    expect(within(alert).getByRole('link', { name: 'entrar' })).toHaveAttribute('href', '/login')
    const usuario = screen.getByLabelText('Usuário')
    expect(usuario).toHaveAttribute('aria-invalid', 'true')
    expect(usuario.getAttribute('aria-describedby')).toContain(alert.id)
  })

  it('o campo de usuário explica a regra, é de texto e nunca corta o que é digitado', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderWithProviders(<RegisterPage />)

    const usuario = screen.getByLabelText('Usuário')
    expect(usuario).toHaveAttribute('type', 'text')
    expect(usuario).toHaveAttribute('autocomplete', 'username')
    expect(usuario).toHaveAttribute('autocapitalize', 'none')
    expect(usuario).not.toHaveAttribute('maxlength')
    expect(usuario).toHaveAccessibleDescription(USERNAME_HINT)

    await user.click(usuario)
    await user.paste('a'.repeat(40))
    expect(usuario).toHaveValue('a'.repeat(40))
    expect(document.body).not.toHaveTextContent(/e-mail/i)
  })

  it.each(['ab', 'a'.repeat(33), 'joão', 'ana silva', 'ana@example.test', '   '])(
    'o usuário "%s" fica fora da regra de cadastro e nada é enviado',
    async (username) => {
      const user = userEvent.setup()
      mockApi({ '/auth/me': () => jsonResponse(401, {}) })
      renderWithProviders(<RegisterPage />)

      await fillRegister(user, username)

      expectErrorUnderField(screen.getByLabelText('Usuário'), USERNAME_ERROR)
      expectNoRequestTo('/auth/register')
    },
  )

  it('aceita maiúsculas e espaços nas pontas, enviando o usuário sem os espaços', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/register': () => jsonResponse(500, { detail: 'Falha no servidor.' }),
    })
    renderWithProviders(<RegisterPage />)

    await fillRegister(user, '  Ana.Silva_1-x  ')

    await screen.findByRole('alert')
    expect(bodySentTo('/auth/register')).toEqual({
      displayName: 'Ana Exemplo',
      username: 'Ana.Silva_1-x',
      password: 'senha-longa-1',
    })
  })

  function registerSucceeds() {
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/register': () => jsonResponse(201, { ...AUTHENTICATED_USER, recoveryCode: CODE }),
    })
  }

  it('mostra o código uma vez e exige confirmação', async () => {
    const user = userEvent.setup()
    const storage = watchStorage()
    registerSucceeds()
    const { client } = renderAuthRoutes('/register')

    await fillRegister(user)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Guarde seu código de recuperação' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Seu código' }).textContent).toBe(CODE)
    expect(
      screen.getByText(
        'Este código é a única forma de criar uma nova senha se você esquecer a atual. Ele aparece só agora.',
      ),
    ).toBeInTheDocument()
    // No way around the confirmation: no skip and no footer link.
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(screen.getAllByRole('button').map((button) => button.textContent)).toEqual([
      'Copiar código',
      'Continuar para a visão geral',
    ])

    await user.click(screen.getByRole('button', { name: 'Copiar código' }))
    expect(await screen.findByText('Código copiado.')).toBeInTheDocument()
    await expect(navigator.clipboard.readText()).resolves.toBe(CODE)

    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'))
    await user.click(screen.getByRole('button', { name: 'Copiar código' }))
    expect(
      await screen.findByText(
        'Não foi possível copiar. Selecione e copie o código manualmente.',
      ),
    ).toBeInTheDocument()
    expect(screen.queryByText('Código copiado.')).not.toBeInTheDocument()

    // The shared current-user cache gets the account, never the code.
    expect(client.getQueryData(['auth', 'me'])).toEqual(AUTHENTICATED_USER)
    expect(cachedState(client)).not.toContain(CODE)

    const proceed = screen.getByRole('button', { name: 'Continuar para a visão geral' })
    expect(proceed).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'Guardei meu código em um lugar seguro' }))
    expect(proceed).toBeEnabled()
    await user.click(proceed)

    expect(await screen.findByText('Área da conta')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(CODE)
    expect(cachedState(client)).not.toContain(CODE)
    expect(storage.writes).not.toHaveBeenCalled()
    expect(storage.open).not.toHaveBeenCalled()
  })

  it('recarregar o cadastro com a sessão aberta leva à visão geral', async () => {
    mockApi({ '/auth/me': () => jsonResponse(200, AUTHENTICATED_USER) })
    renderAuthRoutes('/register')

    expect(await screen.findByText('Área da conta')).toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Seu código' })).not.toBeInTheDocument()
  })
})

describe('ForgotPasswordPage', () => {
  const NOTICE =
    'Sem o código de recuperação não é possível criar uma nova senha. O Finora funciona só neste computador e ninguém consegue recuperar a conta por você.'

  async function fillRecovery(
    user: ReturnType<typeof userEvent.setup>,
    username = 'usuaria.teste',
  ) {
    await user.click(screen.getByLabelText('Usuário'))
    await user.paste(username)
    await user.type(screen.getByLabelText('Código de recuperação'), CODE)
    await user.type(screen.getByLabelText('Nova senha'), 'nova-senha-123')
    await user.type(screen.getByLabelText('Confirmar nova senha'), 'nova-senha-123')
    await user.click(screen.getByRole('button', { name: 'Redefinir senha' }))
  }

  it('Esqueci minha senha: campos, aviso, mensagens e redirecionamento de quem já entrou', async () => {
    const user = userEvent.setup()
    let answer: () => Response | Promise<Response> = () => jsonResponse(404, {})
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/recover': () => answer(),
    })
    const view = renderAuthRoutes('/forgot-password')

    expect(screen.getByRole('heading', { level: 1, name: 'Esqueci minha senha' })).toBeInTheDocument()
    const usuario = screen.getByLabelText('Usuário')
    expect(usuario).toHaveAttribute('type', 'text')
    expect(usuario).toHaveAttribute('autocomplete', 'username')
    expect(usuario).toHaveAttribute('autocapitalize', 'none')
    const codigo = screen.getByLabelText('Código de recuperação')
    expect(codigo).toHaveAttribute('autocomplete', 'off')
    await user.click(codigo)
    await user.paste('A'.repeat(64))
    expect(codigo).toHaveValue('A'.repeat(64))
    await user.clear(codigo)
    expect(screen.getByLabelText('Nova senha')).toHaveAccessibleDescription(
      'Entre 8 e 72 caracteres.',
    )
    expect(screen.getByText(NOTICE)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Voltar para entrar' })).toHaveAttribute('href', '/login')
    expect(document.body).not.toHaveTextContent(/e-mail/i)

    const submit = screen.getByRole('button', { name: 'Redefinir senha' })
    await user.click(submit)
    expectErrorUnderField(screen.getByLabelText('Usuário'), 'Informe seu usuário.')
    expectErrorUnderField(codigo, 'Informe o código de recuperação.')
    expectErrorUnderField(
      screen.getByLabelText('Nova senha'),
      'A nova senha deve ter entre 8 e 72 caracteres.',
    )
    await user.type(screen.getByLabelText('Nova senha'), 'nova-senha-123')
    await user.type(screen.getByLabelText('Confirmar nova senha'), 'nova-senha-999')
    await user.click(submit)
    expectErrorUnderField(
      screen.getByLabelText('Confirmar nova senha'),
      'A confirmação não coincide com a nova senha.',
    )
    expectNoRequestTo('/auth/recover')

    answer = () => jsonResponse(401, { code: 'AUTH_RECOVERY_INVALID', detail: 'Outro texto.' })
    await user.type(screen.getByLabelText('Usuário'), 'usuaria.teste')
    await user.type(codigo, CODE)
    await user.clear(screen.getByLabelText('Confirmar nova senha'))
    await user.type(screen.getByLabelText('Confirmar nova senha'), 'nova-senha-123')
    await user.click(submit)
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Usuário ou código de recuperação inválidos.',
    )
    expect(bodySentTo('/auth/recover')).toEqual({
      username: 'usuaria.teste',
      recoveryCode: CODE,
      newPassword: 'nova-senha-123',
    })

    answer = () =>
      jsonResponse(429, {
        code: 'AUTH_TOO_MANY_ATTEMPTS',
        detail: 'Muitas tentativas de acesso. Tente novamente mais tarde.',
      })
    await user.click(submit)
    expect(
      await screen.findByText('Muitas tentativas de acesso. Tente novamente mais tarde.'),
    ).toBeInTheDocument()

    let release: (response: Response) => void = () => {}
    answer = () => new Promise<Response>((resolve) => (release = resolve))
    await user.click(submit)
    expect(await screen.findByRole('button', { name: 'Redefinindo…' })).toHaveAttribute('aria-disabled', 'true')
    release(jsonResponse(500, { detail: 'Falha no servidor.' }))
    expect(await screen.findByText('Falha no servidor.')).toBeInTheDocument()

    view.unmount()
    mockApi({ '/auth/me': () => jsonResponse(200, AUTHENTICATED_USER) })
    renderAuthRoutes('/forgot-password')
    expect(await screen.findByText('Área da conta')).toBeInTheDocument()
  })

  it('leva um usuário de 255 caracteres, com espaços nas pontas, inteiro até a recuperação', async () => {
    const user = userEvent.setup()
    const longName = `${'u'.repeat(242)}@example.test`
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/recover': () => jsonResponse(401, { code: 'AUTH_RECOVERY_INVALID' }),
    })
    renderAuthRoutes('/forgot-password')

    await fillRecovery(user, `  ${longName}  `)

    await screen.findByRole('alert')
    expect(longName).toHaveLength(255)
    expect(bodySentTo('/auth/recover')).toMatchObject({ username: longName })
  })

  it('recuperação: novo código e botão Entrar', async () => {
    const user = userEvent.setup()
    const storage = watchStorage()
    const newCode = 'M4N5P-6Q7R8-S9TVW-X0Y1Z'
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/recover': () => jsonResponse(200, { recoveryCode: newCode }),
    })
    const { client } = renderAuthRoutes('/forgot-password')

    await fillRecovery(user)

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Guarde seu código de recuperação' }),
    ).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Seu código' }).textContent).toBe(newCode)
    expect(screen.queryByRole('link', { name: 'Voltar para entrar' })).not.toBeInTheDocument()
    const enter = screen.getByRole('button', { name: 'Entrar' })
    expect(enter).toBeDisabled()
    expect(cachedState(client)).not.toContain(newCode)

    await user.click(screen.getByRole('checkbox', { name: 'Guardei meu código em um lugar seguro' }))
    await user.click(enter)

    // The login screen: the recovery does not sign anybody in.
    expect(
      await screen.findByRole('heading', { level: 1, name: 'Entrar no Finora' }),
    ).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(newCode)
    expect(cachedState(client)).not.toContain(newCode)
    expect(storage.writes).not.toHaveBeenCalled()
    expect(storage.open).not.toHaveBeenCalled()
  })

  it('recuperação: erro de rede', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/recover': () => {
        throw new TypeError('fetch failed')
      },
    })
    renderAuthRoutes('/forgot-password')

    await fillRecovery(user)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível confirmar a redefinição. Tente entrar com a nova senha.',
    )
    // The form stays as typed, and nothing is sent again by itself.
    expect(screen.getByLabelText('Usuário')).toHaveValue('usuaria.teste')
    expect(screen.getByLabelText('Código de recuperação')).toHaveValue(CODE)
    expect(screen.getByLabelText('Nova senha')).toHaveValue('nova-senha-123')
    expect(requestsTo('/auth/recover')).toHaveLength(1)
  })

  it('recuperação: sem rede o pedido não fica na espera para ser enviado depois', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/recover': () => {
        throw new TypeError('fetch failed')
      },
    })
    renderAuthRoutes('/forgot-password')
    onlineManager.setOnline(false)

    await fillRecovery(user)

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Não foi possível confirmar a redefinição. Tente entrar com a nova senha.',
    )
    onlineManager.setOnline(true)
    expect(requestsTo('/auth/recover')).toHaveLength(1)
  })
})

const RETURNED_CODE = 'M4N5P-6Q7R8-S9TVW-X0Y1Z'

/** The three public forms that send a secret, and how each is filled and answered. */
const SECRET_FORMS = [
  {
    name: 'login',
    page: '/login',
    endpoint: '/auth/login',
    fields: [
      ['Usuário', 'usuaria.teste'],
      ['Senha', 'senha-longa-1'],
    ],
    busy: 'Entrando…',
    leave: 'Criar conta',
    secrets: ['senha-longa-1'],
    refusal: { status: 401, body: { code: 'AUTH_INVALID_CREDENTIALS' } },
    message: 'Usuário ou senha inválidos.',
    success: { status: 200, body: AUTHENTICATED_USER },
  },
  {
    name: 'cadastro',
    page: '/register',
    endpoint: '/auth/register',
    fields: [
      ['Nome', 'Ana Exemplo'],
      ['Usuário', 'ana.exemplo'],
      ['Senha', 'senha-longa-1'],
      ['Confirmar senha', 'senha-longa-1'],
    ],
    busy: 'Criando conta…',
    leave: 'Entrar',
    secrets: ['senha-longa-1'],
    refusal: { status: 422, body: { code: 'USERNAME_ALREADY_TAKEN' } },
    message: 'Este usuário já existe. Tente entrar.',
    success: { status: 201, body: { ...AUTHENTICATED_USER, recoveryCode: RETURNED_CODE } },
  },
  {
    name: 'recuperação',
    page: '/forgot-password',
    endpoint: '/auth/recover',
    fields: [
      ['Usuário', 'usuaria.teste'],
      ['Código de recuperação', CODE],
      ['Nova senha', 'nova-senha-123'],
      ['Confirmar nova senha', 'nova-senha-123'],
    ],
    busy: 'Redefinindo…',
    leave: 'Voltar para entrar',
    secrets: [CODE, 'nova-senha-123'],
    refusal: { status: 401, body: { code: 'AUTH_RECOVERY_INVALID' } },
    message: 'Usuário ou código de recuperação inválidos.',
    success: { status: 200, body: { recoveryCode: RETURNED_CODE } },
  },
]

describe.each(SECRET_FORMS)('formulário de $name com o pedido a caminho', (form) => {
  /** Fills the form and sends it with Enter from its last field. */
  async function send(user: ReturnType<typeof userEvent.setup>) {
    for (const [label, value] of form.fields) {
      await user.click(screen.getByLabelText(label))
      await user.paste(value)
    }
    await user.keyboard('{Enter}')
  }

  /** The request stays on the way until the test releases it. */
  function holdAnswer() {
    let release: (response: Response) => void = () => {}
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      [form.endpoint]: () => new Promise<Response>((resolve) => (release = resolve)),
    })
    return (status: number, body: unknown) => release(jsonResponse(status, body))
  }

  function expectNoSecretCached(client: QueryClient) {
    for (const secret of [...form.secrets, RETURNED_CODE]) {
      expect(cachedState(client)).not.toContain(secret)
    }
  }

  it('não deixa editar, mantém o foco, e o erro cai no que foi enviado', async () => {
    const user = userEvent.setup()
    const release = holdAnswer()
    renderAuthRoutes(form.page)
    await send(user)
    await screen.findByRole('button', { name: form.busy })

    const [lastLabel] = form.fields[form.fields.length - 1]
    expect(screen.getByLabelText(lastLabel)).toHaveFocus()
    for (const [label, value] of form.fields) {
      const field = screen.getByLabelText(label)
      // Read-only, never disabled: a disabled field would drop the focus.
      expect(field).toHaveAttribute('readonly')
      expect(field).toBeEnabled()
      await user.type(field, 'x')
      await user.paste('colado')
      expect(field).toHaveValue(value)
    }

    release(form.refusal.status, form.refusal.body)

    expect(await screen.findByRole('alert')).toHaveTextContent(form.message)
    for (const [label, value] of form.fields) {
      expect(screen.getByLabelText(label)).toHaveValue(value)
      expect(screen.getByLabelText(label)).not.toHaveAttribute('readonly')
    }
    await user.type(screen.getByLabelText(lastLabel), 'x')
    expect(screen.getByLabelText(lastLabel)).not.toHaveValue(form.fields[form.fields.length - 1][1])
  })

  it('não guarda segredo em cache: a caminho e depois da recusa', async () => {
    const user = userEvent.setup()
    const release = holdAnswer()
    const { client } = renderAuthRoutes(form.page)
    await send(user)
    await screen.findByRole('button', { name: form.busy })
    expectNoSecretCached(client)

    release(form.refusal.status, form.refusal.body)

    await screen.findByRole('alert')
    expectNoSecretCached(client)
    // The request itself still carried them.
    for (const secret of form.secrets) {
      expect(JSON.stringify(bodySentTo(form.endpoint))).toContain(secret)
    }
  })

  it.each([
    ['recusa', form.refusal],
    ['sucesso', form.success],
  ])('não guarda segredo em cache ao sair da tela antes da resposta (%s)', async (_case, answer) => {
    const user = userEvent.setup()
    const release = holdAnswer()
    const { client, unmount } = renderAuthRoutes(form.page)
    await send(user)
    await screen.findByRole('button', { name: form.busy })

    // Only the login page can still be left by its link while it waits; the
    // other two can only be taken off the screen.
    if (form.name === 'login') await user.click(screen.getByRole('link', { name: form.leave }))
    else unmount()
    expect(screen.queryByRole('button', { name: form.busy })).not.toBeInTheDocument()
    expectNoSecretCached(client)

    release(answer.status, answer.body)

    await waitFor(() => expect(client.isMutating()).toBe(0))
    expectNoSecretCached(client)
  })

  it('sem rede não fica na espera para ser enviado depois', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      [form.endpoint]: () => {
        throw new TypeError('fetch failed')
      },
    })
    const { client } = renderAuthRoutes(form.page)
    onlineManager.setOnline(false)

    await send(user)

    expect(await screen.findByRole('alert')).toBeInTheDocument()
    expectNoSecretCached(client)
    onlineManager.setOnline(true)
    expect(requestsTo(form.endpoint)).toHaveLength(1)
  })
})

describe.each(SECRET_FORMS)('formulário de $name enviado pelo botão com o teclado', (form) => {
  const submitName = { login: 'Entrar', cadastro: 'Criar conta', recuperação: 'Redefinir senha' }[form.name]!

  /** Fills the form, holds the answer and tabs from the last field to the submit button. */
  async function reachSubmit(user: ReturnType<typeof userEvent.setup>) {
    let release: (response: Response) => void = () => {}
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      [form.endpoint]: () => new Promise<Response>((resolve) => (release = resolve)),
    })
    renderAuthRoutes(form.page)
    for (const [label, value] of form.fields) {
      await user.click(screen.getByLabelText(label))
      await user.paste(value)
    }
    const submit = screen.getByRole('button', { name: submitName })
    for (let step = 0; step < 6 && document.activeElement !== submit; step++) await user.tab()
    expect(submit).toHaveFocus()
    return { submit, release: (status: number, body: unknown) => release(jsonResponse(status, body)) }
  }

  it('o botão guarda o foco durante o pedido e depois da recusa, e o Tab segue dali', async () => {
    const user = userEvent.setup()
    const { submit, release } = await reachSubmit(user)

    await user.keyboard('{Enter}')

    await screen.findByRole('button', { name: form.busy })
    // A disabled button loses the focus in a browser: it only says it is busy.
    expect(submit).not.toHaveAttribute('disabled')
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    expect(submit).toHaveFocus()

    release(form.refusal.status, form.refusal.body)

    expect(await screen.findByRole('alert')).toHaveTextContent(form.message)
    expect(submit).not.toHaveAttribute('aria-disabled')
    expect(submit).toHaveFocus()
    expect(submit.closest('form')).toContainElement(document.activeElement as HTMLElement)
    // Back into the form, then forward again in its order, and on past its end.
    const [lastLabel] = form.fields[form.fields.length - 1]
    await user.tab({ shift: true })
    expect(submit.closest('form')).toContainElement(document.activeElement as HTMLElement)
    expect(document.activeElement).toBe(
      screen.getByLabelText(lastLabel).parentElement!.querySelector('button') ??
        screen.getByLabelText(lastLabel),
    )
    await user.tab()
    expect(submit).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('link', { name: form.name === 'login' ? 'Esqueci minha senha' : form.leave })).toHaveFocus()
  })

  it('um segundo Enter, no campo ou no botão, não envia de novo', async () => {
    const user = userEvent.setup()
    const { submit, release } = await reachSubmit(user)

    await user.keyboard('{Enter}')
    await screen.findByRole('button', { name: form.busy })
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Enter}')
    await user.click(screen.getByLabelText(form.fields[0][0]))
    await user.keyboard('{Enter}')

    expect(requestsTo(form.endpoint)).toHaveLength(1)
    release(form.refusal.status, form.refusal.body)
    await screen.findByRole('alert')
    expect(requestsTo(form.endpoint)).toHaveLength(1)

    // Once answered, the form can be sent again.
    await user.click(submit)
    await waitFor(() => expect(requestsTo(form.endpoint)).toHaveLength(2))
  })

  it('dois envios no mesmo instante fazem um pedido só', async () => {
    const user = userEvent.setup()
    const { submit } = await reachSubmit(user)

    // Before React has rendered anything about the first one.
    act(() => {
      fireEvent.submit(submit.closest('form')!)
      fireEvent.submit(submit.closest('form')!)
    })
    await screen.findByRole('button', { name: form.busy })

    expect(requestsTo(form.endpoint)).toHaveLength(1)
  })
})

describe.each(SECRET_FORMS)('formulário de $name só com o teclado', (form) => {
  const [submitName, order] = {
    login: ['Entrar', ['Usuário', 'Senha', 'Mostrar senha', 'Entrar', 'Esqueci minha senha', 'Criar conta']],
    cadastro: [
      'Criar conta',
      ['Nome', 'Usuário', 'Senha', 'Mostrar senha', 'Confirmar senha', 'Mostrar confirmação da senha']
        .concat(['Criar conta', 'Entrar']),
    ],
    recuperação: [
      'Redefinir senha',
      ['Usuário', 'Código de recuperação', 'Nova senha', 'Mostrar nova senha', 'Confirmar nova senha']
        .concat(['Mostrar confirmação da nova senha', 'Redefinir senha', 'Voltar para entrar']),
    ],
  }[form.name] as [string, string[]]

  const control = (name: string) =>
    screen.queryByLabelText(name) ?? screen.queryByRole('button', { name }) ?? screen.getByRole('link', { name })

  // Many steps, so a loaded run needs more than the default. A timeout here does
  // not stop the test: it goes on tabbing and typing into the next form.
  it('o Tab segue a ordem da tela e o Enter leva até o fim', { timeout: 20_000 }, async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      [form.endpoint]: () => jsonResponse(form.success.status, form.success.body),
    })
    renderAuthRoutes(form.page)

    const values = new Map(form.fields.map(([label, value]) => [label, value]))
    for (const name of order) {
      await user.tab()
      expect(control(name), name).toHaveFocus()
      const value = values.get(name)
      if (value) await user.keyboard(value)
    }
    const submit = screen.getByRole('button', { name: submitName })
    for (let step = 0; step < 3 && document.activeElement !== submit; step++) await user.tab({ shift: true })
    expect(submit).toHaveFocus()
    await user.keyboard('{Enter}')

    if (form.name !== 'login') {
      // The recovery-code step: copy, say it is kept, move on.
      await screen.findByRole('button', { name: 'Copiar código' })
      await user.tab()
      expect(control('Copiar código')).toHaveFocus()
      await user.keyboard('{Enter}')
      expect(await screen.findByText('Código copiado.')).toBeInTheDocument()
      await user.tab()
      expect(screen.getByRole('checkbox')).toHaveFocus()
      await user.keyboard(' ')
      await user.tab()
      expect(control(form.name === 'cadastro' ? 'Continuar para a visão geral' : 'Entrar')).toHaveFocus()
      await user.keyboard('{Enter}')
    }

    const arrival = form.name === 'recuperação' ? 'Entrar no Finora' : 'Área da conta'
    expect(await screen.findByText(arrival)).toBeInTheDocument()
    expect(requestsTo(form.endpoint)).toHaveLength(1)
  })
})

/** Every step the history took, refused ones included: listening ahead of the app. */
const historySteps = vi.hoisted(() => {
  const taken = { count: 0 }
  window.addEventListener('popstate', () => { taken.count += 1 })
  return taken
})

/** Asks the history to move, and lets a refused step be undone. */
async function traverse(delta: number) {
  const before = historySteps.count
  act(() => window.history.go(delta))
  await waitFor(() => expect(historySteps.count).toBeGreaterThan(before))
  await act(() => new Promise<void>((done) => setTimeout(done, 50)))
}

describe.each(SECRET_FORMS.filter((form) => form.name !== 'login'))(
  'a saída da página de $name com o pedido a caminho',
  (form) => {
    const linkFromLogin = form.name === 'cadastro' ? 'Criar conta' : 'Esqueci minha senha'
    const submitName = form.name === 'cadastro' ? 'Criar conta' : 'Redefinir senha'
    const out = () => screen.getByRole('link', { name: form.leave })
    const atLogin = () => screen.queryByRole('heading', { level: 1, name: 'Entrar no Finora' })
    let release: (response: Response) => void = () => {}

    /** Real router and history: the login page first, then the form's by its link. */
    async function arrive(user: ReturnType<typeof userEvent.setup>) {
      window.history.replaceState(null, '', '/login')
      mockApi({
        '/auth/me': () => jsonResponse(401, {}),
        [form.endpoint]: () => new Promise<Response>((resolve) => (release = resolve)),
      })
      render(
        <QueryClientProvider client={newClient()}>
          <BrowserRouter>
            <Routes>
              <Route path="/login" element={<LoginPage />} />
              <Route path="/register" element={<RegisterPage />} />
              <Route path="/forgot-password" element={<ForgotPasswordPage />} />
              <Route path="/dashboard" element={<p>Área da conta</p>} />
            </Routes>
          </BrowserRouter>
        </QueryClientProvider>,
      )
      await user.click(screen.getByRole('link', { name: linkFromLogin }))
      expect(window.location.pathname).toBe(form.page)
    }

    async function send(user: ReturnType<typeof userEvent.setup>) {
      for (const [label, value] of form.fields) {
        await user.click(screen.getByLabelText(label))
        await user.paste(value)
      }
      await user.keyboard('{Enter}')
    }

    async function sendAndWait(user: ReturnType<typeof userEvent.setup>) {
      await send(user)
      await screen.findByRole('button', { name: form.busy })
    }

    function expectStillWaiting() {
      expect(window.location.pathname).toBe(form.page)
      expect(screen.getByRole('button', { name: form.busy })).toBeInTheDocument()
    }

    async function expectTheCode() {
      await act(async () => release(jsonResponse(form.success.status, form.success.body)))
      expect((await screen.findByRole('group', { name: 'Seu código' })).textContent).toBe(RETURNED_CODE)
      expect(requestsTo(form.endpoint)).toHaveLength(1)
    }

    it('o link não sai com clique, Enter nem botão do meio, e o código aparece', async () => {
      const user = userEvent.setup()
      await arrive(user)
      await sendAndWait(user)
      await user.click(out())
      expectStillWaiting()
      expect(out()).toHaveAttribute('aria-disabled', 'true')
      out().focus()
      await user.keyboard('{Enter}')
      expectStillWaiting()
      const middle = new MouseEvent('auxclick', { bubbles: true, cancelable: true, button: 1 })
      // False: its default, opening the link, was refused.
      expect(fireEvent(out(), middle)).toBe(false)
      expectStillWaiting()

      await expectTheCode()
    })

    it('voltar e avançar não saem, e o código aparece', async () => {
      const user = userEvent.setup()
      await arrive(user)
      // Out to the login page and back, so there is somewhere to go forward to.
      await user.click(out())
      await traverse(-1)
      expect(window.location.pathname).toBe(form.page)
      await sendAndWait(user)

      await traverse(1)
      expectStillWaiting()
      await traverse(-1)
      expectStillWaiting()
      await traverse(-1)
      expectStillWaiting()

      await expectTheCode()
    })

    it.each([
      ['recusa', () => release(jsonResponse(form.refusal.status, form.refusal.body)), true],
      ['falha do servidor', () => release(jsonResponse(500, { detail: 'Falha no servidor.' })), true],
      ['falta de conexão', () => {}, false],
    ])('depois de %s o link e o voltar funcionam na hora', async (_case, answer, connected) => {
      const user = userEvent.setup()
      await arrive(user)
      if (connected) {
        await sendAndWait(user)
        await act(async () => answer())
      } else {
        mockApi({
          '/auth/me': () => jsonResponse(401, {}),
          [form.endpoint]: () => {
            throw new TypeError('fetch failed')
          },
        })
        onlineManager.setOnline(false)
        await send(user)
      }
      await screen.findByRole('alert')

      expect(out()).not.toHaveAttribute('aria-disabled')
      await traverse(-1)
      expect(atLogin()).toBeInTheDocument()
      await traverse(1)
      await user.click(out())
      expect(atLogin()).toBeInTheDocument()
    })

    it('antes de enviar e depois do código guardado, link, voltar e o botão seguem como antes', async () => {
      const user = userEvent.setup()
      await arrive(user)

      expect(out()).not.toHaveAttribute('aria-disabled')
      await traverse(-1)
      expect(atLogin()).toBeInTheDocument()
      await traverse(1)
      await user.click(out())
      expect(atLogin()).toBeInTheDocument()
      await traverse(-1)

      await sendAndWait(user)
      await expectTheCode()
      await user.click(screen.getByRole('checkbox', { name: 'Guardei meu código em um lugar seguro' }))
      await user.click(
        screen.getByRole('button', {
          name: form.name === 'cadastro' ? 'Continuar para a visão geral' : 'Entrar',
        }),
      )
      expect(window.location.pathname).toBe(form.name === 'cadastro' ? '/dashboard' : '/login')
      expect(isDialogHeld()).toBe(false)
      const at = window.history.state.idx
      await traverse(-1)
      expect(window.history.state.idx).toBe(at - 1)
    })

    it('o foco chega ao link pelo Tab durante a espera e fica nele depois da recusa', async () => {
      const user = userEvent.setup()
      await arrive(user)
      await sendAndWait(user)
      const submit = screen.getByRole('button', { name: form.busy })
      for (let step = 0; step < 6 && document.activeElement !== submit; step++) await user.tab()
      expect(submit).toHaveFocus()
      await user.tab()
      expect(out()).toHaveFocus()
      expect(submit).toHaveTextContent(form.busy)

      await act(async () => release(jsonResponse(form.refusal.status, form.refusal.body)))

      expect(await screen.findByRole('button', { name: submitName })).not.toHaveAttribute('aria-disabled')
      expect(out()).toHaveFocus()
    })

    it('o link indisponível parece indisponível, também sob o ponteiro', async () => {
      const user = userEvent.setup()
      await arrive(user)
      const sheets = [...cssRules('index.css'), ...cssRules('features/auth/auth.css')]
      expect(declaredValue(out(), 'opacity', sheets)).toBeUndefined()

      await sendAndWait(user)

      expect(declaredValue(out(), 'opacity', sheets)).toBe('0.5')
      expect(declaredValue(out(), 'cursor', sheets)).toBe('not-allowed')
      expect(declaredValue(out(), 'text-decoration-color', sheets)).toBe('var(--border-strong)')
    })
  },
)

describe('o botão ocupado dos três formulários', () => {
  const src = join(dirname(fileURLToPath(import.meta.url)), '../..')
  const require = createRequire(join(src, '..', 'package.json'))
  const read = (path: string) => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
  const packages: Record<string, () => string> = {
    'tailwindcss/theme.css': () => require.resolve('tailwindcss/theme.css'),
    'tailwindcss/utilities.css': () => require.resolve('tailwindcss/utilities.css'),
    'tw-animate-css': () => join(src, '..', 'node_modules/tw-animate-css/dist/tw-animate.css'),
  }

  /** The opacity and cursor that the element's `variant:` utilities give it. */
  async function looks(element: Element, variant: 'disabled' | 'aria-disabled') {
    const compiler = await compile(read(join(src, 'kit.css')), {
      base: src,
      loadStylesheet: async (id, base) => {
        const path = packages[id]?.() ?? join(base, id)
        return { path, base: dirname(path), content: read(path) }
      },
    })
    const names = [...element.classList].filter(
      (name) => name.startsWith(`${variant}:`) && name.split(':').length === 2,
    )
    const css = compiler.build(names)
    const declared: Record<string, string> = {}
    for (const name of names) {
      const start = css.indexOf(`.${name.replace(/[^\w-]/g, (char) => `\\${char}`)}`)
      if (start === -1) continue
      let end = css.indexOf('{', start) + 1
      for (let depth = 1; depth > 0 && end < css.length; end++) {
        if (css[end] === '{') depth++
        if (css[end] === '}') depth--
      }
      for (const [, property, value] of css.slice(start, end).matchAll(/(opacity|cursor):\s*([^;}]+)/g)) {
        declared[property] = value.trim()
      }
    }
    return declared
  }

  it.each(SECRET_FORMS)('o de $name parece um botão desativado do kit', async (form) => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      [form.endpoint]: () => new Promise<Response>(() => {}),
    })
    renderAuthRoutes(form.page)
    for (const [label, value] of form.fields) {
      await user.click(screen.getByLabelText(label))
      await user.paste(value)
    }
    await user.keyboard('{Enter}')

    const button = await screen.findByRole('button', { name: form.busy })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    const busy = await looks(button, 'aria-disabled')
    expect(busy).toEqual({ opacity: '50%', cursor: 'not-allowed' })
    expect(busy).toEqual(await looks(button, 'disabled'))
  })
})

describe('o botão ocupado e o botão desativado', () => {
  const SHARED = cssRules('index.css')

  /** What the shared sheet declares for each of the two ways of being unavailable. */
  function looks(theme: 'light' | 'dark', variant: string, state: string) {
    const root = document.documentElement
    root.dataset.theme = theme
    const host = document.createElement('div')
    host.innerHTML = `<button class="btn ${variant}" ${state}>Entrar</button>`
    document.body.append(host)
    const button = host.querySelector('button')!
    const declared = Object.fromEntries(
      ['opacity', 'cursor', 'background', 'color', 'border-color', 'box-shadow'].map((property) => [
        property,
        declaredValue(button, property, SHARED),
      ]),
    )
    host.remove()
    delete root.dataset.theme
    return declared
  }

  const DISABLED = 'type="button" disabled'
  const BUSY = 'type="submit" aria-disabled="true"'

  it.each(['light', 'dark'] as const)('são iguais no tema %s', (theme) => {
    for (const variant of ['btn-primary', 'btn-secondary']) {
      expect(looks(theme, variant, BUSY)).toEqual(looks(theme, variant, DISABLED))
      expect(looks(theme, variant, BUSY)).toMatchObject({ opacity: '0.55', cursor: 'not-allowed' })
    }
  })

  it('o primário usa um fundo discreto só no tema escuro', () => {
    expect(looks('dark', 'btn-primary', DISABLED)).toMatchObject({
      background: 'var(--bg-inset)',
      color: 'var(--ink-primary)',
      'box-shadow': 'none',
    })
    expect(looks('light', 'btn-primary', DISABLED)).toMatchObject({
      background: 'var(--cta-bg)',
      color: 'var(--cta-ink)',
    })
  })

  it('outro controle com aria-disabled fica como estava', () => {
    const other = looks('dark', 'btn-primary', 'type="button" aria-disabled="true"')
    expect(other).toMatchObject({ background: 'var(--cta-bg)' })
    expect(other.opacity).toBeUndefined()
  })
})

describe('código de recuperação digitado', () => {
  async function sendRecovery(user: ReturnType<typeof userEvent.setup>, typed: string) {
    await user.type(screen.getByLabelText('Usuário'), 'usuaria.teste')
    if (typed) {
      await user.click(screen.getByLabelText('Código de recuperação'))
      await user.paste(typed)
    }
    await user.type(screen.getByLabelText('Nova senha'), 'nova-senha-123')
    await user.type(screen.getByLabelText('Confirmar nova senha'), 'nova-senha-123')
    await user.click(screen.getByRole('button', { name: 'Redefinir senha' }))
  }

  // The API normalizes and limits the length of what was typed: the form must
  // not change it first.
  it.each([
    ['com espaços nas pontas', `  ${CODE}  `],
    ['com tabulações nas pontas', `\t${CODE}\t`],
    ['com espaços não separáveis nas pontas', `\u00a0${CODE}\u00a0`],
    ['passando de 64 caracteres só por causa dos espaços', `${CODE}${' '.repeat(50)}`],
    ['em minúsculas e sem hífens', CODE.toLowerCase().replaceAll('-', ' ')],
  ])('vai como foi digitado: %s', async (_case, typed) => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      '/auth/recover': () => jsonResponse(401, { code: 'AUTH_RECOVERY_INVALID' }),
    })
    renderAuthRoutes('/forgot-password')

    await sendRecovery(user, typed)

    await screen.findByRole('alert')
    expect(bodySentTo('/auth/recover')).toMatchObject({ recoveryCode: typed })
  })

  it.each([
    ['vazio', ''],
    ['só com espaços', '    '],
    ['só com espaços não separáveis', '\u00a0\u00a0'],
  ])('campo %s continua pedindo o código, sem enviar', async (_case, typed) => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderAuthRoutes('/forgot-password')

    await sendRecovery(user, typed)

    expectErrorUnderField(
      screen.getByLabelText('Código de recuperação'),
      'Informe o código de recuperação.',
    )
    expectNoRequestTo('/auth/recover')
  })
})

describe('código na tela de uma página pública quando a leitura da sessão falha', () => {
  const failures: [string, () => Response][] = [
    ['500', () => jsonResponse(500, {})],
    [
      'falha de rede',
      () => {
        throw new TypeError('fetch failed')
      },
    ],
  ]
  const pages = SECRET_FORMS.filter((form) => form.name !== 'login')

  describe.each(pages)('$name', (form) => {
    it.each(failures)(
      'o código fica: leitura atrasada e leitura nova em %s',
      async (_case, failure) => {
        const user = userEvent.setup()
        let settle: () => void = () => {}
        let reading: () => Response | Promise<Response> = () =>
          new Promise<Response>((resolve, reject) => {
            settle = () => {
              try {
                resolve(failure())
              } catch (error) {
                reject(error)
              }
            }
          })
        mockApi({
          '/auth/me': () => reading(),
          [form.endpoint]: () => jsonResponse(form.success.status, form.success.body),
        })
        const { client } = renderAuthRoutes(form.page)
        for (const [label, value] of form.fields) {
          await user.click(screen.getByLabelText(label))
          await user.paste(value)
        }
        await user.keyboard('{Enter}')
        await screen.findByRole('group', { name: 'Seu código' })

        await act(async () => {
          settle()
          reading = failure
          await client.refetchQueries({ queryKey: ['auth', 'me'] })
          await new Promise((resolve) => setTimeout(resolve, 20))
        })

        expect(client.getQueryState(['auth', 'me'])?.status).toBe('error')
        expect(screen.getByRole('group', { name: 'Seu código' }).textContent).toBe(RETURNED_CODE)
        expect(cachedState(client)).not.toContain(RETURNED_CODE)
      },
    )
  })
})

const TOO_MANY_BYTES =
  'A senha é longa demais: letras com acento, emojis e alguns símbolos ocupam mais espaço. Use uma senha mais curta.'

/** The two public forms that set a password, the field and what else they ask. */
const PASSWORD_SETTING_FORMS = [
  {
    name: 'cadastro',
    page: '/register',
    endpoint: '/auth/register',
    others: [
      ['Nome', 'Ana Exemplo'],
      ['Usuário', 'ana.exemplo'],
    ],
    field: 'Senha',
    confirmation: 'Confirmar senha',
    bodyKey: 'password',
    submit: 'Criar conta',
    success: { status: 201, body: { ...AUTHENTICATED_USER, recoveryCode: CODE } },
  },
  {
    name: 'recuperação',
    page: '/forgot-password',
    endpoint: '/auth/recover',
    others: [
      ['Usuário', 'usuaria.teste'],
      ['Código de recuperação', CODE],
    ],
    field: 'Nova senha',
    confirmation: 'Confirmar nova senha',
    bodyKey: 'newPassword',
    submit: 'Redefinir senha',
    success: { status: 200, body: { recoveryCode: CODE } },
  },
]

describe.each(PASSWORD_SETTING_FORMS)('limite de bytes da senha no formulário de $name', (form) => {
  async function send(user: ReturnType<typeof userEvent.setup>, password: string) {
    for (const [label, value] of [...form.others, [form.field, password], [form.confirmation, password]]) {
      await user.clear(screen.getByLabelText(label))
      await user.click(screen.getByLabelText(label))
      await user.paste(value)
    }
    await user.click(screen.getByRole('button', { name: form.submit }))
  }

  // 37, 25 and 19 characters: inside 8 to 72, over 72 bytes.
  it.each(['é'.repeat(37), '€'.repeat(25), '😀'.repeat(19), `${'é'.repeat(36)}a`])(
    'a senha "%s" passa de 72 bytes: erro no campo e nada é enviado',
    async (password) => {
      const user = userEvent.setup()
      mockApi({ '/auth/me': () => jsonResponse(401, {}) })
      renderAuthRoutes(form.page)

      await send(user, password)

      const field = screen.getByLabelText(form.field)
      expectErrorUnderField(field, TOO_MANY_BYTES)
      expect(field).not.toHaveAttribute('maxlength')
      expect(field).toHaveValue(password)
      expectNoRequestTo(form.endpoint)
    },
  )

  it('com exatamente 72 bytes a senha é enviada inteira', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(401, {}),
      [form.endpoint]: () => jsonResponse(form.success.status, form.success.body),
    })
    renderAuthRoutes(form.page)

    await send(user, 'é'.repeat(36))

    await screen.findByRole('group', { name: 'Seu código' })
    expect(bodySentTo(form.endpoint)).toMatchObject({ [form.bodyKey]: 'é'.repeat(36) })
  })

  it('com mais de 72 caracteres só aparece a mensagem de tamanho', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(401, {}) })
    renderAuthRoutes(form.page)

    await send(user, 'é'.repeat(73))

    expect(screen.getByLabelText(form.field)).toHaveAccessibleDescription(
      /senha deve ter entre 8 e 72 caracteres\.$/,
    )
    expect(screen.queryByText(TOO_MANY_BYTES)).not.toBeInTheDocument()
  })

  it('a recusa da API vai para o campo, o digitado fica e a senha corrigida é aceita', async () => {
    const user = userEvent.setup()
    let answer = () =>
      jsonResponse(400, {
        title: 'Dados inválidos',
        errors: [{ field: form.bodyKey, message: TOO_MANY_BYTES }],
      })
    mockApi({ '/auth/me': () => jsonResponse(401, {}), [form.endpoint]: () => answer() })
    renderAuthRoutes(form.page)

    await send(user, 'senha-longa-1')

    await waitFor(() =>
      expectErrorUnderField(screen.getByLabelText(form.field), TOO_MANY_BYTES),
    )
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    for (const [label, value] of form.others) {
      expect(screen.getByLabelText(label)).toHaveValue(value)
    }

    answer = () => jsonResponse(form.success.status, form.success.body)
    for (const label of [form.field, form.confirmation]) {
      await user.clear(screen.getByLabelText(label))
      await user.type(screen.getByLabelText(label), 'senha-curta-2')
    }
    await user.click(screen.getByRole('button', { name: form.submit }))

    await screen.findByRole('group', { name: 'Seu código' })
    expect(requestsTo(form.endpoint)).toHaveLength(2)
    expect(JSON.parse(String(requestsTo(form.endpoint)[1][1]?.body))).toMatchObject({
      [form.bodyKey]: 'senha-curta-2',
    })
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
