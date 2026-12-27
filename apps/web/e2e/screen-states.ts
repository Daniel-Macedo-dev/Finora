/**
 * The screens the capture command shoots: one entry per page and state. Add a
 * state here; its sizes and themes come with it.
 */
import type { Locator, Page } from '@playwright/test'
import { answer, paged, PUBLIC, SIGNED_IN, TODAY, totals, type Replies } from './screens.ts'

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

/** The forecast with a bill waiting today and an invoice ahead that have no account. */
function withoutAccount(income: boolean) {
  const forecast = answer('/forecast') as { byCurrency: object[]; events: { date: string }[] }
  const loose = {
    currency: 'BRL', accountId: null, accountName: null, unassigned: true, balanceAfter: null,
    transactionId: null, invoiceId: null, creditCardId: null, commitmentId: null, scheduledDate: null,
  }
  const events = [
    ...forecast.events,
    {
      ...loose, date: TODAY, dueDate: TODAY, dueStatus: 'DUE_TODAY', description: 'Conta de água exemplo',
      amount: -87.65, source: 'RECURRING_ACCOUNT_OCCURRENCE', commitmentId: 2, scheduledDate: TODAY,
    },
    {
      ...loose, date: '2026-08-31', dueDate: '2026-08-31', dueStatus: 'AHEAD', description: 'Fatura Cartão exemplo',
      amount: -483.23, source: 'CARD_INVOICE', invoiceId: 1, creditCardId: 1,
    },
    ...(income
      ? [{
          ...loose, date: '2026-09-02', dueDate: '2026-09-02', dueStatus: 'AHEAD', description: 'Venda exemplo',
          amount: 100, source: 'RECURRING_ACCOUNT_OCCURRENCE', commitmentId: 3, scheduledDate: '2026-09-02',
        }]
      : []),
  ].sort((a, b) => a.date.localeCompare(b.date))
  const summary = { ...forecast.byCurrency[0], unassignedOutflows: 570.88, unassignedInflows: income ? 100 : 0 }
  return { body: { ...forecast, byCurrency: [summary], events } }
}

const LOADED: ScreenState[] = [
  ...PUBLIC.map(([path, proof]) => loaded(path, proof, false)),
  ...SIGNED_IN.map(([path, proof]) => loaded(path, proof)),
  loaded('/transactions', 'Mercado exemplo'),
  // With no offline copy unlocked this is all the page shows.
  loaded('/offline-sync', 'Cópia offline bloqueada'),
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
    page: 'dashboard',
    state: 'left-out',
    path: '/dashboard',
    replies: { 'GET /forecast': withoutAccount(false) },
    requires: /Sem conta definida, fora deste cálculo: R\$\s570,88 a pagar\./,
  },
  {
    page: 'dashboard',
    state: 'left-out-both',
    path: '/dashboard',
    replies: { 'GET /forecast': withoutAccount(true) },
    requires: /fora deste cálculo: R\$\s570,88 a pagar e R\$\s100,00 a receber\./,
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
