import 'fake-indexeddb/auto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { Link, MemoryRouter, Outlet, Route, Routes } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ProfilePage from './ProfilePage'
import { initialsOf } from './initials'
import RequireAuth from '../auth/RequireAuth'
import { VaultProvider } from '../../offline/VaultProvider'
import { deleteVault, saveVault } from '../../offline/vaultStorage'
import { createVault, emptyPayload } from '../../offline/vaultCrypto'

/** A migrated account: its username still looks like an e-mail and is shown as stored. */
const USER = {
  id: 1,
  displayName: 'ana exemplo',
  username: 'ana@example.com',
  hasRecoveryCode: false,
  createdAt: '2026-03-14T10:00:00Z',
}

const CODE = '7K3QM-9TZ4A-BC2DE-F8GHJ'
const WITH_CODE = 'Você tem um código de recuperação ativo.'
const WITHOUT_CODE =
  'Você não tem um código de recuperação. Se esquecer a senha, perderá o acesso a esta conta.'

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

function mockApi(routes: Record<string, () => Response | Promise<Response>>) {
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

function renderProfileView() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ProfilePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { client, ...view }
}

function renderProfile() {
  return renderProfileView().client
}

/** The recovery-code leaf of the record. */
async function recoverySection(): Promise<HTMLElement> {
  return screen.findByRole('region', { name: 'Código de recuperação' })
}

function requestsTo(path: string) {
  return vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith(path))
}

beforeEach(() => {
  document.cookie = 'XSRF-TOKEN=token-de-teste'
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('ProfilePage', () => {
  it('mostra a identidade da conta no topo, com o título Minha conta como h1', async () => {
    mockApi({ '/auth/me': () => jsonResponse(200, USER) })
    renderProfile()

    expect(await screen.findByRole('heading', { level: 1, name: 'Minha conta' })).toBeInTheDocument()
    expect(screen.getByText('ana exemplo', { selector: 'p' })).toBeInTheDocument()
    expect(screen.getByText('ana@example.com')).toBeInTheDocument()
    expect(screen.getByText('Membro desde')).toBeInTheDocument()
    expect(screen.getByText(/14\/03\/2026|14 de março de 2026/)).toBeInTheDocument()
    // The initials are decorative: they sit inside the hidden seal.
    expect(screen.getByText('AE').closest('[aria-hidden="true"]')).not.toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: 'Como chamamos você' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 2, name: 'Alterar senha' })).toBeInTheDocument()
  })

  it('usa as iniciais da primeira e da última palavra do nome', () => {
    expect(initialsOf('Helena Moreira Duarte')).toBe('HD')
    expect(initialsOf('  élida  ')).toBe('É')
    expect(initialsOf('   ')).toBe('?')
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
      // A toggle button keeps its name; only aria-pressed carries the state.
      expect(botao).toHaveAccessibleName(`Mostrar ${nomes[i]}`)
    }
    await user.click(botoes[0])
    expect(campos[0]).toHaveAttribute('type', 'password')
    expect(botoes[0]).toHaveAccessibleName('Mostrar senha atual')
    expect(botoes[0]).toHaveAttribute('aria-pressed', 'false')
    expect(campos[1]).toHaveAttribute('type', 'text')
  })

  async function failPasswordChange(
    user: ReturnType<typeof userEvent.setup>,
    body: { code?: string; detail: string },
  ) {
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile/password': () => jsonResponse(body.code ? 400 : 500, body),
    })
    renderProfile()
    await user.type(await screen.findByLabelText('Senha atual'), 'senha-atual-1')
    await user.type(screen.getByLabelText('Nova senha'), 'nova-senha-123')
    await user.type(screen.getByLabelText('Confirmar nova senha'), 'nova-senha-123')
    await user.click(screen.getByRole('button', { name: 'Alterar senha' }))
    return screen.findByRole('alert')
  }

  it.each(['Senha atual', 'Nova senha', 'Confirmar nova senha'])(
    'o alerta de falha ao alterar a senha some quando "%s" é editada',
    async (label) => {
      const user = userEvent.setup()
      const stale = await failPasswordChange(user, { detail: 'Falha no servidor.' })

      await user.type(screen.getByLabelText(label), 'x')

      expect(stale).not.toBeInTheDocument()
      expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    },
  )

  it('o erro de senha atual incorreta some quando qualquer campo de senha é editado', async () => {
    const user = userEvent.setup()
    await failPasswordChange(user, { code: 'CURRENT_PASSWORD_INVALID', detail: 'Senha atual inválida.' })

    await user.type(screen.getByLabelText('Nova senha'), 'x')

    expect(screen.queryByText('Senha atual incorreta.')).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('"Nome atualizado." some na próxima edição do nome', async () => {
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

    await user.type(field, 'x')

    expect(screen.queryByText('Nome atualizado.')).not.toBeInTheDocument()
  })

  it.each(['Senha atual', 'Nova senha', 'Confirmar nova senha'])(
    '"Senha alterada com sucesso." some na próxima edição de "%s"',
    async (label) => {
      const user = userEvent.setup()
      mockApi({
        '/auth/me': () => jsonResponse(200, USER),
        '/profile/password': () => new Response(null, { status: 204 }),
      })
      renderProfile()

      await user.type(await screen.findByLabelText('Senha atual'), 'senha-atual-1')
      await user.type(screen.getByLabelText('Nova senha'), 'nova-senha-123')
      await user.type(screen.getByLabelText('Confirmar nova senha'), 'nova-senha-123')
      await user.click(screen.getByRole('button', { name: 'Alterar senha' }))
      expect(await screen.findByText('Senha alterada com sucesso.')).toBeInTheDocument()

      await user.type(screen.getByLabelText(label), 'x')

      expect(screen.queryByText('Senha alterada com sucesso.')).not.toBeInTheDocument()
    },
  )

  it('mostra o usuário no lugar do e-mail, mesmo com 255 caracteres', async () => {
    const longName = `${'u'.repeat(242)}@example.test`
    mockApi({ '/auth/me': () => jsonResponse(200, { ...USER, username: longName }) })
    renderProfile()

    const identity = await screen.findByRole('region', { name: 'Identidade' })
    expect(identity).toHaveTextContent(`Usuário: ${longName}`)
    // The page cuts it at two lines, so the whole value is also in the tooltip.
    expect(within(identity).getByTitle(longName)).toHaveTextContent(longName)
    expect(document.body).not.toHaveTextContent(/e-mail/i)
  })

  it('409 CREDENTIALS_CHANGED aparece como alerta no formulário de senha', async () => {
    const user = userEvent.setup()
    const detail = 'Seus dados de acesso mudaram em outra sessão. Tente de novo.'
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile/password': () => jsonResponse(409, { code: 'CREDENTIALS_CHANGED', detail }),
    })
    renderProfile()

    await user.type(await screen.findByLabelText('Senha atual'), 'senha-atual-1')
    await user.type(screen.getByLabelText('Nova senha'), 'nova-senha-123')
    await user.type(screen.getByLabelText('Confirmar nova senha'), 'nova-senha-123')
    await user.click(screen.getByRole('button', { name: 'Alterar senha' }))

    const form = screen.getByRole('region', { name: 'Alterar senha' })
    expect(await within(form).findByRole('alert')).toHaveTextContent(detail)
    expect(screen.getByLabelText('Senha atual')).not.toHaveAttribute('aria-invalid')
  })
})

describe('ProfilePage: limite de bytes da nova senha', () => {
  const TOO_MANY_BYTES =
    'A senha é longa demais: letras com acento, emojis e alguns símbolos ocupam mais espaço. Use uma senha mais curta.'

  async function send(
    user: ReturnType<typeof userEvent.setup>,
    newPassword: string,
    currentPassword = 'senha-atual-1',
  ) {
    for (const [label, value] of [
      ['Senha atual', currentPassword],
      ['Nova senha', newPassword],
      ['Confirmar nova senha', newPassword],
    ]) {
      const field = await screen.findByLabelText(label)
      await user.clear(field)
      await user.click(field)
      await user.paste(value)
    }
    await user.click(screen.getByRole('button', { name: 'Alterar senha' }))
  }

  it.each(['é'.repeat(37), '€'.repeat(25), '😀'.repeat(19), `${'é'.repeat(36)}a`])(
    'a nova senha "%s" passa de 72 bytes: erro no campo e nada é enviado',
    async (password) => {
      const user = userEvent.setup()
      mockApi({ '/auth/me': () => jsonResponse(200, USER) })
      renderProfile()

      await send(user, password)

      const field = screen.getByLabelText('Nova senha')
      expectErrorUnderField(field, TOO_MANY_BYTES)
      expect(field).not.toHaveAttribute('maxlength')
      expect(requestsTo('/profile/password')).toHaveLength(0)
    },
  )

  it('72 bytes passam, e a senha atual não tem limite de bytes', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile/password': () => jsonResponse(200, USER),
    })
    renderProfile()

    await send(user, 'é'.repeat(36), 'é'.repeat(40))

    expect(await screen.findByText('Senha alterada com sucesso.')).toBeInTheDocument()
    expect(JSON.parse(String(requestsTo('/profile/password')[0][1]?.body))).toEqual({
      currentPassword: 'é'.repeat(40),
      newPassword: 'é'.repeat(36),
    })
  })

  it('a recusa da API vai para "Nova senha", o digitado fica e a senha corrigida é aceita', async () => {
    const user = userEvent.setup()
    let answer = () =>
      jsonResponse(400, {
        title: 'Dados inválidos',
        detail: 'Um ou mais campos estão inválidos.',
        errors: [{ field: 'newPassword', message: TOO_MANY_BYTES }],
      })
    mockApi({ '/auth/me': () => jsonResponse(200, USER), '/profile/password': () => answer() })
    renderProfile()

    await send(user, 'nova-senha-123')

    await waitFor(() =>
      expectErrorUnderField(screen.getByLabelText('Nova senha'), TOO_MANY_BYTES),
    )
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByLabelText('Senha atual')).toHaveValue('senha-atual-1')

    answer = () => jsonResponse(200, USER)
    for (const label of ['Nova senha', 'Confirmar nova senha']) {
      await user.clear(screen.getByLabelText(label))
      await user.type(screen.getByLabelText(label), 'senha-curta-2')
    }
    await user.click(screen.getByRole('button', { name: 'Alterar senha' }))

    expect(await screen.findByText('Senha alterada com sucesso.')).toBeInTheDocument()
    expect(JSON.parse(String(requestsTo('/profile/password')[1][1]?.body))).toEqual({
      currentPassword: 'senha-atual-1',
      newPassword: 'senha-curta-2',
    })
  })
})

describe('ProfilePage: Código de recuperação', () => {
  const FIELD = 'Senha atual para gerar o código'

  it.each([
    [true, WITH_CODE, 'Gerar novo código'],
    [false, WITHOUT_CODE, 'Gerar código'],
  ])('com hasRecoveryCode %s diz a situação e oferece o botão certo', async (has, status, action) => {
    mockApi({ '/auth/me': () => jsonResponse(200, { ...USER, hasRecoveryCode: has }) })
    renderProfile()

    const section = await recoverySection()
    expect(within(section).getByText(status)).toBeInTheDocument()
    expect(within(section).getByRole('button', { name: action })).toBeInTheDocument()
  })

  it('o campo de senha só aparece depois do clique, e Cancelar fecha e limpa', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(200, USER) })
    renderProfile()
    await recoverySection()
    expect(screen.queryByLabelText(FIELD)).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Gerar código' }))
    const field = screen.getByLabelText(FIELD)
    expect(field).toHaveFocus()
    expect(field).toHaveAttribute('autocomplete', 'current-password')
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))
    expectErrorUnderField(field, 'Informe a senha atual.')
    await user.type(field, 'senha-atual-1')

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))

    expect(screen.queryByLabelText(FIELD)).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    const trigger = screen.getByRole('button', { name: 'Gerar código' })
    expect(trigger).toHaveFocus()
    await user.click(trigger)
    expect(screen.getByLabelText(FIELD)).toHaveValue('')
    expect(screen.getByLabelText(FIELD)).not.toHaveAttribute('aria-invalid')
  })

  it('sem a senha, pede a senha atual e não envia nada', async () => {
    const user = userEvent.setup()
    mockApi({ '/auth/me': () => jsonResponse(200, USER) })
    renderProfile()

    await user.click(await screen.findByRole('button', { name: 'Gerar código' }))
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))

    expectErrorUnderField(screen.getByLabelText(FIELD), 'Informe a senha atual.')
    expect(requestsTo('/profile/recovery-code')).toHaveLength(0)
  })

  async function generate(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: /^Gerar/ }))
    await user.type(screen.getByLabelText(FIELD), 'senha-atual-1')
    await user.click(screen.getByRole('button', { name: 'Confirmar' }))
  }

  it('enquanto gera, mostra "Gerando…" e desativa os dois botões', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile/recovery-code': () => new Promise<Response>(() => {}),
    })
    renderProfile()

    await generate(user)

    expect(await screen.findByRole('button', { name: 'Gerando…' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
  })

  it('mostra o código novo para guardar e volta como ativo, sem deixá-lo em cache', async () => {
    const user = userEvent.setup()
    // The session answer stays stale on purpose: the status must not wait for it.
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile/recovery-code': () => jsonResponse(200, { recoveryCode: CODE }),
    })
    const client = renderProfile()

    await generate(user)

    const section = await recoverySection()
    expect(
      await within(section).findByRole('heading', { name: 'Guarde seu código de recuperação' }),
    ).toBeInTheDocument()
    expect(within(section).getByRole('group', { name: 'Seu código' }).textContent).toBe(CODE)
    expect(client.getQueryData(['auth', 'me'])).toMatchObject({ hasRecoveryCode: true })
    expect(requestsTo('/auth/me')).toHaveLength(1)
    expect(JSON.parse(String(requestsTo('/profile/recovery-code')[0][1]?.body))).toEqual({
      currentPassword: 'senha-atual-1',
    })

    const done = within(section).getByRole('button', { name: 'Concluir' })
    expect(done).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: 'Guardei meu código em um lugar seguro' }))
    await user.click(done)

    expect(screen.getByText(WITH_CODE)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Gerar novo código' })).toHaveFocus()
    expect(document.body).not.toHaveTextContent(CODE)
    expect(
      JSON.stringify([
        client.getQueryCache().getAll().map((query) => query.state),
        client.getMutationCache().getAll().map((mutation) => mutation.state),
      ]),
    ).not.toContain(CODE)
  })

  it('422 CURRENT_PASSWORD_INVALID fica sob o campo', async () => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile/recovery-code': () =>
        jsonResponse(422, { code: 'CURRENT_PASSWORD_INVALID', detail: 'Senha atual incorreta.' }),
    })
    renderProfile()

    await generate(user)

    await waitFor(() =>
      expectErrorUnderField(screen.getByLabelText(FIELD), 'Senha atual incorreta.'),
    )
    expect(screen.getAllByRole('alert')).toHaveLength(1)
  })

  it.each([
    [
      422,
      'RECOVERY_CODE_CHANGED',
      'O código de recuperação mudou. Atualize a página e tente de novo.',
    ],
    [500, undefined, 'Algo deu errado ao falar com o servidor.'],
  ])('%s aparece como alerta da seção e o formulário continua aberto', async (status, code, detail) => {
    const user = userEvent.setup()
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile/recovery-code': () => jsonResponse(status, code ? { code, detail } : {}),
    })
    renderProfile()

    await generate(user)

    const section = await recoverySection()
    expect(await within(section).findByRole('alert')).toHaveTextContent(detail)
    expect(screen.getByLabelText(FIELD)).toHaveValue('senha-atual-1')
    expect(screen.getByLabelText(FIELD)).not.toHaveAttribute('aria-invalid')
    expect(screen.getByRole('button', { name: 'Confirmar' })).toBeEnabled()

    await user.click(screen.getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})

const OTHER = {
  id: 2,
  displayName: 'Bia Outra',
  username: 'bia.outra',
  hasRecoveryCode: false,
  createdAt: '2026-05-02T10:00:00Z',
}

/** An answer that stays on the way until the test releases it. */
function held() {
  let release: (response: Response) => void = () => {}
  const answer = () => new Promise<Response>((resolve) => (release = resolve))
  return { answer, release: (status: number, body: unknown) => release(jsonResponse(status, body)) }
}

/** Lets the released answer travel all the way to the screen. */
async function arrive(client: QueryClient) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20))
  })
  await waitFor(() => expect(client.isMutating()).toBe(0))
}

/** Everything the query and mutation caches hold, as text. */
function cachedState(client: QueryClient): string {
  return JSON.stringify([
    client.getQueryCache().getAll().map((query) => query.state),
    client.getMutationCache().getAll().map((mutation) => mutation.state),
  ])
}

const CODE_FIELD = 'Senha atual para gerar o código'

async function askForCode(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: /^Gerar/ }))
  await user.type(screen.getByLabelText(CODE_FIELD), 'senha-atual-1')
  await user.click(screen.getByRole('button', { name: 'Confirmar' }))
}

async function fillPasswords(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText('Senha atual'), 'senha-atual-1')
  await user.type(screen.getByLabelText('Nova senha'), 'nova-senha-123')
  await user.type(screen.getByLabelText('Confirmar nova senha'), 'nova-senha-123')
}

async function saveName(user: ReturnType<typeof userEvent.setup>, name: string) {
  const field = await screen.findByLabelText('Nome de exibição')
  await user.clear(field)
  await user.type(field, name)
  await user.click(screen.getByRole('button', { name: 'Salvar nome' }))
}

describe('ProfilePage: outra conta assume a tela', () => {
  let session: unknown

  function serve(routes: Parameters<typeof mockApi>[0] = {}) {
    session = USER
    mockApi({ '/auth/me': () => jsonResponse(200, session), ...routes })
  }

  /** What another tab signing in as someone else looks like: the next read differs. */
  async function becomes(client: QueryClient, user: typeof OTHER) {
    session = user
    await act(() => client.refetchQueries({ queryKey: ['auth', 'me'] }))
    await screen.findByText(user.displayName, { selector: 'p' })
  }

  function expectNothingOfTheFirst(client: QueryClient) {
    expect(screen.queryByRole('group', { name: 'Seu código' })).not.toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(CODE)
    expect(screen.queryByLabelText(CODE_FIELD)).not.toBeInTheDocument()
    expect(screen.getByText(WITHOUT_CODE)).toBeInTheDocument()
    expect(client.getQueryData(['auth', 'me'])).toEqual(OTHER)
    expect(cachedState(client)).not.toContain(CODE)
  }

  it('o código pedido pela primeira não chega à segunda', async () => {
    const user = userEvent.setup()
    const generation = held()
    serve({ '/profile/recovery-code': generation.answer })
    const client = renderProfile()
    await askForCode(user)
    await screen.findByRole('button', { name: 'Gerando…' })

    await becomes(client, OTHER)
    generation.release(200, { recoveryCode: CODE })
    await arrive(client)

    expectNothingOfTheFirst(client)
  })

  it('o código já na tela some quando a conta muda', async () => {
    const user = userEvent.setup()
    serve({ '/profile/recovery-code': () => jsonResponse(200, { recoveryCode: CODE }) })
    const client = renderProfile()
    await askForCode(user)
    await screen.findByRole('group', { name: 'Seu código' })

    await becomes(client, OTHER)

    expectNothingOfTheFirst(client)
  })

  it('a recusa do pedido da primeira não aparece para a segunda', async () => {
    const user = userEvent.setup()
    const generation = held()
    serve({ '/profile/recovery-code': generation.answer })
    const client = renderProfile()
    await askForCode(user)
    await screen.findByRole('button', { name: 'Gerando…' })

    await becomes(client, OTHER)
    generation.release(422, { code: 'CURRENT_PASSWORD_INVALID' })
    await arrive(client)

    expectNothingOfTheFirst(client)
  })

  it('nada do que foi digitado passa para a segunda', async () => {
    const user = userEvent.setup()
    serve()
    const client = renderProfile()
    await fillPasswords(user)
    await user.type(screen.getByLabelText('Nome de exibição'), ' rascunho')
    await user.click(screen.getByRole('button', { name: 'Gerar código' }))
    await user.type(screen.getByLabelText(CODE_FIELD), 'senha-atual-1')

    await becomes(client, OTHER)

    expect(screen.getByLabelText('Nome de exibição')).toHaveValue(OTHER.displayName)
    expect(screen.getByLabelText('Senha atual')).toHaveValue('')
    expect(screen.getByLabelText('Nova senha')).toHaveValue('')
    expect(screen.getByLabelText('Confirmar nova senha')).toHaveValue('')
    expect(screen.queryByLabelText(CODE_FIELD)).not.toBeInTheDocument()
  })

  it('o nome salvo pela primeira, respondido depois, não devolve a conta antiga', async () => {
    const user = userEvent.setup()
    const save = held()
    serve({ '/profile': save.answer })
    const client = renderProfile()
    await saveName(user, 'Ana Nova')

    await becomes(client, OTHER)
    save.release(200, { ...USER, displayName: 'Ana Nova' })
    await arrive(client)

    expect(client.getQueryData(['auth', 'me'])).toEqual(OTHER)
    expect(screen.getByText(OTHER.displayName, { selector: 'p' })).toBeInTheDocument()
    expect(screen.queryByText('Nome atualizado.')).not.toBeInTheDocument()
  })

  it.each([
    ['o nome salvo', '/profile', (user: ReturnType<typeof userEvent.setup>) => saveName(user, 'Ana Nova')],
    [
      'a senha alterada',
      '/profile/password',
      async (user: ReturnType<typeof userEvent.setup>) => {
        await fillPasswords(user)
        await user.click(screen.getByRole('button', { name: 'Alterar senha' }))
      },
    ],
  ])('%s cuja resposta nomeia outra conta leva a tela para essa conta', async (_case, path, start) => {
    const user = userEvent.setup()
    // Another tab signed in as the other account: the cookie is theirs, this tab has not read it.
    serve({ [path]: () => jsonResponse(200, OTHER) })
    const client = renderProfile()

    await start(user)

    expect(await screen.findByText(OTHER.displayName, { selector: 'p' })).toBeInTheDocument()
    expect(client.getQueryData(['auth', 'me'])).toEqual(OTHER)
  })

  it.each([
    ['o nome salvo', '/profile', (user: ReturnType<typeof userEvent.setup>) => saveName(user, 'Ana Nova')],
    ['o código gerado', '/profile/recovery-code', askForCode],
  ])('%s respondido depois que a sessão acabou não a traz de volta', async (_case, path, start) => {
    const user = userEvent.setup()
    const pending = held()
    serve({ [path]: pending.answer })
    const client = renderProfile()
    await start(user)

    act(() => void client.setQueryData(['auth', 'me'], null))
    pending.release(200, { ...USER, recoveryCode: CODE })
    await arrive(client)

    expect(client.getQueryData(['auth', 'me'])).toBeNull()
  })

  it('a resposta do código da primeira não descarta a leitura da segunda que está a caminho', async () => {
    const user = userEvent.setup()
    const generation = held()
    const read = held()
    let reading = () => Promise.resolve(jsonResponse(200, USER))
    mockApi({ '/auth/me': () => reading(), '/profile/recovery-code': generation.answer })
    const client = renderProfile()
    await askForCode(user)
    await screen.findByRole('button', { name: 'Gerando…' })

    reading = read.answer
    act(() => void client.refetchQueries({ queryKey: ['auth', 'me'] }))
    generation.release(200, { recoveryCode: CODE })
    await arrive(client)
    read.release(200, OTHER)

    await screen.findByText(OTHER.displayName, { selector: 'p' })
    expectNothingOfTheFirst(client)
  })

  it('o código gerado por uma conta não marca a outra como tendo código', async () => {
    const user = userEvent.setup()
    serve({ '/profile/recovery-code': () => jsonResponse(200, { recoveryCode: CODE }) })
    const client = renderProfile()
    await askForCode(user)
    await screen.findByRole('group', { name: 'Seu código' })

    await becomes(client, OTHER)

    expect(client.getQueryData(['auth', 'me'])).toEqual(OTHER)
  })
})

describe('ProfilePage: uma resposta mais antiga não apaga o código que existe', () => {
  async function finishCodeStep(user: ReturnType<typeof userEvent.setup>) {
    await screen.findByRole('group', { name: 'Seu código' })
    await user.click(screen.getByRole('checkbox', { name: 'Guardei meu código em um lugar seguro' }))
    await user.click(screen.getByRole('button', { name: 'Concluir' }))
  }

  it('nome salvo antes e respondido depois da primeira geração', async () => {
    const user = userEvent.setup()
    const save = held()
    mockApi({
      '/auth/me': () => jsonResponse(200, USER),
      '/profile/recovery-code': () => jsonResponse(200, { recoveryCode: CODE }),
      '/profile': save.answer,
    })
    const client = renderProfile()
    await saveName(user, 'Ana Nova')
    await askForCode(user)
    await finishCodeStep(user)

    save.release(200, { ...USER, displayName: 'Ana Nova', hasRecoveryCode: false })
    await arrive(client)

    expect(client.getQueryData(['auth', 'me'])).toMatchObject({
      displayName: 'Ana Nova',
      hasRecoveryCode: true,
    })
    expect(screen.getByText(WITH_CODE)).toBeInTheDocument()
  })

  it.each([
    ['que responde depois', false],
    ['que só começa a responder com o valor antigo depois', true],
  ])('leitura da sessão %s da geração', async (_case, startsAfter) => {
    const user = userEvent.setup()
    const read = held()
    let reading = () => Promise.resolve(jsonResponse(200, USER))
    mockApi({
      '/auth/me': () => reading(),
      '/profile/recovery-code': () => jsonResponse(200, { recoveryCode: CODE }),
    })
    const client = renderProfile()
    await screen.findByRole('button', { name: 'Gerar código' })
    reading = read.answer
    const refetch = () => act(() => void client.refetchQueries({ queryKey: ['auth', 'me'] }))

    if (!startsAfter) refetch()
    await askForCode(user)
    await finishCodeStep(user)
    if (startsAfter) refetch()
    read.release(200, { ...USER, displayName: 'Ana Relida' })

    await screen.findByText('Ana Relida', { selector: 'p' })
    expect(client.getQueryData(['auth', 'me'])).toMatchObject({ hasRecoveryCode: true })
    expect(screen.getByText(WITH_CODE)).toBeInTheDocument()
  })
})

const ME = ['auth', 'me']
const ERROR_SCREEN = 'Tentar novamente'
const UNLOCK_SCREEN = 'Desbloquear dados offline'

/** The ways a session read fails without saying anything about the session. */
const FAILED_READS: [string, () => Response][] = [
  ['500', () => jsonResponse(500, {})],
  [
    'falha de rede',
    () => {
      throw new TypeError('fetch failed')
    },
  ],
]

/** A session read that stays on the way until the test settles it. */
function heldRead() {
  let settle: (outcome: () => Response) => void = () => {}
  const answer = () =>
    new Promise<Response>((resolve, reject) => {
      settle = (outcome) => {
        try {
          resolve(outcome())
        } catch (error) {
          reject(error)
        }
      }
    })
  return { answer, settle: (outcome: () => Response) => settle(outcome) }
}

/** The profile behind the session gate, as the app mounts it, next to another page. */
describe('ProfilePage atrás da porta da sessão', () => {
  let reading: () => Response | Promise<Response>

  function serve(routes: Parameters<typeof mockApi>[0] = {}) {
    reading = () => jsonResponse(200, USER)
    mockApi({
      '/auth/me': () => reading(),
      '/profile/recovery-code': () => jsonResponse(200, { recoveryCode: CODE }),
      ...routes,
    })
  }

  function renderGated({ withVault = false } = {}) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const app = (
      <MemoryRouter initialEntries={['/profile']}>
        <Routes>
          <Route path="/login" element={<p>Página de login</p>} />
          <Route
            element={
              <RequireAuth>
                <Link to="/outra">Outra tela</Link>
                <Outlet />
              </RequireAuth>
            }
          >
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/outra" element={<p>Outra área</p>} />
          </Route>
        </Routes>
      </MemoryRouter>
    )
    render(
      <QueryClientProvider client={client}>
        {withVault ? <VaultProvider>{app}</VaultProvider> : app}
      </QueryClientProvider>,
    )
    return client
  }

  /**
   * A new session read gets this answer and travels all the way to the screen,
   * whatever else is still on the way.
   */
  async function readSession(client: QueryClient, answer: () => Response) {
    reading = answer
    await act(async () => {
      await client.refetchQueries({ queryKey: ME })
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
  }

  const codeOnScreen = () => screen.queryByRole('group', { name: 'Seu código' })
  const errorScreen = () => screen.queryByRole('button', { name: ERROR_SCREEN })
  const status = (client: QueryClient) => client.getQueryState(ME)?.status

  async function openCodeStep(user: ReturnType<typeof userEvent.setup>) {
    await askForCode(user)
    await screen.findByRole('group', { name: 'Seu código' })
  }

  async function leaveCodeStep(user: ReturnType<typeof userEvent.setup>) {
    await user.click(screen.getByRole('checkbox', { name: 'Guardei meu código em um lugar seguro' }))
    await user.click(screen.getByRole('button', { name: 'Concluir' }))
  }

  it.each(FAILED_READS)(
    'a leitura que estava a caminho e termina em %s não tira o código da tela',
    async (_case, failure) => {
      const user = userEvent.setup()
      serve()
      const client = renderGated()
      await screen.findByRole('button', { name: 'Gerar código' })
      const read = heldRead()
      reading = read.answer
      act(() => void client.refetchQueries({ queryKey: ME }))
      await openCodeStep(user)

      read.settle(failure)
      await arrive(client)

      expect(status(client)).toBe('error')
      expect(codeOnScreen()?.textContent).toBe(CODE)
      expect(errorScreen()).not.toBeInTheDocument()
      expect(cachedState(client)).not.toContain(CODE)

      // Once the person leaves the step, the gate says what it always said.
      await leaveCodeStep(user)

      expect(await screen.findByRole('button', { name: ERROR_SCREEN })).toBeInTheDocument()
      expect(document.body).not.toHaveTextContent(CODE)
    },
  )

  it.each(FAILED_READS)(
    'a leitura em %s com a geração ainda a caminho não perde o código que chega depois',
    async (_case, failure) => {
      const user = userEvent.setup()
      const generation = held()
      serve({ '/profile/recovery-code': generation.answer })
      const client = renderGated()
      await askForCode(user)
      await screen.findByRole('button', { name: 'Gerando…' })

      await readSession(client, failure)
      expect(status(client)).toBe('error')
      generation.release(200, { recoveryCode: CODE })

      expect(await screen.findByRole('group', { name: 'Seu código' })).toHaveTextContent(CODE)
      expect(errorScreen()).not.toBeInTheDocument()
      expect(cachedState(client)).not.toContain(CODE)
    },
  )

  it('se a geração é recusada depois de a leitura falhar, a porta volta ao normal', async () => {
    const user = userEvent.setup()
    const generation = held()
    serve({ '/profile/recovery-code': generation.answer })
    const client = renderGated()
    await askForCode(user)
    await screen.findByRole('button', { name: 'Gerando…' })

    await readSession(client, FAILED_READS[0][1])
    generation.release(422, { code: 'CURRENT_PASSWORD_INVALID' })

    expect(await screen.findByRole('button', { name: ERROR_SCREEN })).toBeInTheDocument()
  })

  it('a leitura que volta a funcionar deixa o passo aberto como estava', async () => {
    const user = userEvent.setup()
    serve()
    const client = renderGated()
    await openCodeStep(user)
    const kept = screen.getByRole('checkbox', { name: 'Guardei meu código em um lugar seguro' })
    await user.click(kept)

    await readSession(client, FAILED_READS[0][1])
    await readSession(client, () => jsonResponse(200, USER))

    expect(status(client)).toBe('success')
    expect(codeOnScreen()?.textContent).toBe(CODE)
    expect(kept).toBeChecked()
  })

  it.each([
    ['direto', false],
    ['depois de uma falha', true],
  ])('o 401 %s encerra o passo do código', async (_case, failsFirst) => {
    const user = userEvent.setup()
    serve()
    const client = renderGated()
    await openCodeStep(user)
    if (failsFirst) await readSession(client, FAILED_READS[0][1])

    await readSession(client, () => jsonResponse(401, {}))

    expect(await screen.findByText('Página de login')).toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(CODE)
    expect(cachedState(client)).not.toContain(CODE)
  })

  it.each([
    ['direto', false],
    ['depois de uma falha', true],
  ])('outra conta %s não vê o código da primeira', async (_case, failsFirst) => {
    const user = userEvent.setup()
    serve()
    const client = renderGated()
    await openCodeStep(user)
    if (failsFirst) await readSession(client, FAILED_READS[0][1])

    await readSession(client, () => jsonResponse(200, OTHER))

    expect(await screen.findByText(OTHER.displayName, { selector: 'p' })).toBeInTheDocument()
    expect(codeOnScreen()).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent(CODE)
    expect(cachedState(client)).not.toContain(CODE)

    // Nothing stayed held on the first account's behalf.
    await readSession(client, FAILED_READS[0][1])
    expect(await screen.findByRole('button', { name: ERROR_SCREEN })).toBeInTheDocument()
  })

  it('sair da tela com o passo aberto devolve a porta ao normal', async () => {
    const user = userEvent.setup()
    serve()
    const client = renderGated()
    await openCodeStep(user)
    await readSession(client, FAILED_READS[0][1])

    await user.click(screen.getByRole('link', { name: 'Outra tela' }))

    expect(await screen.findByRole('button', { name: ERROR_SCREEN })).toBeInTheDocument()
    expect(screen.queryByText('Outra área')).not.toBeInTheDocument()
  })

  it.each(FAILED_READS)(
    'sem passo aberto, a leitura em %s mostra a tela de erro, mesmo com o formulário aberto',
    async (_case, failure) => {
      const user = userEvent.setup()
      serve()
      const client = renderGated()
      await user.click(await screen.findByRole('button', { name: 'Gerar código' }))
      await user.type(screen.getByLabelText(CODE_FIELD), 'senha-atual-1')

      await readSession(client, failure)

      expect(await screen.findByRole('button', { name: ERROR_SCREEN })).toBeInTheDocument()
      expect(screen.queryByLabelText(CODE_FIELD)).not.toBeInTheDocument()
    },
  )

  describe('com uma cópia offline bloqueada', () => {
    beforeEach(async () => {
      const { encrypted } = await createVault(
        emptyPayload(
          { id: USER.id, displayName: USER.displayName, username: USER.username },
          '2026-07-01T00:00:00.000Z',
          [],
        ),
        'senha-local-segura',
      )
      await saveVault(encrypted)
    })

    afterEach(async () => {
      await deleteVault()
    })

    it('o código fica na tela; o desbloqueio só aparece depois de concluir', async () => {
      const user = userEvent.setup()
      serve()
      const client = renderGated({ withVault: true })
      await openCodeStep(user)

      await readSession(client, FAILED_READS[1][1])

      expect(codeOnScreen()?.textContent).toBe(CODE)
      expect(screen.queryByRole('heading', { name: UNLOCK_SCREEN })).not.toBeInTheDocument()

      await leaveCodeStep(user)

      expect(await screen.findByRole('heading', { name: UNLOCK_SCREEN })).toBeInTheDocument()
    })

    it('sem passo aberto, a falha leva ao desbloqueio', async () => {
      serve()
      const client = renderGated({ withVault: true })
      await screen.findByRole('button', { name: 'Gerar código' })

      await readSession(client, FAILED_READS[1][1])

      expect(await screen.findByRole('heading', { name: UNLOCK_SCREEN })).toBeInTheDocument()
    })
  })

  it.each([
    ['o código gerado', '/profile/recovery-code', askForCode],
    ['o nome salvo', '/profile', (user: ReturnType<typeof userEvent.setup>) => saveName(user, 'Ana Nova')],
  ])(
    '%s pela primeira conta não apaga a falha de leitura da segunda',
    async (_case, path, start) => {
      const user = userEvent.setup()
      const pending = held()
      serve({ [path]: pending.answer })
      const client = renderGated()
      await start(user)
      await readSession(client, () => jsonResponse(200, OTHER))
      await screen.findByText(OTHER.displayName, { selector: 'p' })
      await readSession(client, FAILED_READS[0][1])
      const before = client.getQueryState(ME)
      expect(before?.status).toBe('error')

      // Past the failure's millisecond, so a rewrite could not look as fresh.
      await new Promise((resolve) => setTimeout(resolve, 5))
      pending.release(200, { ...USER, displayName: 'Ana Nova', recoveryCode: CODE })
      await arrive(client)

      expect(client.getQueryState(ME)).toEqual(before)
      expect(errorScreen()).toBeInTheDocument()
      expect(screen.queryByText(OTHER.displayName, { selector: 'p' })).not.toBeInTheDocument()
    },
  )
})

describe('ProfilePage: senhas com o pedido a caminho', () => {
  const PASSWORD_FIELDS = [
    ['Senha atual', 'senha-atual-1'],
    ['Nova senha', 'nova-senha-123'],
    ['Confirmar nova senha', 'nova-senha-123'],
  ]
  const FORMS = [
    {
      name: 'gerar o código',
      path: '/profile/recovery-code',
      busy: 'Gerando…',
      fields: [[CODE_FIELD, 'senha-atual-1']],
      async send(user: ReturnType<typeof userEvent.setup>) {
        await user.click(await screen.findByRole('button', { name: 'Gerar código' }))
        await user.type(screen.getByLabelText(CODE_FIELD), 'senha-atual-1{Enter}')
      },
      success: { recoveryCode: CODE },
    },
    {
      name: 'alterar a senha',
      path: '/profile/password',
      busy: 'Alterando…',
      fields: PASSWORD_FIELDS,
      async send(user: ReturnType<typeof userEvent.setup>) {
        await fillPasswords(user)
        await user.keyboard('{Enter}')
      },
      success: USER,
    },
  ]

  describe.each(FORMS)('$name', (form) => {
    function start() {
      const pending = held()
      mockApi({ '/auth/me': () => jsonResponse(200, USER), [form.path]: pending.answer })
      return { pending, ...renderProfileView() }
    }

    function expectNoSecretCached(client: QueryClient) {
      for (const secret of ['senha-atual-1', 'nova-senha-123', CODE]) {
        expect(cachedState(client)).not.toContain(secret)
      }
    }

    it('não deixa editar, mantém o foco, e o erro cai no que foi enviado', async () => {
      const user = userEvent.setup()
      const { pending, client } = start()
      await form.send(user)
      await screen.findByRole('button', { name: form.busy })

      const [lastLabel] = form.fields[form.fields.length - 1]
      expect(screen.getByLabelText(lastLabel)).toHaveFocus()
      for (const [label, value] of form.fields) {
        const field = screen.getByLabelText(label)
        expect(field).toHaveAttribute('readonly')
        expect(field).toBeEnabled()
        await user.type(field, 'x')
        expect(field).toHaveValue(value)
      }

      pending.release(422, { code: 'CURRENT_PASSWORD_INVALID' })
      await arrive(client)

      const [firstLabel, firstValue] = form.fields[0]
      expectErrorUnderField(screen.getByLabelText(firstLabel), 'Senha atual incorreta.')
      expect(screen.getByLabelText(firstLabel)).toHaveValue(firstValue)
      for (const [label] of form.fields) {
        expect(screen.getByLabelText(label)).not.toHaveAttribute('readonly')
      }
    })

    it.each([
      ['recusa', 422, { code: 'CURRENT_PASSWORD_INVALID' }],
      ['sucesso', 200, form.success],
    ])('não guarda senha em cache, nem ao sair da tela (%s)', async (_case, status, body) => {
      const user = userEvent.setup()
      const { pending, client, unmount } = start()
      await form.send(user)
      await screen.findByRole('button', { name: form.busy })
      expectNoSecretCached(client)

      unmount()
      expectNoSecretCached(client)
      pending.release(status, body)
      await arrive(client)

      expectNoSecretCached(client)
      const sent = String(requestsTo(form.path)[0][1]?.body)
      expect(sent).toContain('senha-atual-1')
    })
  })
})

describe('ProfilePage: enviado pelo botão com o teclado', () => {
  const FORMS = [
    {
      name: 'salvar o nome',
      path: '/profile',
      submit: 'Salvar nome',
      busy: 'Salvando…',
      firstField: 'Nome de exibição',
      async fill(user: ReturnType<typeof userEvent.setup>) {
        await user.type(await screen.findByLabelText('Nome de exibição'), ' Silva')
      },
      refusal: { status: 500, body: { detail: 'Falha no servidor.' } },
      message: 'Falha no servidor.',
      success: { ...USER, displayName: 'ana exemplo Silva' },
    },
    {
      name: 'alterar a senha',
      path: '/profile/password',
      submit: 'Alterar senha',
      busy: 'Alterando…',
      firstField: 'Senha atual',
      fill: fillPasswords,
      refusal: { status: 400, body: { code: 'CURRENT_PASSWORD_INVALID' } },
      message: 'Senha atual incorreta.',
      success: USER,
    },
    {
      name: 'gerar o código',
      path: '/profile/recovery-code',
      submit: 'Confirmar',
      busy: 'Gerando…',
      firstField: CODE_FIELD,
      async fill(user: ReturnType<typeof userEvent.setup>) {
        await user.click(await screen.findByRole('button', { name: 'Gerar código' }))
        await user.type(screen.getByLabelText(CODE_FIELD), 'senha-atual-1')
      },
      refusal: { status: 422, body: { code: 'CURRENT_PASSWORD_INVALID' } },
      message: 'Senha atual incorreta.',
      success: { recoveryCode: CODE },
    },
  ]

  /** Fills the form, holds the answer and tabs from the last field to the submit button. */
  async function reachSubmit(user: ReturnType<typeof userEvent.setup>, form: (typeof FORMS)[number]) {
    const pending = held()
    mockApi({ '/auth/me': () => jsonResponse(200, USER), [form.path]: pending.answer })
    const client = renderProfile()
    await form.fill(user)
    const submit = screen.getByRole('button', { name: form.submit })
    for (let step = 0; step < 6 && document.activeElement !== submit; step++) await user.tab()
    expect(submit).toHaveFocus()
    return { client, pending, submit, formElement: submit.closest('form')! }
  }

  /** Sends with Enter on the button and checks what it says of itself meanwhile. */
  async function send(
    user: ReturnType<typeof userEvent.setup>,
    form: (typeof FORMS)[number],
    submit: HTMLElement,
  ) {
    await user.keyboard('{Enter}')
    await screen.findByRole('button', { name: form.busy })
    // A disabled button loses the focus in a browser: it only says it is busy.
    expect(submit).not.toHaveAttribute('disabled')
    expect(submit).toHaveAttribute('aria-disabled', 'true')
    expect(submit).toHaveFocus()
  }

  describe.each(FORMS)('$name', (form) => {
    it('depois da recusa o foco fica no botão e o Tab segue dali', async () => {
      const user = userEvent.setup()
      const { client, pending, submit, formElement } = await reachSubmit(user, form)
      await send(user, form, submit)

      pending.release(form.refusal.status, form.refusal.body)
      await arrive(client)

      expect(screen.getByRole('alert')).toHaveTextContent(form.message)
      expect(submit).not.toHaveAttribute('aria-disabled')
      expect(submit).toHaveFocus()
      expect(formElement).toContainElement(submit)
      await user.tab({ shift: true })
      expect(formElement).toContainElement(document.activeElement as HTMLElement)
      await user.tab()
      expect(submit).toHaveFocus()
      await user.tab()
      // "Cancelar" still belongs to the code form; the other two end at their button.
      const next = {
        'salvar o nome': () => screen.getByLabelText('Senha atual'),
        'alterar a senha': () => screen.getByRole('button', { name: 'Gerar código' }),
        'gerar o código': () => screen.getByRole('button', { name: 'Cancelar' }),
      }[form.name]!()
      expect(next).toHaveFocus()
    })

    it('um segundo Enter, no campo ou no botão, não envia de novo', async () => {
      const user = userEvent.setup()
      const { client, pending, submit } = await reachSubmit(user, form)
      await send(user, form, submit)

      await user.keyboard('{Enter}')
      await user.click(screen.getByLabelText(form.firstField))
      await user.keyboard('{Enter}')

      expect(requestsTo(form.path)).toHaveLength(1)
      pending.release(form.refusal.status, form.refusal.body)
      await arrive(client)
      expect(requestsTo(form.path)).toHaveLength(1)

      // Once answered, the form can be sent again.
      await user.click(submit)
      await waitFor(() => expect(requestsTo(form.path)).toHaveLength(2))
    })

    it('dois envios no mesmo instante fazem um pedido só', async () => {
      const user = userEvent.setup()
      const { formElement } = await reachSubmit(user, form)

      // Before React has rendered anything about the first one.
      act(() => {
        fireEvent.submit(formElement)
        fireEvent.submit(formElement)
      })
      await screen.findByRole('button', { name: form.busy })

      expect(requestsTo(form.path)).toHaveLength(1)
    })
  })

  it('o nome salvo mantém o foco no botão, e o Tab segue para a próxima parte', async () => {
    const user = userEvent.setup()
    const { client, pending, submit } = await reachSubmit(user, FORMS[0])
    await send(user, FORMS[0], submit)

    pending.release(200, FORMS[0].success)
    await arrive(client)

    expect(screen.getByText('Nome atualizado.')).toBeInTheDocument()
    expect(submit).toHaveFocus()
    await user.tab()
    expect(screen.getByLabelText('Senha atual')).toHaveFocus()
  })

  it('o código gerado leva o foco ao aviso, e o Tab segue dentro da seção', async () => {
    const user = userEvent.setup()
    const { client, pending, submit } = await reachSubmit(user, FORMS[2])
    await send(user, FORMS[2], submit)

    pending.release(200, FORMS[2].success)
    await arrive(client)

    const section = await recoverySection()
    expect(section).toContainElement(document.activeElement as HTMLElement)
    await user.tab()
    expect(within(section).getByRole('button', { name: 'Copiar código' })).toHaveFocus()
  })

  it('o nome apagado durante o pedido não troca o estado nem envia de novo com Enter', async () => {
    const user = userEvent.setup()
    const { submit } = await reachSubmit(user, FORMS[0])
    await send(user, FORMS[0], submit)

    await user.clear(screen.getByLabelText('Nome de exibição'))
    await user.keyboard('{Enter}')

    expect(screen.getByRole('button', { name: 'Salvando…' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(requestsTo('/profile')).toHaveLength(1)
  })
})
