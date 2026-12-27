/**
 * The screens the capture command shoots: one entry per page and state. Add a
 * state here; its sizes and themes come with it.
 */
import type { Locator, Page } from '@playwright/test'
import { paged, person, PUBLIC, SIGNED_IN, totals, type Replies } from './screens.ts'

export interface ScreenState {
  page: string
  state: string
  path: string
  /** Signed in unless false. */
  signedIn?: boolean
  /** API answers that differ from the made-up data, as in "GET /goals". */
  replies?: Replies
  steps?: (page: Page) => Promise<void>
  /** Text that must be visible after the steps. */
  requires: string | RegExp
}

/** A failure the app does not try again on its own, so the screen shows it at once. */
const failed = { status: 400, body: { status: 400, detail: 'Falha inventada para a captura.' } }

const refused = (detail: string) => ({ status: 409, body: { status: 409, detail } })

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true }).first()

const press = (...names: string[]) => async (page: Page) => {
  for (const name of names) await button(page, name).click()
}

const choose = (trigger: string, item: string) => async (page: Page) => {
  await button(page, trigger).click()
  await page.getByRole('menuitem', { name: item }).click()
}

/** The button that sends the form of the open dialog. */
const submit = (open: string, send: string) => async (page: Page) => {
  await button(page, open).click()
  await page.getByRole('dialog').getByRole('button', { name: send }).click()
}

/** Fills fields found by their exact labels. */
async function fill(page: Page, fields: Record<string, string>) {
  for (const [label, value] of Object.entries(fields)) await page.getByLabel(label, { exact: true }).fill(value)
}

/** Brings an element to the top of the window, which is what a state with steps shoots. */
async function toTop(page: Page, selector: string) {
  await page.locator(selector).evaluate((element) => element.scrollIntoView())
  // The pointer stays where it last clicked and would light up what scrolled under it.
  await page.mouse.move(0, 0)
}

/** A made-up recovery code. */
const CODE = 'EXEM-PLO2-CAPT-URA3'

const newPassword = { 'Nova senha': 'outra-senha-inventada', 'Confirmar nova senha': 'outra-senha-inventada' }
const passwordChange = { 'Senha atual': 'senha-inventada', ...newPassword }

/** Sends the sign-up form with everything filled in. */
async function signUp(page: Page) {
  const password = 'senha-inventada'
  await fill(page, { Nome: 'Pessoa Exemplo', 'Usuário': 'exemplo', Senha: password, 'Confirmar senha': password })
  await button(page, 'Criar conta').click()
}

/** Reaches a control with the keyboard alone, so that its focus ring shows. */
async function tabTo(page: Page, control: Locator) {
  await control.waitFor()
  for (let presses = 0; presses < 40; presses++) {
    await page.keyboard.press('Tab')
    if (await control.evaluate((element) => element === document.activeElement)) return
  }
  throw new Error('Tab never reached the control')
}

/** Names of the routes whose path does not say it. */
const NAMES: Record<string, string> = {
  '/credit-cards/1': 'credit-card',
  '/credit-cards/1/invoices/1': 'invoice',
  '/wishlist/1': 'wishlist-item',
}

const loaded = (path: string, requires: string | RegExp, signedIn = true, page?: string): ScreenState => ({
  page: page ?? NAMES[path] ?? path.slice(1),
  state: 'loaded',
  path,
  signedIn,
  requires,
})

const LOADED: ScreenState[] = [
  ...PUBLIC.map(([path, proof]) => loaded(path, proof, false)),
  ...SIGNED_IN.map(([path, proof]) => loaded(path, proof)),
  loaded('/transactions', 'Mercado exemplo'),
  // With no offline copy unlocked this is all the page shows.
  loaded('/offline-sync', 'O acesso offline não está ativado'),
  loaded('/', 'Aluguel exemplo', true, 'root'),
  loaded('/no-such-page', 'Aluguel exemplo', true, 'unknown-route'),
]

const CLICKED: ScreenState[] = [
  {
    page: 'login',
    state: 'validation',
    path: '/login',
    signedIn: false,
    steps: press('Entrar'),
    requires: 'Informe sua senha.',
  },
  {
    page: 'login',
    state: 'refused',
    path: '/login',
    signedIn: false,
    replies: { 'POST /auth/login': { status: 401, body: { status: 401 } } },
    steps: async (page) => {
      await page.getByLabel('Usuário').fill('exemplo')
      await page.getByLabel('Senha', { exact: true }).fill('senha-inventada')
      await button(page, 'Entrar').click()
    },
    requires: 'Usuário ou senha inválidos.',
  },
  {
    page: 'login',
    state: 'focus',
    path: '/login',
    signedIn: false,
    steps: (page) => tabTo(page, button(page, 'Entrar')),
    requires: 'Entrar no Finora',
  },
  {
    page: 'register',
    state: 'validation',
    path: '/register',
    signedIn: false,
    steps: press('Criar conta'),
    requires: 'Informe seu nome.',
  },
  {
    page: 'register',
    state: 'refused',
    path: '/register',
    signedIn: false,
    replies: { 'POST /auth/register': { status: 409, body: { status: 409, code: 'USERNAME_ALREADY_TAKEN' } } },
    steps: signUp,
    requires: 'Este usuário já existe.',
  },
  {
    page: 'register',
    state: 'recovery-code',
    path: '/register',
    signedIn: false,
    replies: { 'POST /auth/register': { body: { ...person, recoveryCode: CODE } } },
    steps: signUp,
    requires: 'Sua conta foi criada.',
  },
  {
    page: 'forgot-password',
    state: 'validation',
    path: '/forgot-password',
    signedIn: false,
    steps: press('Redefinir senha'),
    requires: 'Informe o código de recuperação.',
  },
  {
    page: 'forgot-password',
    state: 'refused',
    path: '/forgot-password',
    signedIn: false,
    replies: { 'POST /auth/recover': { status: 401, body: { status: 401 } } },
    steps: async (page) => {
      await fill(page, { 'Usuário': 'exemplo', 'Código de recuperação': CODE, ...newPassword })
      await button(page, 'Redefinir senha').click()
    },
    requires: 'Usuário ou código de recuperação inválidos.',
  },
  {
    page: 'profile',
    state: 'validation',
    path: '/profile',
    steps: async (page) => {
      await fill(page, { 'Nome de exibição': '' })
      await press('Salvar nome', 'Alterar senha')(page)
      await toTop(page, '#profile-name-title')
    },
    requires: 'Informe um nome de exibição.',
  },
  {
    page: 'profile',
    state: 'refused',
    path: '/profile',
    replies: {
      'PUT /profile': refused('Este nome inventado não pode ser salvo.'),
      'POST /profile/password': { status: 400, body: { status: 400, code: 'CURRENT_PASSWORD_INVALID' } },
    },
    steps: async (page) => {
      await press('Salvar nome')(page)
      await fill(page, passwordChange)
      await press('Alterar senha')(page)
      await toTop(page, '#profile-name-title')
    },
    requires: 'Senha atual incorreta.',
  },
  {
    page: 'profile',
    state: 'saved',
    path: '/profile',
    replies: { 'PUT /profile': { body: person }, 'POST /profile/password': { body: person } },
    steps: async (page) => {
      await press('Salvar nome')(page)
      await fill(page, passwordChange)
      await press('Alterar senha')(page)
      await toTop(page, '#profile-name-title')
    },
    requires: 'Senha alterada com sucesso.',
  },
  {
    page: 'profile',
    state: 'no-recovery-code',
    path: '/profile',
    replies: { 'GET /auth/me': { body: { ...person, hasRecoveryCode: false } } },
    requires: /Você não tem um código de recuperação/,
  },
  {
    page: 'profile',
    state: 'code-form',
    path: '/profile',
    steps: press('Gerar novo código'),
    requires: 'O código anterior deixa de valer.',
  },
  {
    page: 'profile',
    state: 'code-shown',
    path: '/profile',
    replies: { 'POST /profile/recovery-code': { body: { recoveryCode: CODE } } },
    steps: async (page) => {
      await press('Gerar novo código')(page)
      await fill(page, { 'Senha atual para gerar o código': 'senha-inventada' })
      await press('Confirmar')(page)
      await page.getByRole('button', { name: 'Concluir' }).waitFor()
      await toTop(page, '#profile-recovery-title')
    },
    requires: 'Guarde seu código de recuperação',
  },
  {
    page: 'dashboard',
    state: 'error',
    path: '/dashboard',
    replies: { 'GET /dashboard': failed },
    requires: 'O seu saldo não carregou.',
  },
  {
    page: 'dashboard',
    state: 'go-to',
    path: '/dashboard',
    steps: async (page) => {
      await page.getByRole('button', { name: /Ir para/ }).click()
      await page.getByRole('dialog', { name: 'Ir para' }).waitFor()
    },
    requires: 'Pessoa',
  },
  {
    page: 'transactions',
    state: 'menu',
    path: '/transactions',
    steps: press('Ações de Mercado exemplo'),
    requires: 'Excluir',
  },
  {
    page: 'transactions',
    state: 'delete-question',
    path: '/transactions',
    steps: choose('Ações de Mercado exemplo', 'Excluir'),
    requires: /Essa ação não pode ser desfeita/,
  },
  {
    page: 'transactions',
    state: 'delete-refused',
    path: '/transactions',
    replies: { 'DELETE /transactions/1': refused('Este lançamento inventado não pode ser excluído.') },
    steps: async (page) => {
      await choose('Ações de Mercado exemplo', 'Excluir')(page)
      await page.getByRole('dialog').getByRole('button', { name: 'Excluir' }).click()
    },
    requires: 'Este lançamento inventado não pode ser excluído.',
  },
  {
    page: 'transactions',
    state: 'validation',
    path: '/transactions',
    steps: submit('Nova transação', 'Adicionar transação'),
    requires: 'Informe um valor maior que zero.',
  },
  {
    page: 'transactions',
    state: 'empty',
    path: '/transactions',
    replies: { 'GET /transactions': { body: paged([]) } },
    requires: 'Nenhuma movimentação em agosto',
  },
  {
    page: 'transactions',
    state: 'error',
    path: '/transactions',
    replies: { 'GET /transactions': failed },
    requires: 'Não foi possível carregar os dados',
  },
  {
    page: 'transactions',
    state: 'focus',
    path: '/transactions',
    steps: (page) => tabTo(page, button(page, 'Nova transação')),
    requires: 'Mercado exemplo',
  },
  {
    page: 'accounts',
    state: 'menu',
    path: '/accounts',
    steps: press('Mais ações de Conta exemplo'),
    requires: 'Arquivar',
  },
  {
    page: 'accounts',
    state: 'delete-question',
    path: '/accounts',
    steps: choose('Mais ações de Conta exemplo', 'Excluir'),
    requires: /Excluir a conta/,
  },
  {
    page: 'accounts',
    state: 'validation',
    path: '/accounts',
    steps: submit('Nova conta', 'Criar conta'),
    requires: 'Informe o nome da conta.',
  },
  {
    page: 'accounts',
    state: 'discard-question',
    path: '/accounts',
    steps: async (page) => {
      await button(page, 'Nova conta').click()
      await page.getByRole('dialog').getByLabel('Nome da conta').fill('Reserva exemplo')
      await page.keyboard.press('Escape')
    },
    requires: 'Descartar o que você preencheu?',
  },
  {
    page: 'accounts',
    state: 'save-refused',
    path: '/accounts',
    replies: { 'POST /accounts': refused('Já existe uma conta com esse nome.') },
    steps: async (page) => {
      await button(page, 'Nova conta').click()
      await page.getByRole('dialog').getByLabel('Nome da conta').fill('Conta exemplo')
      await page.getByRole('dialog').getByRole('button', { name: 'Criar conta' }).click()
    },
    requires: 'Já existe uma conta com esse nome.',
  },
  {
    page: 'accounts',
    state: 'empty',
    path: '/accounts',
    replies: { 'GET /accounts/overview': { body: { accounts: [], totals: totals(0), archivedTotals: totals(0) } } },
    requires: 'Nenhuma conta cadastrada',
  },
  {
    page: 'accounts',
    state: 'focus',
    path: '/accounts',
    steps: (page) => tabTo(page, button(page, 'Editar Conta exemplo')),
    requires: 'Conta exemplo',
  },
  {
    page: 'goals',
    state: 'validation',
    path: '/goals',
    steps: submit('Nova meta', 'Criar meta'),
    requires: 'Informe o nome da meta.',
  },
  {
    page: 'goals',
    state: 'empty',
    path: '/goals',
    replies: { 'GET /goals': { body: [] } },
    requires: 'Nenhuma meta criada',
  },
  {
    page: 'budgets',
    state: 'validation',
    path: '/budgets',
    steps: submit('Novo orçamento', 'Criar orçamento'),
    requires: /Selecione a categoria\.|Informe um limite maior que zero\./,
  },
  {
    page: 'commitments',
    state: 'menu',
    path: '/commitments',
    // The row opens its panel, and the menu lives there.
    steps: press('Ocorrências de Aluguel exemplo', 'Mais ações de Aluguel exemplo'),
    requires: 'Excluir',
  },
  {
    page: 'commitments',
    state: 'validation',
    path: '/commitments',
    steps: submit('Novo recorrente', 'Criar recorrente'),
    requires: 'Informe a descrição.',
  },
  {
    page: 'credit-cards',
    state: 'validation',
    path: '/credit-cards',
    steps: submit('Adicionar cartão', 'Adicionar cartão'),
    requires: 'Informe o nome do cartão.',
  },
  {
    page: 'credit-card',
    state: 'menu',
    path: '/credit-cards/1',
    steps: press('Mais ações'),
    requires: 'Excluir cartão',
  },
  {
    page: 'credit-card',
    state: 'purchase-dialog',
    path: '/credit-cards/1',
    steps: press('Nova compra'),
    requires: 'Nova compra no cartão',
  },
  {
    page: 'invoice',
    state: 'payment-dialog',
    path: '/credit-cards/1/invoices/1',
    steps: press('Pagar fatura'),
    requires: /Pagar fatura de/,
  },
  {
    page: 'exchange-rates',
    state: 'import-dialog',
    path: '/exchange-rates',
    steps: press('Importar CSV'),
    requires: 'Importar cotações',
  },
  {
    page: 'reports',
    state: 'error',
    path: '/reports',
    replies: { 'GET /reports/annual': failed },
    requires: 'Não foi possível carregar os dados',
  },
  {
    page: 'wishlist',
    state: 'validation',
    path: '/wishlist',
    steps: submit('Novo item', 'Adicionar item'),
    requires: 'Informe o nome do item.',
  },
  {
    page: 'wishlist-item',
    state: 'delete-question',
    path: '/wishlist/1',
    steps: press('Excluir opção de Loja exemplo'),
    requires: 'Excluir a opção de Loja exemplo?',
  },
  {
    page: 'notifications',
    state: 'empty',
    path: '/notifications',
    replies: { 'GET /notifications': { body: paged([]) } },
    requires: 'Nenhuma notificação neste filtro',
  },
]

export const STATES: ScreenState[] = [...LOADED, ...CLICKED]
