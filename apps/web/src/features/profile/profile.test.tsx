import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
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
    expect(screen.getByText('Membro desde')).toBeInTheDocument()
    expect(screen.getByText(/14\/03\/2026|14 de março de 2026/)).toBeInTheDocument()
    expect(screen.getByText('AE', { selector: '[aria-hidden="true"]' })).toBeInTheDocument()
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

  it('o alerta de falha ao salvar o nome some quando o nome volta a ser editado', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile': () => jsonResponse(500, { title: 'Erro interno', detail: 'Falha no servidor.' }),
    })
    renderProfile()

    await user.click(await screen.findByRole('button', { name: 'Salvar nome' }))
    const stale = await screen.findByRole('alert')

    await user.type(screen.getByLabelText('Nome de exibição'), 'x')

    expect(stale).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('o alerta de falha não fica ao lado do erro de nome vazio', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile': () => jsonResponse(500, { title: 'Erro interno', detail: 'Falha no servidor.' }),
    })
    renderProfile()

    await user.click(await screen.findByRole('button', { name: 'Salvar nome' }))
    const stale = await screen.findByRole('alert')
    await user.clear(screen.getByLabelText('Nome de exibição'))
    await user.click(screen.getByRole('button', { name: 'Salvar nome' }))

    expectErrorUnderField(screen.getByLabelText('Nome de exibição'), 'Informe um nome de exibição.')
    expect(stale).not.toBeInTheDocument()
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('anuncia o erro de validação da senha como alerta, sob a nova senha', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(200, USER) })
    renderProfile()

    await user.type(await screen.findByLabelText('Senha atual'), 'senha-atual-1')
    await user.type(screen.getByLabelText('Nova senha'), 'curta')
    await user.click(screen.getByRole('button', { name: 'Alterar senha' }))

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A nova senha deve ter entre 8 e 72 caracteres.',
    )
    expectErrorUnderField(
      screen.getByLabelText('Nova senha'),
      'A nova senha deve ter entre 8 e 72 caracteres.',
    )
    expect(screen.getByLabelText('Senha atual')).not.toHaveAttribute('aria-invalid')
  })

  it('a confirmação diferente fica sob "Confirmar nova senha"', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(200, USER) })
    renderProfile()

    await user.type(await screen.findByLabelText('Senha atual'), 'senha-atual-1')
    await user.type(screen.getByLabelText('Nova senha'), 'nova-senha-123')
    await user.type(screen.getByLabelText('Confirmar nova senha'), 'nova-senha-999')
    await user.click(screen.getByRole('button', { name: 'Alterar senha' }))

    expectErrorUnderField(
      screen.getByLabelText('Confirmar nova senha'),
      'A confirmação não coincide com a nova senha.',
    )
    expect(screen.getByLabelText('Nova senha')).not.toHaveAttribute('aria-invalid')
  })

  it('CURRENT_PASSWORD_INVALID do servidor fica sob "Senha atual"', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile/password': () =>
        jsonResponse(400, { code: 'CURRENT_PASSWORD_INVALID', detail: 'Senha atual inválida.' }),
    })
    renderProfile()

    await user.type(await screen.findByLabelText('Senha atual'), 'senha-errada-1')
    await user.type(screen.getByLabelText('Nova senha'), 'nova-senha-123')
    await user.type(screen.getByLabelText('Confirmar nova senha'), 'nova-senha-123')
    await user.click(screen.getByRole('button', { name: 'Alterar senha' }))

    await waitFor(() =>
      expectErrorUnderField(screen.getByLabelText('Senha atual'), 'Senha atual incorreta.'),
    )
    expect(screen.getByLabelText('Nova senha')).not.toHaveAttribute('aria-invalid')
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it('pede a senha atual quando ela está vazia', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(200, USER) })
    renderProfile()

    await user.type(await screen.findByLabelText('Nova senha'), 'nova-senha-123')
    await user.type(screen.getByLabelText('Confirmar nova senha'), 'nova-senha-123')
    await user.click(screen.getByRole('button', { name: 'Alterar senha' }))

    expectErrorUnderField(screen.getByLabelText('Senha atual'), 'Informe a senha atual.')
  })

  it('cada campo de senha tem o seu botão de mostrar/ocultar', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(200, USER) })
    renderProfile()

    const campos = [
      await screen.findByLabelText('Senha atual'),
      screen.getByLabelText('Nova senha'),
      screen.getByLabelText('Confirmar nova senha'),
    ]
    const nomes = ['senha atual', 'nova senha', 'confirmação da nova senha']
    const botoes = nomes.map((nome) => screen.getByRole('button', { name: `Mostrar ${nome}` }))

    for (const [i, botao] of botoes.entries()) {
      expect(botao).toHaveAttribute('aria-pressed', 'false')
      await user.click(botao)
      expect(campos[i]).toHaveAttribute('type', 'text')
      expect(botao).toHaveAttribute('aria-pressed', 'true')
      expect(botao).toHaveAccessibleName(`Ocultar ${nomes[i]}`)
    }
    await user.click(screen.getByRole('button', { name: 'Ocultar senha atual' }))
    expect(campos[0]).toHaveAttribute('type', 'password')
    expect(campos[1]).toHaveAttribute('type', 'text')
  })
})
