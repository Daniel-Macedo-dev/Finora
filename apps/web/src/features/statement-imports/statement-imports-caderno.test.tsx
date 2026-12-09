import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import StatementImportsPage from './StatementImportsPage'
import ImportDetail from './ImportDetail'
import { itemDisplayState } from './item-state'
import type { BatchDetail, StatementItem } from './types'

/* ---------- fixtures ---------- */

const READY_ITEM: StatementItem = {
  id: 11,
  sourceIndex: 1,
  externalId: 'FIT-1',
  sourceType: 'DEBIT',
  postedDate: '2026-06-05',
  amount: 25.9,
  currency: 'BRL',
  type: 'EXPENSE',
  description: 'Padaria São João',
  memo: null,
  originalDate: '2026-06-05',
  originalAmount: 25.9,
  originalType: 'EXPENSE',
  originalDescription: 'Padaria Sao Joao',
  suggestedCategoryId: 1,
  suggestedCategoryName: 'Alimentação',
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
}

const UNCATEGORIZED_ITEM: StatementItem = {
  ...READY_ITEM,
  id: 12,
  sourceIndex: 2,
  externalId: 'FIT-2',
  description: 'Salário de junho',
  originalDescription: 'Salario de junho',
  type: 'INCOME',
  amount: 5200,
  suggestedCategoryId: null,
  suggestedCategoryName: null,
  selectedCategoryId: null,
  selectedCategoryName: null,
  // The API still says READY here: it is the missing category that blocks it.
  importable: false,
}

const EXCLUDED_ITEM: StatementItem = {
  ...READY_ITEM,
  id: 13,
  sourceIndex: 3,
  externalId: 'FIT-3',
  description: 'Tarifa mensal',
  originalDescription: 'Tarifa mensal',
  included: false,
  importable: false,
}

const BATCH: BatchDetail = {
  id: 1,
  createdAt: '2026-07-19T10:00:00Z',
  accountId: 3,
  accountName: 'Conta Corrente',
  currency: {
    accountCurrency: 'BRL',
    currencySource: 'FILE',
    declaredCurrency: 'BRL',
    effectiveCurrency: 'BRL',
    valuesAreConverted: false,
    currencyAcknowledgementRequired: false,
  },
  originalFilename: 'extrato.ofx',
  format: 'OFX',
  status: 'PREVIEW_READY',
  fileSha256: 'abc123',
  fileSizeBytes: 2048,
  sourceAccountHint: null,
  fileAlreadyImported: false,
  csvMapping: null,
  csvMappingSuggestion: null,
  csvRawPreview: null,
  confirmedAt: null,
  undoneAt: null,
  totals: {
    currency: 'BRL',
    totalRows: 3,
    readyCount: 3,
    invalidCount: 0,
    importedCount: 0,
    failedCount: 0,
    skippedCount: 0,
    undoneCount: 0,
    excludedCount: 1,
    includedPendingCount: 1,
    exactDuplicateCount: 0,
    possibleDuplicateCount: 0,
    withinFileDuplicateCount: 0,
    unmappedCategoryCount: 1,
    pendingIncomeTotal: 5200,
    pendingExpenseTotal: 25.9,
    pendingNetEffect: 5174.1,
  },
  items: [READY_ITEM, UNCATEGORIZED_ITEM, EXCLUDED_ITEM],
}

const NEEDS_MAPPING_ROW = {
  id: 7,
  createdAt: '2026-07-19T10:00:00Z',
  accountId: 3,
  accountName: 'Conta Corrente',
  accountCurrency: 'BRL',
  currencySource: 'ACCOUNT',
  declaredCurrency: null,
  originalFilename: 'planilha-do-banco.csv',
  format: 'CSV',
  status: 'NEEDS_MAPPING',
  totalRows: 0,
  importedCount: 0,
  failedCount: 0,
  confirmedAt: null,
  undoneAt: null,
}

const ACCOUNTS = [
  {
    id: 3,
    name: 'Conta Corrente',
    type: 'CHECKING',
    openingBalance: 1000,
    currentBalance: 1000,
    currency: 'BRL',
    archived: false,
    displayOrder: 0,
  },
]

/* ---------- harness ---------- */

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

function stubApi(history: unknown[], detail?: BatchDetail) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      if (method === 'GET' && /\/statement-imports\/\d+/.test(url) && detail) {
        return jsonResponse(detail)
      }
      if (method === 'GET' && url.includes('/statement-imports')) {
        return jsonResponse({
          content: history,
          page: 0,
          size: 20,
          totalElements: history.length,
          totalPages: 1,
        })
      }
      if (url.includes('/accounts')) {
        return jsonResponse(ACCOUNTS)
      }
      if (url.includes('/categories')) {
        return jsonResponse([
          { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: true },
          { id: 9, name: 'Salário', type: 'INCOME', active: true, isDefault: true },
        ])
      }
      return jsonResponse([])
    }),
  )
}

function renderWithProviders(ui: React.ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

afterEach(() => {
  vi.unstubAllGlobals()
})

/* ---------- row status from the API fields ---------- */

describe('itemDisplayState', () => {
  it('never calls a row without a category "Pronto"', () => {
    expect(itemDisplayState(READY_ITEM).label).toBe('Pronto')
    expect(itemDisplayState(UNCATEGORIZED_ITEM).label).toBe('Sem categoria')
  })

  it('reads exclusion, duplicates and terminal states from the item', () => {
    expect(itemDisplayState(EXCLUDED_ITEM).label).toBe('Excluído')
    expect(
      itemDisplayState({ ...READY_ITEM, duplicateStatus: 'EXACT_DUPLICATE' }).label,
    ).toBe('Duplicata bloqueada')
    expect(
      itemDisplayState({ ...READY_ITEM, duplicateStatus: 'POSSIBLE_DUPLICATE' }).label,
    ).toBe('Requer decisão')
    expect(
      itemDisplayState({
        ...READY_ITEM,
        duplicateStatus: 'POSSIBLE_DUPLICATE',
        duplicateOverride: true,
      }).label,
    ).toBe('Pronto')
    expect(itemDisplayState({ ...READY_ITEM, status: 'IMPORTED' }).label).toBe('Importado')
    expect(itemDisplayState({ ...READY_ITEM, status: 'FAILED' }).label).toBe('Falhou')
  })
})

describe('ImportDetail preview summary', () => {
  it('shows pills and labelled counts that agree with each other', async () => {
    stubApi([], BATCH)
    renderWithProviders(<ImportDetail batchId={1} onBack={() => undefined} />)

    const readyRow = (await screen.findByRole('row', { name: /Padaria São João/ })) as HTMLElement
    expect(within(readyRow).getByText('Pronto')).toBeInTheDocument()

    const missingRow = screen.getByRole('row', { name: /Salário de junho/ })
    expect(within(missingRow).getByText('Sem categoria')).toBeInTheDocument()
    expect(within(missingRow).queryByText('Pronto')).not.toBeInTheDocument()

    const excludedRow = screen.getByRole('row', { name: /Tarifa mensal/ })
    expect(within(excludedRow).getByText('Excluído')).toBeInTheDocument()

    const filters = screen.getByRole('group', { name: 'Filtrar lançamentos por situação' })
    expect(within(filters).getByRole('button', { name: /1 pronto/ })).toBeInTheDocument()
    expect(within(filters).getByRole('button', { name: /1 sem categoria/ })).toBeInTheDocument()
    expect(within(filters).getByRole('button', { name: /1 excluído/ })).toBeInTheDocument()
    expect(within(filters).getByRole('button', { name: /3 lançamentos/ })).toBeInTheDocument()
  })

  it('filters the rows by the situation chip', async () => {
    stubApi([], BATCH)
    renderWithProviders(<ImportDetail batchId={1} onBack={() => undefined} />)
    await screen.findByRole('row', { name: /Padaria São João/ })

    const filters = screen.getByRole('group', { name: 'Filtrar lançamentos por situação' })
    await userEvent.click(within(filters).getByRole('button', { name: /1 sem categoria/ }))

    expect(screen.getByRole('row', { name: /Salário de junho/ })).toBeInTheDocument()
    expect(screen.queryByRole('row', { name: /Padaria São João/ })).not.toBeInTheDocument()
    expect(within(filters).getByRole('button', { name: /1 sem categoria/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
  })
})

/* ---------- the drop zone ---------- */

describe('Upload drop zone', () => {
  async function openDialog() {
    stubApi([NEEDS_MAPPING_ROW])
    renderWithProviders(<StatementImportsPage />)
    await userEvent.click((await screen.findAllByRole('button', { name: /Importar extrato/ }))[0])
    return screen.getByLabelText('Arquivo do extrato') as HTMLInputElement
  }

  it('keeps a real, labelled file input that takes focus from the keyboard', async () => {
    const input = await openDialog()

    expect(input.type).toBe('file')
    expect(screen.getByText(/Arraste o extrato aqui ou/)).toBeInTheDocument()
    expect(screen.getByText(/Formatos aceitos: CSV e OFX/)).toBeInTheDocument()
    expect(screen.getByText(/Tamanho máximo: 5 MB/)).toBeInTheDocument()

    // Tab from the account select lands on the real input, not on a div.
    screen.getByLabelText('Conta de destino').focus()
    await userEvent.tab()
    expect(input).toHaveFocus()
  })

  it('shows the chosen name and size and offers "Trocar arquivo"', async () => {
    const input = await openDialog()
    expect(screen.queryByRole('button', { name: 'Trocar arquivo' })).not.toBeInTheDocument()

    await userEvent.upload(input, new File(['x'.repeat(2048)], 'extrato-junho.ofx'))

    expect(await screen.findByText('extrato-junho.ofx')).toBeInTheDocument()
    expect(screen.getByText(/OFX · 2 KB/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Trocar arquivo' })).toBeInTheDocument()
  })

  it('takes a dropped file and marks the zone while dragging over it', async () => {
    const input = await openDialog()
    const zone = input.parentElement as HTMLElement
    const file = new File(['ofx'], 'arrastado.ofx')
    const dataTransfer = { types: ['Files'], files: [file] }

    fireEvent.dragEnter(zone, { dataTransfer })
    expect(zone).toHaveClass('is-dragging')
    expect(screen.getByText('Solte o arquivo para selecioná-lo')).toBeInTheDocument()

    fireEvent.drop(zone, { dataTransfer })
    await waitFor(() => expect(screen.getByText('arrastado.ofx')).toBeInTheDocument())
    expect(zone).not.toHaveClass('is-dragging')
  })

  it('refuses a dropped file of another format with the plain message', async () => {
    const input = await openDialog()
    const zone = input.parentElement as HTMLElement

    fireEvent.drop(zone, {
      dataTransfer: { types: ['Files'], files: [new File(['x'], 'planilha.xlsx')] },
    })

    expect(
      await screen.findByText('Envie um arquivo CSV ou OFX exportado pelo seu banco.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Enviar extrato' })).toBeDisabled()
  })
})

/* ---------- history ---------- */

describe('History states', () => {
  it('says "Mapeamento necessário" with a primary "Mapear colunas", never "0 de 0"', async () => {
    stubApi([NEEDS_MAPPING_ROW])
    renderWithProviders(<StatementImportsPage />)

    expect(await screen.findByText('planilha-do-banco.csv')).toBeInTheDocument()
    expect(screen.getByText('Mapeamento necessário')).toBeInTheDocument()
    const action = screen.getByRole('button', { name: /Mapear colunas/ })
    expect(action).toHaveClass('btn-primary')
    expect(screen.queryByText(/0 de 0/)).not.toBeInTheDocument()
  })

  it('shows the three-step guide while the history is short', async () => {
    stubApi([NEEDS_MAPPING_ROW])
    renderWithProviders(<StatementImportsPage />)

    await screen.findByText('planilha-do-banco.csv')
    expect(screen.getByRole('heading', { name: 'Como funciona' })).toBeInTheDocument()
    const guide = screen.getByRole('region', { name: 'Como funciona' })
    expect(within(guide).getAllByRole('listitem')).toHaveLength(3)
  })

  it('shows a real empty state with the one action when nothing was imported', async () => {
    stubApi([])
    renderWithProviders(<StatementImportsPage />)

    expect(await screen.findByText(/Nenhuma importação/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Como funciona' })).toBeInTheDocument()
    expect(screen.getAllByRole('button', { name: /Importar extrato/ }).length).toBeGreaterThan(0)
  })

  it('counts imported rows per import', async () => {
    stubApi([
      {
        ...NEEDS_MAPPING_ROW,
        id: 8,
        originalFilename: 'extrato-outubro.ofx',
        format: 'OFX',
        status: 'COMPLETED',
        totalRows: 4,
        importedCount: 4,
      },
    ])
    renderWithProviders(<StatementImportsPage />)

    expect(await screen.findByText('4 de 4 importados')).toBeInTheDocument()
  })
})
