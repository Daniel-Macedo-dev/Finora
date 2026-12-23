// The texts the installed-app scripts look for, each with the file that owns it (relative to apps/)
// and the source fragment that renders it. No imports: test/uiTexts.test.js reads this file and turns
// red when the app no longer has a fragment.

const web = (file) => `web/src/${file}`
const REGISTER = web('features/auth/RegisterPage.tsx')
const LOGIN = web('features/auth/LoginPage.tsx')
const ACCOUNT_FORM = web('features/accounts/AccountForm.tsx')
const ACCOUNTS = web('features/accounts/AccountsPage.tsx')
const TRANSACTION_FORM = web('features/transactions/TransactionForm.tsx')

// The home's <h1> changes with the data, so it is found by the page's class, not by its text.
export const HOME = { className: 'home', file: web('features/home/HomePage.tsx') }

const ui = (text, file, as) => ({ text, file, as })

export const UI = {
  registerName: ui('Nome', REGISTER, 'label="Nome"'),
  registerUsername: ui('Usuário', REGISTER, 'label="Usuário"'),
  registerPassword: ui('Senha', REGISTER, 'label="Senha"'),
  registerConfirm: ui('Confirmar senha', REGISTER, 'label="Confirmar senha"'),
  registerSubmit: ui('Criar conta', REGISTER, "'Criando conta…' : 'Criar conta'"),
  recoveryKept: ui(
    'Guardei meu código em um lugar seguro',
    web('features/auth/RecoveryCodeStep.tsx'),
    '<span>Guardei meu código em um lugar seguro</span>',
  ),
  recoveryContinue: ui('Continuar para a visão geral', REGISTER, 'actionLabel="Continuar para a visão geral"'),

  loginTitle: ui('Entrar', LOGIN, 'title="Entrar no Finora"'),
  loginUsername: ui('Usuário', LOGIN, 'label="Usuário"'),
  loginPassword: ui('Senha', LOGIN, 'label="Senha"'),
  loginSubmit: ui('Entrar', LOGIN, "'Entrando…' : 'Entrar'"),

  accountsLink: ui('Contas', web('components/appShellDestinations.ts'), "to: '/accounts', label: 'Contas'"),
  accountsTitle: ui('Contas', ACCOUNTS, 'title="Contas"'),
  // The button of the empty state (a new user has no account), not the header's one.
  accountNew: ui('Nova conta', ACCOUNTS, 'Nova conta </button> </span>'),
  accountDialog: ui('Nova conta', ACCOUNTS, "title={editing ? 'Editar conta' : 'Nova conta'}"),
  accountName: ui('Nome da conta', ACCOUNT_FORM, 'label="Nome da conta"'),
  accountBalance: ui('Saldo inicial', ACCOUNT_FORM, 'label="Saldo inicial"'),
  accountSubmit: ui('Criar conta', ACCOUNT_FORM, "submitLabel={editing ? 'Salvar' : 'Criar conta'}"),

  // The empty list's button, followed by the month. The header's "Nova transação" is only there
  // while the list loads, so a click on it can lose its target.
  transactionStart: ui('Começar ', web('features/transactions/EmptyLedger.tsx'), 'Começar {word}'),
  transactionAmount: ui('Valor (', TRANSACTION_FORM, '{`Valor (${currency})`}'),
  transactionDescription: ui('Descrição', TRANSACTION_FORM, 'label="Descrição"'),
  transactionCategory: ui('Categoria', TRANSACTION_FORM, 'label="Categoria"'),
  transactionAccount: ui('Conta (opcional)', TRANSACTION_FORM, 'label="Conta (opcional)"'),
  transactionSubmit: ui('Adicionar transação', TRANSACTION_FORM, "'Salvar alterações' : 'Adicionar transação'"),

  // Not the web app: the shell's own window, shown when an older version meets newer data.
  downgradeNotice: ui('mais antiga', 'desktop/shell/src/messages.js', 'é mais antiga que a versão'),
}
