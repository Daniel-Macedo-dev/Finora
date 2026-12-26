import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, render, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router-dom'
import { screen, within } from '../../test/screen'
import LegacyConversionsPage from './LegacyConversionsPage'
import type { ConversionInventoryItem, ConvertRequest, PreviewRequest } from './types'

/*
 * The conversion saves the date the screen sends with the amount the database
 * holds, so the screen is where a change of the record has to show.
 */

const ITEM: ConversionInventoryItem = {
  transactionId: 101,
  description: 'Compra antiga',
  amount: 100,
  currency: 'BRL',
  date: '2025-11-05',
  category: { id: 1, name: 'Compras' },
  accountName: null,
  state: 'ELIGIBLE',
  stateReasonCode: null,
  stateMessage: null,
  conversionId: null,
  generatedCardPurchaseId: null,
  cardId: null,
}

const SECOND: ConversionInventoryItem = {
  ...ITEM,
  transactionId: 102,
  description: 'Geladeira antiga',
  amount: 900,
}

const CHANGED = { amount: 500, date: '2025-11-20' }

const CHANGED_SENTENCE = /A transação mudou/
const RECALCULATE_SENTENCE = /mudaram durante o cálculo/

function card(id: number, name: string) {
  return {
    id,
    name,
    archived: false,
    currency: 'BRL',
    limit: { currency: 'BRL', creditLimit: 10000, usedLimit: 0, availableLimit: 10000, utilizationPercent: 0 },
  }
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** The card closes on the 10th: a later day falls on the next month's invoice. */
function invoiceMonth(date: string) {
  const [year, month, day] = date.split('-').map(Number)
  const shifted = new Date(Date.UTC(year, month - 1 + (day > 10 ? 1 : 0), 1))
  return shifted.toISOString().slice(0, 7)
}

/** A server whose records can change under the screen, and whose previews can be held. */
function server(...initial: ConversionInventoryItem[]) {
  const records = new Map(initial.map((item) => [item.transactionId, { ...item }]))
  const previews: PreviewRequest[] = []
  const batches: ConvertRequest[][] = []
  const conversions: ConvertRequest[] = []
  const state = {
    gate: null as Promise<void> | null,
    previewError: null as string | null,
    failBatches: 0,
  }

  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = (init?.method ?? 'GET').toUpperCase()
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined

      if (method === 'POST' && url.endsWith('/legacy-conversions/preview')) {
        const request = body as PreviewRequest
        previews.push(request)
        const record = records.get(request.transactionId)!
        const error = state.previewError
        await state.gate
        if (error) return json({ detail: error }, 422)
        const month = invoiceMonth(request.effectivePurchaseDate)
        return json({
          source: { ...record, affectsAccountBalance: false },
          card: { cardId: request.cardId, name: 'Cartão Roxo', currency: 'BRL' },
          currency: 'BRL',
          totalAmount: record.amount,
          installmentCount: request.installmentCount,
          firstInvoiceMonth: month,
          installments: [],
          limit: { creditLimit: 10000, availableBefore: 10000, availableAfter: 9000, sufficient: true, currency: 'BRL' },
          monthlyExpenseShift: [],
          cashFlow: { explanation: 'Caixa.' },
          forecastExplanation: 'Previsão.',
          warnings: [],
          blockers: [],
          convertible: true,
        })
      }
      if (method === 'POST' && url.endsWith('/legacy-conversions/batch')) {
        const items = (body as { items: ConvertRequest[] }).items
        batches.push(items)
        const failed = state.failBatches-- > 0
        return json({
          results: items.map((item) => ({
            transactionId: item.transactionId,
            status: failed ? 'FAILED' : 'SUCCESS',
            message: failed ? 'Falha passageira.' : null,
          })),
        })
      }
      if (method === 'POST' && url.endsWith('/legacy-conversions')) {
        conversions.push(body as ConvertRequest)
        return json({ detail: 'Recusada pelo teste.' }, 422)
      }
      if (url.includes('/legacy-conversions?')) {
        const content = [...records.values()].map((record) => ({ ...record }))
        return json({
          summary: { eligibleCount: content.length, convertedCount: 0, reversedCount: 0, pendingAmount: 0 },
          page: { content, page: 0, size: 20, totalElements: content.length, totalPages: 1 },
        })
      }
      if (url.includes('/credit-cards')) return json([card(20, 'Cartão Roxo'), card(30, 'Cartão Azul')])
      return json([])
    }),
  )

  return {
    state,
    previews,
    batches,
    conversions,
    change(id: number, changes: Partial<ConversionInventoryItem>) {
      Object.assign(records.get(id)!, changes)
    },
    /** Holds every preview answer until the returned function runs. */
    hold() {
      let open = () => {}
      state.gate = new Promise<void>((resolve) => (open = resolve))
      return async () => {
        state.gate = null
        await act(async () => {
          open()
          await new Promise((resolve) => setTimeout(resolve, 20))
        })
      }
    },
  }
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <LegacyConversionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

const refresh = (client: QueryClient) =>
  act(async () => {
    await client.refetchQueries({ queryKey: ['legacy-conversions'] })
    await new Promise((resolve) => setTimeout(resolve, 20))
  })

const click = (name: string | RegExp) => userEvent.click(screen.getByRole('button', { name }))

async function tick(...items: ConversionInventoryItem[]) {
  for (const item of items) {
    await userEvent.click(await screen.findByLabelText(`Selecionar ${item.description}`))
  }
}

async function openDialog() {
  await click(/Converter selecionadas/)
  await screen.findAllByRole('option', { name: /Cartão Azul/ })
}

function row(item: ConversionInventoryItem) {
  const dialog = screen.getByRole('dialog')
  return within(dialog).getByText(item.description).closest('li') as HTMLElement
}

const field = (item: ConversionInventoryItem, label: string) =>
  within(row(item)).getByLabelText(label) as HTMLInputElement

async function type(input: HTMLElement, text: string) {
  await userEvent.clear(input)
  await userEvent.type(input, text)
}

const pickCard = (item: ConversionInventoryItem, id = '20') =>
  userEvent.selectOptions(field(item, 'Cartão'), id)

const convertButton = () => screen.getByRole('button', { name: /^Converter \d+ transaç/ })

async function calculate() {
  await click('Calcular faturas')
  await screen.findByRole('button', { name: 'Calcular faturas' })
}

async function convert() {
  await waitFor(() => expect(convertButton()).toBeEnabled())
  await userEvent.click(convertButton())
}

function expectShown(item: ConversionInventoryItem, value: string, date: string) {
  expect(row(item)).toHaveTextContent(new RegExp(`R\\$\\s*${value}`))
  expect(row(item)).toHaveTextContent(date)
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('batch conversion of a record that changed', () => {
  it('shows and saves what the record holds when the list refreshed after the tick', async () => {
    const api = server(ITEM)
    const client = mount()
    await tick(ITEM)

    api.change(101, CHANGED)
    await refresh(client)
    await openDialog()
    await pickCard(ITEM)
    await calculate()

    expectShown(ITEM, '500,00', '20/11/2025')
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))
    expect(api.batches[0]).toEqual([
      { transactionId: 101, cardId: 20, effectivePurchaseDate: '2025-11-20', installmentCount: 1, firstInvoiceMonth: '2025-12' },
    ])
  })

  it('follows the preview when the record changed after the dialog opened', async () => {
    const api = server(ITEM)
    mount()
    await tick(ITEM)
    await openDialog()
    await pickCard(ITEM)

    api.change(101, CHANGED)
    await calculate()

    expectShown(ITEM, '500,00', '20/11/2025')
    expect(field(ITEM, 'Data efetiva').value).toBe('20/11/2025')
    expect(row(ITEM)).toHaveTextContent(CHANGED_SENTENCE)
    expect(row(ITEM)).toHaveTextContent(/Primeira fatura: dezembro de 2025/i)
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))
    expect(api.batches[0][0]).toMatchObject({
      effectivePurchaseDate: '2025-11-20',
      firstInvoiceMonth: '2025-12',
    })
  })

  it('keeps the date the person typed and calculates the invoice for it', async () => {
    const api = server(ITEM)
    mount()
    await tick(ITEM)
    await openDialog()
    await pickCard(ITEM)
    await type(field(ITEM, 'Data efetiva'), '08/11/2025')

    api.change(101, CHANGED)
    await calculate()

    expectShown(ITEM, '500,00', '20/11/2025')
    expect(field(ITEM, 'Data efetiva').value).toBe('08/11/2025')
    expect(row(ITEM)).toHaveTextContent(CHANGED_SENTENCE)
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))
    expect(api.batches[0][0]).toMatchObject({
      effectivePurchaseDate: '2025-11-08',
      firstInvoiceMonth: '2025-11',
    })
    expect(api.previews).toHaveLength(1)
  })

  it('retries a failed row with the values shown', async () => {
    const api = server(ITEM)
    api.state.failBatches = 1
    mount()
    await tick(ITEM)
    await openDialog()
    await pickCard(ITEM)
    api.change(101, CHANGED)
    await calculate()
    await convert()

    await userEvent.click(await screen.findByRole('button', { name: 'Tentar novamente 1 falha' }))

    await waitFor(() => expect(api.batches).toHaveLength(2))
    const shown = { effectivePurchaseDate: '2025-11-20', firstInvoiceMonth: '2025-12' }
    expect(api.batches[0][0]).toMatchObject(shown)
    expect(api.batches[1]).toEqual(api.batches[0])
  })
})

describe('batch conversion while a calculation is running', () => {
  it.each([
    {
      name: 'installments',
      edit: () => type(field(ITEM, 'Parcelas'), '3'),
      label: 'Parcelas',
      typed: '3',
      sent: { installmentCount: 3 },
    },
    {
      name: 'card',
      edit: () => pickCard(ITEM, '30'),
      label: 'Cartão',
      typed: '30',
      sent: { cardId: 30 },
    },
    {
      name: 'date',
      edit: () => type(field(ITEM, 'Data efetiva'), '15/11/2025'),
      label: 'Data efetiva',
      typed: '15/11/2025',
      sent: { effectivePurchaseDate: '2025-11-15', firstInvoiceMonth: '2025-12' },
    },
  ])('keeps the $name changed meanwhile and asks to calculate again', async (change) => {
    const api = server(ITEM)
    mount()
    await tick(ITEM)
    await openDialog()
    await pickCard(ITEM)
    const answer = api.hold()
    await click('Calcular faturas')

    await change.edit()
    await answer()

    expect(field(ITEM, change.label).value).toBe(change.typed)
    expect(row(ITEM)).toHaveTextContent(RECALCULATE_SENTENCE)
    expect(row(ITEM)).not.toHaveTextContent(/Primeira fatura/)
    expect(convertButton()).toBeDisabled()

    await calculate()
    expect(row(ITEM)).not.toHaveTextContent(RECALCULATE_SENTENCE)
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))
    expect(api.batches[0][0]).toMatchObject(change.sent)
  })

  it('keeps the result of the row that did not change', async () => {
    const api = server(ITEM, SECOND)
    mount()
    await tick(ITEM, SECOND)
    await openDialog()
    await pickCard(ITEM)
    await pickCard(SECOND)
    const answer = api.hold()
    await click('Calcular faturas')

    await type(field(ITEM, 'Parcelas'), '3')
    await answer()

    expect(field(ITEM, 'Parcelas').value).toBe('3')
    expect(row(ITEM)).toHaveTextContent(RECALCULATE_SENTENCE)
    expect(row(SECOND)).toHaveTextContent(/Primeira fatura: novembro de 2025/i)
    expect(row(SECOND)).not.toHaveTextContent(RECALCULATE_SENTENCE)

    await calculate()
    expect(api.previews.map((request) => request.transactionId)).toEqual([101, 102, 101])
  })

  it('discards an error that arrives after the row changed', async () => {
    const api = server(ITEM)
    mount()
    await tick(ITEM)
    await openDialog()
    await pickCard(ITEM)
    api.state.previewError = 'Recusa antiga.'
    const answer = api.hold()
    await click('Calcular faturas')

    await type(field(ITEM, 'Parcelas'), '3')
    await answer()

    expect(row(ITEM)).not.toHaveTextContent('Recusa antiga.')
    expect(row(ITEM)).toHaveTextContent(RECALCULATE_SENTENCE)
  })
})

describe('batch conversion of a record that did not change', () => {
  it('sends the same requests as before and says nothing new', async () => {
    const api = server(ITEM, SECOND)
    const client = mount()
    await tick(ITEM, SECOND)
    await refresh(client)
    await openDialog()
    await pickCard(ITEM)
    await pickCard(SECOND)
    await calculate()

    expect(row(ITEM)).not.toHaveTextContent(CHANGED_SENTENCE)
    expect(row(ITEM)).not.toHaveTextContent(RECALCULATE_SENTENCE)
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))

    const request = { cardId: 20, effectivePurchaseDate: '2025-11-05', installmentCount: 1 }
    expect(api.previews).toEqual([
      { transactionId: 101, ...request },
      { transactionId: 102, ...request },
    ])
    expect(api.batches).toEqual([
      [
        { transactionId: 101, ...request, firstInvoiceMonth: '2025-11' },
        { transactionId: 102, ...request, firstInvoiceMonth: '2025-11' },
      ],
    ])
  })
})

describe('a ticked record that can no longer be converted', () => {
  const blocked = { state: 'BLOCKED', stateMessage: 'Já não é crédito legado.' } as const

  it('leaves the selection when the list refreshes', async () => {
    const api = server(ITEM, SECOND)
    const client = mount()
    await tick(ITEM, SECOND)

    api.change(101, blocked)
    await refresh(client)

    expect(screen.getByText('1 transação selecionada')).toBeInTheDocument()
    await openDialog()
    expect(within(screen.getByRole('dialog')).queryByText(ITEM.description)).not.toBeInTheDocument()
  })

  it('is refused with its reason in the open dialog and never sent', async () => {
    const api = server(ITEM, SECOND)
    const client = mount()
    await tick(ITEM, SECOND)
    await openDialog()
    await pickCard(ITEM)
    await pickCard(SECOND)
    await calculate()

    api.change(101, blocked)
    await refresh(client)

    expect(row(ITEM)).toHaveTextContent('Já não é crédito legado.')
    await convert()
    await waitFor(() => expect(api.batches).toHaveLength(1))
    expect(api.batches[0].map((item) => item.transactionId)).toEqual([102])
  })
})

describe('single conversion of a record that changed', () => {
  async function openWizard() {
    await userEvent.click(await screen.findByRole('button', { name: 'Converter' }))
    await screen.findByText('Valor histórico')
    await click('Avançar')
    await userEvent.selectOptions(await screen.findByLabelText('Cartão que receberá a compra'), '20')
  }

  async function confirm() {
    for (let step = 2; step < 4; step += 1) {
      await waitFor(() => expect(screen.getByRole('button', { name: 'Avançar' })).toBeEnabled())
      await click('Avançar')
    }
    await click('Confirmar e criar compra real no cartão')
  }

  it('saves the date the preview reports, with its invoice', async () => {
    const api = server(ITEM)
    mount()
    await openWizard()
    api.change(101, CHANGED)
    await click('Avançar')

    await screen.findByText(CHANGED_SENTENCE)
    await confirm()

    await waitFor(() => expect(api.conversions).toHaveLength(1))
    expect(api.conversions[0]).toMatchObject({
      effectivePurchaseDate: '2025-11-20',
      firstInvoiceMonth: '2025-12',
    })
    expect(screen.getByText('Data efetiva').closest('div')).toHaveTextContent('20/11/2025')
    expect(screen.getByText('Valor total').closest('div')).toHaveTextContent(/R\$\s*500,00/)
  })

  it('keeps the date the person typed', async () => {
    const api = server(ITEM)
    mount()
    await openWizard()
    await type(screen.getByLabelText('Data efetiva da compra'), '08/11/2025')
    api.change(101, CHANGED)
    await click('Avançar')

    await screen.findByText(CHANGED_SENTENCE)
    await confirm()

    await waitFor(() => expect(api.conversions).toHaveLength(1))
    expect(api.conversions[0]).toMatchObject({
      effectivePurchaseDate: '2025-11-08',
      firstInvoiceMonth: '2025-11',
    })
    expect(api.previews).toHaveLength(1)
  })

  it('goes back to be calculated again when the list brings another record', async () => {
    const api = server(ITEM)
    const client = mount()
    await openWizard()
    await click('Avançar')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Avançar' })).toBeEnabled())

    api.change(101, CHANGED)
    await refresh(client)

    expect(screen.getByText(CHANGED_SENTENCE)).toBeInTheDocument()
    expect((screen.getByLabelText('Data efetiva da compra') as HTMLInputElement).value).toBe(
      '20/11/2025',
    )
    await click('Avançar')
    await confirm()
    await waitFor(() => expect(api.conversions).toHaveLength(1))
    expect(api.conversions[0]).toMatchObject({
      effectivePurchaseDate: '2025-11-20',
      firstInvoiceMonth: '2025-12',
    })
  })
})
