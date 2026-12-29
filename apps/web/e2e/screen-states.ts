/**
 * The screens the capture command shoots: one entry per page and state. Add a
 * state here; its sizes and themes come with it.
 */
import type { Locator, Page } from '@playwright/test'
import { answer, named, paged, person, PUBLIC, SIGNED_IN, TODAY, totals, type Replies } from './screens.ts'

export interface ScreenState {
  page: string
  state: string
  path: string
  /** Signed in unless false. */
  signedIn?: boolean
  /** API answers that differ from the made-up data, as in "GET /goals". */
  replies?: Replies
  steps?: (page: Page) => Promise<void>
  /** The whole page even after steps, for what does not fit in the window. */
  whole?: boolean
  /** Text that must be visible after the steps. */
  requires: string | RegExp
}

/**
 * Elements that end a text in "…" on purpose, by selector and never by page.
 * Such a cut passes only while the element really ends in "…".
 */
export const ELLIPSIS: Record<string, string> = {
  'span.cc-cat-name': 'category of an invoice line, kept to one line',
  'span.si-history-file': 'file name in the import history, whole in its title',
  'span.si-history-account': 'account in the import history, one column of a row',
  'span.tx-description': 'description of a transaction, one line per row',
  'span.tx-category': 'category of a transaction, one column of a row',
  'small.price-notes': 'note under a price of the history, whole in its title',
}

/**
 * Faults of today, accepted for now, in the long-names tests. `element` is
 * written as the failure names it. An entry that no longer happens fails.
 */
export const KNOWN_FAULTS: Array<{
  page: string
  state: string
  fault: 'sideways scroll' | 'cut text' | 'outside the window'
  element: string
  reason: string
}> = []

/** Pages whose `loaded` state has no typed text to show. */
export const NO_TYPED_TEXT: Record<string, string> = {
  'exchange-rates': 'currencies, dates and quotations only',
  'offline-sync': 'with no offline copy unlocked it shows fixed text only',
}

/** A failure the app does not try again on its own, so the screen shows it at once. */
const failed = { status: 400, body: { status: 400, detail: 'Falha inventada para a captura.' } }

const refused = (detail: string) => ({ status: 409, body: { status: 409, detail } })

const button = (page: Page, name: string) => page.getByRole('button', { name: named(page, name), exact: true }).first()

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

/** Sends the login form with everything filled in. */
async function signIn(page: Page) {
  await fill(page, { 'Usuário': 'exemplo', Senha: 'senha-inventada' })
  await button(page, 'Entrar').click()
}

/** Sends the password recovery form with everything filled in. */
async function recover(page: Page) {
  await fill(page, { 'Usuário': 'exemplo', 'Código de recuperação': CODE, ...newPassword })
  await button(page, 'Redefinir senha').click()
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

/** Starts the page again as the Windows app with its bridge: a capture runs in a plain browser. */
async function asWindowsApp(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgent', { value: `${navigator.userAgent} Electron/38.0.0`, configurable: true })
    Object.assign(window, { finoraDesktop: { requestBackup: () => {}, requestRestore: () => {} } })
  })
  await page.reload()
}

/** One state of Configurações, shot with its section at the top of the window. */
function settingsState(
  state: string,
  section: string,
  requires: string | RegExp,
  steps?: (page: Page) => Promise<void>,
  replies?: Replies,
): ScreenState {
  return {
    page: 'settings',
    state,
    path: '/settings',
    replies,
    steps: async (page) => {
      await steps?.(page)
      // What the state shows, and what stands above its section, in place before scrolling.
      await page.getByText(typeof requires === 'string' ? named(page, requires) : requires).first().waitFor()
      await page.getByText('Alimentação').first().waitFor()
      await toTop(page, `#settings-${section}`)
    },
    requires,
  }
}

const changeableBase = {
  'GET /settings': { body: { ...(answer('/settings') as object), baseCurrencyChangeable: true } },
}

async function chooseBase(page: Page) {
  await page.getByRole('combobox', { name: 'Moeda base' }).selectOption('USD')
}

/** Made-up category names of 60 letters, the longest there can be: unbroken and spaced. */
const LONG_WORD = 'Manutencaoereformadacasadepraiadafamilianolitoralnortepaulis'
const LONG_WORDS = 'Reforma e manutenção da casa de praia da família no interior'

const ownCategory = (id: number, name: string, type: string) => ({ id, name, type, active: true, isDefault: false })

const longCategories = {
  'GET /categories': {
    body: [
      ownCategory(1, 'Alimentação', 'EXPENSE'),
      ownCategory(11, LONG_WORD, 'EXPENSE'),
      { ...ownCategory(12, LONG_WORDS, 'INCOME'), active: false },
    ],
  },
}

/** Sends a made-up offline password, which starts the copy. */
async function sendOfflinePassword(page: Page) {
  const password = 'senha-offline-inventada'
  await fill(page, { 'Senha offline (mínimo de 12 caracteres)': password, 'Confirmar senha offline': password })
  await press('Ativar acesso offline neste computador')(page)
}

async function turnOfflineOn(page: Page) {
  await sendOfflinePassword(page)
  // The key derivation is slow on purpose.
  await page.getByText('Acesso offline ativado neste computador.').waitFor({ timeout: 30_000 })
}

const noRecoveryCode = { 'GET /auth/me': { body: { ...person, hasRecoveryCode: false } } }

/** A side or a result with no entry. */
const none = { ...totals(0), byCurrency: [] }

type Cell = { currency: string; amount: number; converted?: object }

/** What an amount of reais and foreign money is worth in reais, or the quotation it lacks. */
const worth = (amount: number, appliedRates: object[]) => ({ currency: 'BRL', amount, status: 'COMPLETE', appliedRates, missing: [] })

const unknownWorth = {
  currency: 'BRL',
  amount: null,
  status: 'RATE_MISSING',
  appliedRates: [],
  missing: [{ from: 'USD', to: 'BRL', fromDate: '2026-08-12', toDate: '2026-08-12' }],
}

const rate = (from: string, value: string, rateDate: string, ageDays: number, stale: boolean) =>
  ({ from, to: 'BRL', direction: 'DIRECT', rate: value, rateDate, ageDays, stale, actionableBlocked: false, source: 'MANUAL' })

const mixed = (byCurrency: Cell[], converted: object) => ({
  ...totals(0),
  byCurrency,
  homogeneous: false,
  homogeneousCurrency: null,
  nativeTotal: null,
  baseComplete: false,
  baseTotal: null,
  unconvertedCurrencies: byCurrency.map((cell) => cell.currency).filter((currency) => currency !== 'BRL'),
  converted,
})

const category = (categoryId: number, categoryName: string, type: string, cells: Cell[], converted?: object) =>
  ({ categoryId, categoryName, type, nativeByCurrency: cells, converted })

const salary = category(2, 'Salário', 'INCOME', [{ currency: 'BRL', amount: 4000 }])

/** A month with money in and out, all in reais. */
const inReais = {
  byCategory: [salary, category(1, 'Alimentação', 'EXPENSE', [{ currency: 'BRL', amount: 1200 }])],
  totals: { income: totals(4000), expense: totals(1200), monthResult: totals(2800) },
}

/** The same month with foreign expenses too, worth `expense` and leaving `result`. */
function abroad(foreign: Cell[], expense: object, result: object) {
  const spent = [{ currency: 'BRL', amount: 1200 }, ...foreign]
  const left = [{ currency: 'BRL', amount: 2800 }, ...foreign.map(({ currency, amount }) => ({ currency, amount: -amount }))]
  return {
    byCategory: [salary, category(1, 'Alimentação', 'EXPENSE', spent, expense)],
    totals: { income: totals(4000), expense: mixed(spent, expense), monthResult: mixed(left, result) },
  }
}

const rates = [rate('USD', '5.4000000000', '2026-08-14', 1, false), rate('EUR', '6.3000000000', '2026-07-01', 45, true)]
const staleMonth = abroad(
  [
    { currency: 'USD', amount: 100, converted: worth(540, [rates[0]]) },
    { currency: 'EUR', amount: 50, converted: worth(315, [rates[1]]) },
  ],
  worth(2055, rates),
  worth(1945, rates),
)
const unratedMonth = abroad([{ currency: 'USD', amount: 100, converted: unknownWorth }], unknownWorth, unknownWorth)

/** A month of six-figure amounts, in reais and in dollars worth reais. */
const largeMonth = (() => {
  const spent = [
    { currency: 'BRL', amount: 234567.89 },
    { currency: 'USD', amount: 123456.78, converted: worth(666666.61, [rates[0]]) },
  ]
  const left = [{ currency: 'BRL', amount: 753086.43 }, { currency: 'USD', amount: -123456.78 }]
  const expense = worth(901234.5, [rates[0]])
  return {
    byCategory: [
      category(2, 'Salário', 'INCOME', [{ currency: 'BRL', amount: 987654.32 }]),
      category(1, 'Reforma e manutenção da casa de praia da família no litoral', 'EXPENSE', spent, expense),
    ],
    totals: { income: totals(987654.32), expense: mixed(spent, expense), monthResult: mixed(left, worth(86419.82, [rates[0]])) },
  }
})()

/** The 2026 report with movement only in the months given. */
const annual = (moved: Record<number, { byCategory: object[]; totals: object }>, yearTotals: object) => ({
  'GET /reports/annual': {
    body: {
      year: 2026,
      baseCurrency: 'BRL',
      months: Array.from({ length: 12 }, (_, index) => ({
        month: index + 1,
        ...(moved[index + 1] ?? { byCategory: [], totals: { income: none, expense: none, monthResult: none } }),
      })),
      yearTotals,
    },
  },
})

const dashboardWith = (changes: object) => ({ body: { ...(answer('/dashboard') as object), ...changes } })

/** One of two equal bus fares of an imported file, in the state its review shows. */
const fare = (id: number, changes: object = {}) => ({
  id,
  sourceIndex: id,
  externalId: null,
  sourceType: 'CSV',
  postedDate: '2026-08-12',
  amount: 5,
  currency: 'BRL',
  type: 'EXPENSE',
  description: 'Passagem de ônibus',
  memo: null,
  originalDate: '2026-08-12',
  originalAmount: 5,
  originalType: 'EXPENSE',
  originalDescription: 'Passagem de ônibus',
  suggestedCategoryId: null,
  suggestedCategoryName: null,
  matchedRuleId: null,
  matchedRulePattern: null,
  ruleConfidence: null,
  selectedCategoryId: 1,
  selectedCategoryName: 'Alimentação',
  included: true,
  duplicateStatus: 'UNIQUE',
  duplicateOverride: false,
  matchedTransaction: null,
  status: 'READY',
  validationCode: null,
  validationMessage: null,
  resultCode: null,
  resultMessage: null,
  transactionId: null,
  importedAt: null,
  undoneAt: null,
  importable: true,
  ...changes,
})

/** Opens the review of the second row of the only import, which `changes` describe. */
function review(changes: object, badge: RegExp): Pick<ScreenState, 'path' | 'replies' | 'steps'> {
  const items = [fare(1), fare(2, changes)]
  // The second fare is the only duplicate, and only a possible one waits outside the confirmation.
  const possible = items[1].duplicateStatus === 'POSSIBLE_DUPLICATE' ? 1 : 0
  const batch = {
    id: 1,
    createdAt: '2026-08-14T12:00:00Z',
    accountId: 1,
    accountName: 'Conta exemplo',
    currency: {
      accountCurrency: 'BRL',
      currencySource: 'ACCOUNT',
      declaredCurrency: null,
      effectiveCurrency: 'BRL',
      valuesAreConverted: false,
      currencyAcknowledgementRequired: false,
    },
    originalFilename: 'extrato-exemplo.csv',
    format: 'CSV',
    status: 'PREVIEW_READY',
    fileSha256: 'exemplo',
    fileSizeBytes: 96,
    sourceAccountHint: null,
    fileAlreadyImported: false,
    csvMapping: null,
    csvMappingSuggestion: null,
    csvRawPreview: null,
    confirmedAt: null,
    undoneAt: null,
    totals: {
      currency: 'BRL', totalRows: 2, readyCount: 2, invalidCount: 0, importedCount: 0, failedCount: 0,
      skippedCount: 0, undoneCount: 0, excludedCount: 0, includedPendingCount: 2 - possible, exactDuplicateCount: 0,
      possibleDuplicateCount: possible, withinFileDuplicateCount: 1 - possible, unmappedCategoryCount: 0,
      pendingIncomeTotal: 0, pendingExpenseTotal: 10 - 5 * possible, pendingNetEffect: 5 * possible - 10,
    },
    items,
  }
  return {
    path: '/statement-imports',
    replies: { 'GET /statement-imports/1': { body: batch } },
    steps: async (page) => {
      await page.getByRole('button', { name: /^Abrir/ }).click()
      await page.getByRole('button', { name: badge }).click()
      await page.getByRole('dialog').waitFor()
    },
  }
}

const possibleFare = { duplicateStatus: 'POSSIBLE_DUPLICATE', importable: false }

const bell = (page: Page) => page.getByRole('button', { name: /^Notificações:/ }).click()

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
    steps: signIn,
    requires: 'Usuário ou senha inválidos.',
  },
  {
    page: 'login',
    state: 'busy',
    path: '/login',
    signedIn: false,
    replies: { 'POST /auth/login': { hold: true } },
    steps: signIn,
    requires: 'Entrando…',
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
    page: 'login',
    state: 'backup-copy',
    path: '/login',
    signedIn: false,
    steps: asWindowsApp,
    requires: 'Restaurar cópia de segurança',
  },
  {
    page: 'settings',
    state: 'backup-copy',
    path: '/settings',
    steps: async (page) => {
      await asWindowsApp(page)
      // What stands above the section has to be in place before scrolling to it.
      for (const name of ['Salvar premissas', 'Salvar notificações']) await button(page, name).waitFor()
      await page.getByText('Alimentação').first().waitFor()
      await toTop(page, '#settings-copia')
    },
    requires: 'Fazer cópia de segurança…',
  },
  settingsState('base-confirm', 'moeda-base', 'Confirmar troca da moeda base', chooseBase, changeableBase),
  settingsState(
    'base-blocked',
    'moeda-base',
    /cópia offline bloqueada, que pode guardar/,
    async (page) => {
      await turnOfflineOn(page)
      // A copy is locked again when the page starts anew.
      await page.reload()
    },
    changeableBase,
  ),
  settingsState('assumptions-refused', 'premissas', 'A reserva mínima não pode ser negativa.', async (page) => {
    await fill(page, { 'Reserva mínima de caixa (BRL)': '-1' })
    await press('Salvar premissas')(page)
  }),
  settingsState('assumptions-saved', 'premissas', 'Configurações salvas.', press('Salvar premissas'), {
    'PUT /settings': { body: answer('/settings') },
  }),
  settingsState('category-rename', 'categorias', 'Salvar nome', press('Renomear Alimentação')),
  settingsState('category-delete', 'categorias', 'Excluir a categoria “Alimentação”?', press('Excluir Alimentação')),
  settingsState(
    'category-blocked',
    'categorias',
    'Esta categoria inventada tem transações.',
    press('Excluir Alimentação', 'Confirmar exclusão'),
    {
      'DELETE /categories/1': {
        status: 409,
        body: { status: 409, code: 'CATEGORY_HAS_TRANSACTIONS', detail: 'Esta categoria inventada tem transações.' },
      },
    },
  ),
  settingsState(
    'category-refused',
    'categorias',
    'Este nome inventado já existe.',
    async (page) => {
      await press('Renomear Alimentação')(page)
      await fill(page, { [named(page, 'Novo nome de Alimentação')]: 'Mercado' })
      await press('Salvar nome')(page)
    },
    { 'PUT /categories/1': refused('Este nome inventado já existe.') },
  ),
  // Reached with the keyboard, so that the ring and the armed delete show.
  settingsState('category-tab', 'categorias', 'Adicionar categoria', async (page) => {
    await page.getByLabel('Nome da nova categoria').click()
    await tabTo(page, button(page, 'Excluir Alimentação'))
  }),
  settingsState('category-long-rest', 'categorias', LONG_WORD, undefined, longCategories),
  settingsState('category-long-rename', 'categorias', 'Salvar nome', press(`Renomear ${LONG_WORD}`), longCategories),
  settingsState(
    'category-long-delete',
    'categorias',
    `Excluir a categoria “${LONG_WORD}”?`,
    press(`Excluir ${LONG_WORD}`),
    longCategories,
  ),
  settingsState(
    'category-long-refused',
    'categorias',
    'Este nome inventado já existe.',
    async (page) => {
      await press(`Renomear ${LONG_WORD}`)(page)
      // Another name of 60 letters: the same one closes the field with nothing sent.
      await fill(page, { [`Novo nome de ${LONG_WORD}`]: LONG_WORD.toUpperCase() })
      await press('Salvar nome')(page)
    },
    { ...longCategories, 'PUT /categories/11': refused('Este nome inventado já existe.') },
  ),
  settingsState(
    'category-long-blocked',
    'categorias',
    'Esta categoria inventada tem transações.',
    press(`Excluir ${LONG_WORDS}`, 'Confirmar exclusão'),
    {
      ...longCategories,
      'DELETE /categories/12': {
        status: 409,
        body: { status: 409, code: 'CATEGORY_HAS_TRANSACTIONS', detail: 'Esta categoria inventada tem transações.' },
      },
    },
  ),
  settingsState('category-empty', 'categorias', /Nenhuma categoria de receita/, undefined, {
    'GET /categories': { body: [ownCategory(1, 'Alimentação', 'EXPENSE')] },
  }),
  settingsState(
    'export-running',
    'exportar',
    'Gerando o arquivo…',
    async (page) => {
      await press('Baixar tudo (JSON)')(page)
      // The capture waits for nothing marked busy, and this request never ends.
      await page.locator('#settings-exportar [aria-busy="true"]').evaluate((element) => element.removeAttribute('aria-busy'))
    },
    { 'POST /exports/all.json': { hold: true } },
  ),
  settingsState('export-done', 'exportar', 'Arquivo baixado: all.json', press('Baixar tudo (JSON)'), {
    'POST /exports/all.json': { body: {} },
  }),
  settingsState('export-refused', 'exportar', 'Não foi possível gerar o arquivo. Tente novamente.', press('Baixar tudo (JSON)'), {
    'POST /exports/all.json': failed,
  }),
  settingsState('offline-inactive', 'offline', 'Ativar acesso offline neste computador'),
  settingsState('offline-active', 'offline', 'Acesso offline ativado neste computador.', turnOfflineOn),
  settingsState(
    'offline-busy',
    'offline',
    'Ativar acesso offline neste computador',
    async (page) => {
      await sendOfflinePassword(page)
      await page.getByRole('button', { name: 'Ativar acesso offline neste computador', disabled: true }).waitFor()
    },
    // One of the reads the copy is made of, so that it is never finished.
    { 'GET /goals': { hold: true } },
  ),
  settingsState('offline-refused', 'offline', 'Use pelo menos 12 caracteres na senha offline.', press('Ativar acesso offline neste computador')),
  settingsState('offline-locked', 'offline', /^Bloqueada$/, async (page) => {
    await turnOfflineOn(page)
    // A copy is locked again when the page starts anew.
    await page.reload()
  }),
  settingsState('danger-zone', 'risco', 'Desativar e excluir cópia local', turnOfflineOn),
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
    state: 'busy',
    path: '/register',
    signedIn: false,
    replies: { 'POST /auth/register': { hold: true } },
    steps: signUp,
    requires: 'Criando conta…',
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
    steps: recover,
    requires: 'Usuário ou código de recuperação inválidos.',
  },
  {
    page: 'forgot-password',
    state: 'busy',
    path: '/forgot-password',
    signedIn: false,
    replies: { 'POST /auth/recover': { hold: true } },
    steps: recover,
    requires: 'Redefinindo…',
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
      await page.getByText('Este nome inventado não pode ser salvo.').waitFor()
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
      await page.getByText('Nome atualizado.').waitFor()
      await toTop(page, '#profile-name-title')
    },
    requires: 'Senha alterada com sucesso.',
  },
  {
    page: 'profile',
    state: 'busy',
    path: '/profile',
    replies: { 'PUT /profile': { hold: true }, 'POST /profile/password': { hold: true } },
    steps: async (page) => {
      await press('Salvar nome')(page)
      await fill(page, passwordChange)
      await press('Alterar senha')(page)
      await page.getByText('Salvando…').waitFor()
      await toTop(page, '#profile-name-title')
    },
    requires: 'Alterando…',
  },
  {
    page: 'profile',
    state: 'focus',
    path: '/profile',
    steps: (page) => tabTo(page, button(page, 'Salvar nome')),
    requires: 'Como chamamos você',
  },
  {
    page: 'profile',
    state: 'no-recovery-code',
    path: '/profile',
    replies: noRecoveryCode,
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
  {
    page: 'notifications',
    state: 'unread-empty',
    path: '/notifications',
    // Only the unread filter is empty: the page still starts with its item.
    replies: {
      'GET /notifications?filter=UNREAD&page=0&size=20': { body: paged([]) },
      'GET /notifications/unread-count': { body: { count: 0 } },
    },
    steps: press('Não lidas'),
    requires: 'Nenhuma notificação neste filtro',
  },
  {
    page: 'notifications',
    state: 'error',
    path: '/notifications',
    replies: { 'GET /notifications': failed },
    requires: 'Não foi possível carregar os dados',
  },
  {
    page: 'notifications',
    state: 'action-refused',
    path: '/notifications',
    replies: {
      'POST /notifications/1/read': refused('Este aviso inventado não pode ser marcado.'),
      'POST /notifications/read-all': refused('Os avisos inventados não podem ser marcados.'),
    },
    steps: async (page) => {
      await press('Marcar como lida', 'Marcar todas como lidas')(page)
      await page.getByText('Não foi possível marcar todas como lidas').waitFor()
    },
    requires: /Não foi possível marcar como lida/,
  },
  {
    page: 'notifications',
    state: 'pages',
    path: '/notifications',
    replies: { 'GET /notifications': { body: { ...(answer('/notifications') as object), totalElements: 41, totalPages: 3 } } },
    requires: 'Página 1 de 3',
  },
  {
    page: 'notifications',
    state: 'busy',
    path: '/notifications',
    replies: { 'POST /notifications/1/read': { hold: true }, 'POST /notifications/read-all': { hold: true } },
    steps: async (page) => {
      await press('Marcar como lida', 'Marcar todas como lidas')(page)
      await page.locator('.notification-actions button:disabled').first().waitFor()
      await page.locator('.notification-read-all button:disabled').waitFor()
    },
    requires: 'Marcar todas como lidas',
  },
  {
    page: 'notifications',
    state: 'focus',
    path: '/notifications',
    steps: (page) => tabTo(page, button(page, 'Não lidas')),
    requires: 'Aluguel exemplo vence em breve',
  },
  // The ring of the keyboard and the pointer on the chosen filter, over its fill.
  {
    page: 'notifications',
    state: 'chosen-focus',
    path: '/notifications',
    steps: (page) => tabTo(page, button(page, 'Ativas')),
    requires: 'Aluguel exemplo vence em breve',
  },
  {
    page: 'notifications',
    state: 'chosen-hover',
    path: '/notifications',
    steps: (page) => button(page, 'Ativas').hover(),
    requires: 'Aluguel exemplo vence em breve',
  },
  {
    page: 'notifications',
    state: 'preferences-saving',
    path: '/settings',
    replies: { 'PUT /notification-preferences': { hold: true } },
    steps: async (page) => {
      // Too far down the page to reach by Tab.
      await button(page, 'Salvar notificações').press('Enter')
    },
    requires: 'Vencimentos de faturas',
  },
  // The preferences are rendered inside Ajustes only.
  {
    page: 'notifications',
    state: 'preferences',
    path: '/settings',
    // Turned on, so that the button that turns it off shows even where Windows blocks it.
    replies: {
      'GET /notification-preferences': { body: { ...(answer('/notification-preferences') as object), browserEnabled: true } },
    },
    steps: async (page) => {
      await button(page, 'Desativar notificações do Windows').waitFor()
      await button(page, 'Salvar notificações').evaluate((element) => element.scrollIntoView({ block: 'end' }))
    },
    requires: 'Vencimentos de faturas',
  },
  // The bell is in every page's header; accounts has no notification text of its own.
  {
    page: 'notifications',
    state: 'bell',
    path: '/accounts',
    steps: bell,
    requires: 'Aluguel exemplo vence em breve',
  },
  {
    page: 'notifications',
    state: 'bell-empty',
    path: '/accounts',
    replies: {
      'GET /notifications': { body: paged([]) },
      'GET /notifications/unread-count': { body: { count: 0 } },
    },
    steps: bell,
    requires: /Tudo em dia por aqui/,
  },
  {
    page: 'reports',
    state: 'loading',
    path: '/reports',
    replies: { 'GET /reports/annual': { hold: true } },
    requires: /^Carregando…$/,
  },
  {
    page: 'reports',
    state: 'empty-year',
    path: '/reports',
    replies: annual({}, { income: none, expense: none, monthResult: none }),
    requires: 'Nenhum lançamento em 2026',
  },
  {
    page: 'reports',
    state: 'months-open',
    path: '/reports',
    // One month more than the two that start open.
    replies: annual(
      { 6: inReais, 7: inReais, 8: inReais },
      { income: totals(12000), expense: totals(3600), monthResult: totals(8400) },
    ),
    steps: press('Expandir tudo'),
    whole: true,
    requires: 'Recolher tudo',
  },
  // Foreign currencies, the quotations used and the stale mark, in one picture.
  {
    page: 'reports',
    state: 'foreign-stale',
    path: '/reports',
    replies: annual({ 8: staleMonth }, staleMonth.totals),
    steps: (page) => page.getByText(/^Taxas usadas em agosto/).click(),
    whole: true,
    requires: /EUR para BRL: convertido à taxa/,
  },
  {
    page: 'reports',
    state: 'missing-rate',
    path: '/reports',
    replies: annual({ 8: unratedMonth }, unratedMonth.totals),
    requires: /falta cotação de USD para BRL/,
  },
  // Six figures in reais and in foreign money, under a long category name.
  {
    page: 'reports',
    state: 'large-amounts',
    path: '/reports',
    replies: annual({ 8: largeMonth }, largeMonth.totals),
    whole: true,
    requires: 'Reforma e manutenção da casa de praia da família no litoral',
  },
  {
    page: 'reports',
    state: 'download-refused',
    path: '/reports',
    replies: { 'GET /reports/annual.csv': failed },
    steps: press('Baixar CSV'),
    requires: 'Não foi possível gerar o arquivo.',
  },
  {
    page: 'month-summary',
    state: 'loading',
    path: '/month-summary',
    replies: { 'GET /dashboard': { hold: true } },
    requires: /^Carregando…$/,
  },
  {
    page: 'month-summary',
    state: 'error',
    path: '/month-summary',
    replies: { 'GET /dashboard': failed },
    requires: /Seus dados continuam guardados/,
  },
  {
    page: 'month-summary',
    state: 'empty-month',
    path: '/month-summary',
    replies: {
      ...annual({ 7: inReais }, inReais.totals),
      'GET /dashboard': dashboardWith({
        income: none,
        expense: none,
        monthResult: none,
        savingsRate: null,
        expenseVariationPercent: null,
        topCategories: [],
        recentTransactions: [],
      }),
    },
    requires: 'Agosto: nenhum lançamento neste mês.',
  },
  // Nothing recorded at all: the invitation and its action take the page.
  {
    page: 'month-summary',
    state: 'first-use',
    path: '/month-summary',
    replies: {
      'GET /dashboard': dashboardWith({
        accountBalances: none,
        income: none,
        expense: none,
        monthResult: none,
        recentTransactions: [],
        cards: null,
      }),
    },
    requires: 'Registre sua primeira transação para ver o resumo do mês',
  },
  {
    page: 'month-summary',
    state: 'notes',
    path: '/month-summary',
    steps: press('Observações (1)'),
    requires: 'Mês exemplo no azul',
  },
  {
    page: 'month-summary',
    state: 'notes-error',
    path: '/month-summary',
    replies: { 'GET /insights': failed },
    steps: press('Observações'),
    requires: 'Não foi possível gerar as observações agora.',
  },
  {
    page: 'month-summary',
    state: 'trend-error',
    path: '/month-summary',
    replies: { 'GET /reports/annual': failed },
    requires: 'Não foi possível comparar os meses.',
  },
  {
    page: 'month-summary',
    state: 'missing-rate',
    path: '/month-summary',
    replies: {
      ...annual({ 7: inReais, 8: unratedMonth }, unratedMonth.totals),
      'GET /dashboard': dashboardWith({
        ...unratedMonth.totals,
        savingsRate: null,
        expenseVariationPercent: null,
      }),
    },
    requires: /falta cotação de USD para BRL/,
  },
  {
    page: 'month-summary',
    state: 'recovery-notice',
    path: '/month-summary',
    replies: noRecoveryCode,
    requires: /Sua conta ainda não tem um código de recuperação/,
  },
  {
    page: 'dashboard',
    state: 'recovery-notice',
    path: '/dashboard',
    replies: noRecoveryCode,
    requires: /Sua conta ainda não tem um código de recuperação/,
  },
  {
    page: 'statement-import',
    state: 'repeated-row',
    ...review({ duplicateStatus: 'DUPLICATE_WITHIN_FILE' }, /^Repetido no arquivo/),
    requires: /aparece mais de uma vez no arquivo/,
  },
  {
    page: 'statement-import',
    state: 'possible-duplicate',
    ...review(
      {
        ...possibleFare,
        matchedTransaction: {
          id: 2,
          date: '2026-08-11',
          description: 'Passagem de ônibus',
          amount: 5,
          currency: 'BRL',
          type: 'EXPENSE',
          categoryName: 'Transporte',
        },
      },
      /^Possível duplicata/,
    ),
    requires: 'Transação existente no Finora',
  },
  {
    page: 'statement-import',
    state: 'possible-duplicate-invoice-payment',
    ...review(
      {
        ...possibleFare,
        matchedInvoicePayment: {
          cardName: 'Cartão Internacional Platinum de Viagens e Compras da Família Exemplo',
          date: '2026-08-11',
          amount: 5,
          currency: 'BRL',
        },
      },
      /^Possível duplicata/,
    ),
    requires: 'Pagamento de fatura já registrado',
  },
  {
    page: 'statement-import',
    state: 'possible-duplicate-unmatched',
    ...review(possibleFare, /^Possível duplicata/),
    requires: /Um lançamento igual já foi importado nesta conta/,
  },
]

export const STATES: ScreenState[] = [...LOADED, ...CLICKED]
