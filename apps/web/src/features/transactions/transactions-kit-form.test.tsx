import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import DateField from '../../components/DateField'
import { isoToDateText } from '../../lib/dateText'
import { todayIso } from '../../lib/month'
import { ConnectionProvider } from '../../offline/connection'
import TransactionsPage from './TransactionsPage'
import type { Transaction } from './types'

/**
 * What changes state in the form and in the delete confirmation: the calendar,
 * a second send and a second confirmation.
 */

const CATEGORY = { id: 1, name: 'Alimentação', type: 'EXPENSE', active: true, isDefault: false }
const DETAIL = 'Recusa sintética do servidor.'
const ACCOUNT = { id: 7, name: 'Conta exemplo', currency: 'BRL', archived: false }

const ROW: Transaction = {
  id: 1,
  type: 'EXPENSE',
  amount: 40,
  currency: 'BRL',
  description: 'Padaria',
  date: todayIso(),
  category: { id: 1, name: 'Alimentação', type: 'EXPENSE' },
  account: null,
  paymentMethod: null,
  legacyCredit: false,
  financiallyActive: true,
  legacyConversionStatus: null,
  generatedCardPurchaseId: null,
  wishlistItemId: null,
  notes: null,
  version: 1,
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json' },
  })

/** Every write stays pending until the test says how the server answered. */
const writes: Array<{ method: string; body: unknown; answer: (response: Response) => Promise<void> }> = []
/** The one entry on the page. */
let listed: Transaction = ROW

beforeEach(() => {
  writes.length = 0
  listed = ROW
  document.cookie = 'XSRF-TOKEN=token'
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input).split('?')[0].replace(/^.*\/api/, '')
      const method = init?.method ?? 'GET'
      if (method !== 'GET') {
        return new Promise<Response>((resolve) => {
          writes.push({
            method,
            body: init?.body ? JSON.parse(String(init.body)) : undefined,
            answer: (response) => act(async () => resolve(response)),
          })
        })
      }
      if (path === '/settings') return json({ baseCurrency: 'BRL' })
      if (path === '/categories') return json([CATEGORY])
      if (path === '/accounts') return json([ACCOUNT])
      if (path === '/transactions') {
        return json({ content: [listed], page: 0, size: 20, totalElements: 1, totalPages: 1 })
      }
      return json([])
    }),
  )
})

afterEach(() => {
  vi.unstubAllGlobals()
})

async function openPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  render(
    <QueryClientProvider client={client}>
      <ConnectionProvider>
        <MemoryRouter>
          <TransactionsPage />
        </MemoryRouter>
      </ConnectionProvider>
    </QueryClientProvider>,
  )
  const user = userEvent.setup()
  await screen.findByText(listed.description)
  return user
}

async function openForm() {
  const user = await openPage()
  await user.click(screen.getByRole('button', { name: 'Nova transação' }))
  const dialog = screen.getByRole('dialog', { name: 'Nova transação' })
  const form = within(dialog)
  await form.findByRole('option', { name: 'Alimentação' })
  return { user, dialog, form }
}

async function openEdit() {
  const user = await openPage()
  await user.click(screen.getByRole('button', { name: `Ações de ${listed.description}` }))
  await user.click(screen.getByRole('menuitem', { name: 'Editar' }))
  const dialog = screen.getByRole('dialog', { name: 'Editar transação' })
  const form = within(dialog)
  await form.findByRole('option', { name: 'Alimentação' })
  return { user, dialog, form }
}

async function fill(user: ReturnType<typeof userEvent.setup>, form: ReturnType<typeof within>) {
  await user.type(form.getByLabelText('Valor (BRL)'), '12,34')
  await user.type(form.getByLabelText('Descrição'), 'Almoço')
  await user.selectOptions(form.getByLabelText('Categoria'), '1')
}

/** Chromium's Esc: the keydown and, unless refused, the dialog's `cancel`. */
function pressEscape(dialog: HTMLElement) {
  if (!fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })) return
  const cancel = new Event('cancel', { cancelable: true })
  fireEvent(dialog, cancel)
}

const calendarOf = () => screen.queryByRole('grid')

/** A month of day buttons makes each query by role slow in jsdom. */
const SLOW = { timeout: 20_000 }

describe('o calendário do formulário', SLOW, () => {
  it('abre dentro do diálogo; Esc fecha só ele, e o Esc seguinte pergunta antes de descartar', async () => {
    const { user, dialog, form } = await openForm()
    await fill(user, form)
    const opener = form.getByRole('button', { name: 'Abrir calendário' })

    await user.click(opener)
    const grid = await screen.findByRole('grid')
    // On the body it would sit behind the modal dialog, inert.
    expect(dialog).toContainElement(grid)
    expect(grid.closest('[data-kit]')).not.toBeNull()
    await waitFor(() => expect(grid).toContainElement(document.activeElement as HTMLElement))
    expect(within(grid.closest('[data-kit]') as HTMLElement).getByText('sáb')).toBeInTheDocument()
    // Nothing that takes the focus is hidden from a screen reader.
    await waitFor(() => expect(document.querySelectorAll('[tabindex="0"][aria-hidden="true"]')).toHaveLength(0))

    pressEscape(dialog)
    await waitFor(() => expect(calendarOf()).toBeNull())
    expect(screen.queryByRole('alertdialog')).toBeNull()
    await waitFor(() => expect(opener).toHaveFocus())

    pressEscape(dialog)
    const question = await screen.findByRole('alertdialog', { name: 'Descartar o que você preencheu?' })
    await user.click(within(question).getByRole('button', { name: 'Continuar preenchendo' }))

    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(form.getByLabelText('Valor (BRL)')).toHaveValue('12,34')
    expect(form.getByLabelText('Descrição')).toHaveValue('Almoço')
    expect(opener).toHaveFocus()
  })

  it('o dia escolhido é escrito como dd/mm/aaaa e enviado como o digitado', async () => {
    const { user, form } = await openForm()
    await fill(user, form)
    const field = form.getByLabelText('Data')
    await user.clear(field)
    await user.type(field, '12032026')

    await user.click(form.getByRole('button', { name: 'Abrir calendário' }))
    // The calendar shows the month of what is typed.
    const grid = await screen.findByRole('grid', { name: 'março 2026' })
    await user.click(within(grid).getByRole('button', { name: /\b9 de março de 2026/ }))

    await waitFor(() => expect(calendarOf()).toBeNull())
    expect(field).toHaveValue('09/03/2026')
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0].body).toMatchObject({ date: '2026-03-09' })
  })

  it('um dia escolhido depois de uma data ilegível tira o erro e é o enviado', async () => {
    const { user, form } = await openForm()
    await fill(user, form)
    const field = form.getByLabelText('Data')
    await user.clear(field)
    await user.type(field, '31022026')
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    expect(await form.findByText('Use uma data válida, como 09/12/2026.')).toBeInTheDocument()

    // With nothing readable written, the calendar opens on the current month.
    const day = new Date(new Date().getFullYear(), new Date().getMonth(), 10)
    await pick(user, form, day)
    expect(field).toHaveValue(written(day))
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))

    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0].body).toMatchObject({ date: todayIso(day) })
    expect(form.queryByText('Use uma data válida, como 09/12/2026.')).toBeNull()
  })

  it('escolher o dia já escolhido o mantém, e uma data inválida dá o mesmo erro de antes', async () => {
    const { user, form } = await openForm()
    await fill(user, form)
    const field = form.getByLabelText('Data')
    await user.clear(field)
    await user.type(field, '09032026')

    await user.click(form.getByRole('button', { name: 'Abrir calendário' }))
    await user.click(await screen.findByRole('button', { name: /\b9 de março de 2026/ }))
    await waitFor(() => expect(calendarOf()).toBeNull())
    expect(field).toHaveValue('09/03/2026')

    await user.clear(field)
    await user.type(field, '31022026')
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    expect(await form.findByText('Use uma data válida, como 09/12/2026.')).toBeInTheDocument()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(writes).toHaveLength(0)
  })
})

const OPENERS = { Nova: openForm, Editar: openEdit }
type Mode = keyof typeof OPENERS

type User = ReturnType<typeof userEvent.setup>
type Form = ReturnType<typeof within>

const QUESTION = { name: 'Descartar o que você preencheu?' }

/** The three ways a person leaves the form. */
const WAYS_OUT = {
  Escape: async (_user: User, _form: Form, dialog: HTMLElement) => pressEscape(dialog),
  Cancelar: (user: User, form: Form) => user.click(form.getByRole('button', { name: 'Cancelar' })),
  Fechar: (user: User, form: Form) => user.click(form.getByRole('button', { name: 'Fechar' })),
}

const today = new Date()
/** A day of this month that is not today: the 10th, or the 11th on the 10th. */
const otherDay = new Date(today.getFullYear(), today.getMonth(), today.getDate() === 10 ? 11 : 10)
const written = (day: Date) => isoToDateText(todayIso(day))

async function pick(user: User, form: Form, day: Date) {
  const opener = form.getByRole('button', { name: 'Abrir calendário' })
  await user.click(opener)
  const name = day.toLocaleDateString('pt-BR', { day: 'numeric', month: 'long', year: 'numeric' })
  await user.click(await screen.findByRole('button', { name: new RegExp(`\\b${name}`) }))
  await waitFor(() => expect(calendarOf()).toBeNull())
  await waitFor(() => expect(opener).toHaveFocus())
}

describe('o dia escolhido no calendário conta como preenchido', SLOW, () => {
  const cases = (Object.keys(OPENERS) as Mode[]).flatMap((mode) =>
    (Object.keys(WAYS_OUT) as Array<keyof typeof WAYS_OUT>).map((way) => [mode, way] as const),
  )

  it.each(cases)('%s: sair por %s pergunta, e continuar mantém o dia', async (mode, way) => {
    const { user, dialog, form } = await OPENERS[mode]()
    await pick(user, form, otherDay)

    await WAYS_OUT[way](user, form, dialog)
    const question = screen.getByRole('alertdialog', QUESTION)
    await user.click(within(question).getByRole('button', { name: 'Continuar preenchendo' }))

    expect(dialog).toBeInTheDocument()
    expect(form.getByLabelText('Data')).toHaveValue(written(otherDay))
  })

  it('pergunta também quando o dia é escolhido pelo teclado', async () => {
    const { user, dialog, form } = await openForm()
    const opener = form.getByRole('button', { name: 'Abrir calendário' })
    act(() => opener.focus())
    await user.keyboard('{Enter}')
    const grid = await screen.findByRole('grid')
    await waitFor(() => expect(grid).toContainElement(document.activeElement as HTMLElement))
    await user.keyboard('{ArrowRight}{Enter}')
    await waitFor(() => expect(calendarOf()).toBeNull())
    await waitFor(() => expect(opener).toHaveFocus())

    pressEscape(dialog)

    expect(screen.getByRole('alertdialog', QUESTION)).toBeInTheDocument()
  })

  it.each(Object.keys(OPENERS) as Mode[])('%s: o dia original de volta fecha sem perguntar', async (mode) => {
    const { user, dialog, form } = await OPENERS[mode]()
    await pick(user, form, otherDay)
    await pick(user, form, today)

    pressEscape(dialog)

    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(dialog).not.toBeInTheDocument()
  })

  it.each(Object.keys(OPENERS) as Mode[])('%s: escolher o dia que já estava não é preencher', async (mode) => {
    const { user, dialog, form } = await OPENERS[mode]()
    await pick(user, form, today)

    pressEscape(dialog)

    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(dialog).not.toBeInTheDocument()
  })

  it('avisa uma vez só, por um evento do próprio campo', async () => {
    const onChange = vi.fn()
    const native = vi.fn()
    const user = userEvent.setup()
    const { container } = render(<DateField aria-label="Data" value="2026-03-09" onChange={onChange} />)
    container.addEventListener('input', native)

    await user.click(screen.getByRole('button', { name: 'Abrir calendário' }))
    await user.click(await screen.findByRole('button', { name: /\b12 de março de 2026/ }))

    expect(onChange.mock.calls).toEqual([['2026-03-12', '12/03/2026']])
    expect(native).toHaveBeenCalledTimes(1)
    expect(native.mock.calls[0][0].target).toBe(screen.getByLabelText('Data'))
  })

  it.each(['digitado', 'escolhido'])('o dia %s é salvo com o mesmo pedido', async (how) => {
    const { user, form } = await openForm()
    await fill(user, form)
    const field = form.getByLabelText('Data')
    await user.clear(field)
    if (how === 'digitado') {
      await user.type(field, '09032026')
    } else {
      await user.type(field, '12032026')
      await pick(user, form, new Date(2026, 2, 9))
    }

    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    await waitFor(() => expect(writes).toHaveLength(1))

    expect(writes[0].body).toEqual({
      type: 'EXPENSE',
      amount: 12.34,
      currency: 'BRL',
      description: 'Almoço',
      date: '2026-03-09',
      categoryId: 1,
      accountId: null,
      paymentMethod: null,
      notes: null,
    })
  })

  it('não oferece dia anterior a 01/01/1900', async () => {
    const { user, form } = await openForm()
    const field = form.getByLabelText('Data')
    await user.clear(field)
    await user.type(field, '01011900')
    await user.click(form.getByRole('button', { name: 'Abrir calendário' }))
    const grid = await screen.findByRole('grid')
    const first = within(grid).getByRole('button', { name: /\b1 de janeiro de 1900/ })
    await waitFor(() => expect(first).toHaveFocus())

    expect(within(grid).queryByRole('button', { name: /de 1899/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Ir para o mês anterior' })).toHaveAttribute('aria-disabled', 'true')
    for (const key of ['{ArrowLeft}', '{ArrowUp}', '{Home}', '{PageUp}', '{Shift>}{PageUp}{/Shift}']) {
      await user.keyboard(key)
      expect(first).toHaveFocus()
    }
    await user.keyboard('{Enter}')
    expect(field).toHaveValue('01/01/1900')
  })
})

/**
 * Each control changed on its own, then the form left. The answers are those of
 * the form before the kit: a field asks, the two "Tipo" buttons do not.
 */
describe('o que cada controle conta como preenchido', SLOW, () => {
  const CONTROLS: Array<[Mode, string, (user: User, form: Form) => Promise<unknown>, boolean]> = [
    ['Nova', 'Valor', (user, form) => user.type(form.getByLabelText('Valor (BRL)'), '5'), true],
    ['Nova', 'Moeda', (user, form) => user.selectOptions(form.getByLabelText('Moeda'), 'USD'), true],
    ['Nova', 'Data digitada', (user, form) => user.clear(form.getByLabelText('Data')), true],
    ['Nova', 'Descrição', (user, form) => user.type(form.getByLabelText('Descrição'), 'a'), true],
    ['Nova', 'Categoria', (user, form) => user.selectOptions(form.getByLabelText('Categoria'), '1'), true],
    ['Nova', 'Conta', (user, form) => user.selectOptions(form.getByLabelText('Conta (opcional)'), '7'), true],
    ['Nova', 'Forma de pagamento', (user, form) => user.selectOptions(form.getByLabelText('Forma de pagamento (opcional)'), 'PIX'), true],
    ['Nova', 'Observações', (user, form) => user.type(form.getByLabelText('Observações (opcional)'), 'a'), true],
    ['Nova', 'Tipo', (user, form) => user.click(form.getByRole('button', { name: 'Receita' })), false],
    ['Editar', 'Tipo', (user, form) => user.click(form.getByRole('button', { name: 'Receita' })), false],
    [
      'Nova',
      'calendário só folheado',
      async (user, form) => {
        await user.click(form.getByRole('button', { name: 'Abrir calendário' }))
        await user.click(await screen.findByRole('button', { name: 'Ir para o próximo mês' }))
        await user.keyboard('{Escape}')
        await waitFor(() => expect(calendarOf()).toBeNull())
      },
      false,
    ],
  ]

  it.each(CONTROLS)('%s, só %s: pergunta ao sair conforme o controle', async (mode, _name, change, asks) => {
    const { user, dialog, form } = await OPENERS[mode]()
    await change(user, form)

    await WAYS_OUT.Cancelar(user, form)

    expect(screen.queryByRole('alertdialog', QUESTION) !== null).toBe(asks)
    expect(dialog.isConnected).toBe(asks)
  })
})

describe('o tipo pelo teclado', () => {
  const sides = (form: ReturnType<typeof within>) => ({
    group: form.getByRole('group', { name: 'Tipo' }),
    expense: form.getByRole('button', { name: 'Despesa' }),
    income: form.getByRole('button', { name: 'Receita' }),
    date: form.getByLabelText('Data'),
  })
  const pressed = (button: HTMLElement) => button.getAttribute('aria-pressed')

  /** Both sides are stops of their own, forwards and backwards. */
  async function walk(user: ReturnType<typeof userEvent.setup>, form: ReturnType<typeof within>) {
    const { group, expense, income, date } = sides(form)
    expect(group).toContainElement(expense)
    expect(group).toContainElement(income)
    act(() => expense.focus())
    await user.tab()
    expect(income).toHaveFocus()
    await user.tab()
    expect(date).toHaveFocus()
    await user.tab({ shift: true })
    expect(income).toHaveFocus()
    await user.tab({ shift: true })
    expect(expense).toHaveFocus()
  }

  it('dá uma parada de Tab a cada lado, e as setas não fazem nada', async () => {
    const { user, form } = await openForm()
    const { expense, income } = sides(form)
    await walk(user, form)

    for (const side of [expense, income]) {
      act(() => side.focus())
      for (const key of ['{ArrowRight}', '{ArrowLeft}', '{ArrowDown}', '{ArrowUp}', '{Home}', '{End}']) {
        await user.keyboard(key)
        expect(side).toHaveFocus()
      }
    }
    expect([pressed(expense), pressed(income)]).toEqual(['true', 'false'])
  })

  it('escolhe com Espaço ou Enter, e o lado escolhido continua escolhido', async () => {
    const { user, form } = await openForm()
    const { expense, income } = sides(form)

    act(() => income.focus())
    await user.keyboard(' ')
    expect([pressed(expense), pressed(income)]).toEqual(['false', 'true'])
    await user.keyboard('{Enter}')
    expect(pressed(income)).toBe('true')

    act(() => expense.focus())
    await user.keyboard('{Enter}')
    expect([pressed(expense), pressed(income)]).toEqual(['true', 'false'])
    await user.keyboard(' ')
    expect(pressed(expense)).toBe('true')
  })

  it('limpa a categoria a cada escolha, mesmo do lado já escolhido', async () => {
    const { user, form } = await openForm()
    const category = form.getByLabelText('Categoria')
    await user.selectOptions(category, '1')

    act(() => sides(form).expense.focus())
    await user.keyboard('{Enter}')

    expect(category).toHaveValue('')
  })

  it('vale o mesmo ao editar uma receita', async () => {
    listed = { ...ROW, type: 'INCOME', description: 'Salário', category: { id: 2, name: 'Trabalho', type: 'INCOME' } }
    const user = await openPage()
    await user.click(screen.getByRole('button', { name: 'Ações de Salário' }))
    await user.click(screen.getByRole('menuitem', { name: 'Editar' }))
    const form = within(screen.getByRole('dialog', { name: 'Editar transação' }))
    const { expense, income } = sides(form)

    expect([pressed(expense), pressed(income)]).toEqual(['false', 'true'])
    await walk(user, form)
    act(() => income.focus())
    await user.keyboard(' ')
    expect([pressed(expense), pressed(income)]).toEqual(['false', 'true'])
    act(() => expense.focus())
    await user.keyboard(' ')
    expect([pressed(expense), pressed(income)]).toEqual(['true', 'false'])
  })
})

describe('o rodapé do formulário', () => {
  it('tem 16px de espaço em volta e uma régua em cima', async () => {
    const { dialog } = await openForm()
    const footer = dialog.querySelector('[data-slot="dialog-footer"]') as HTMLElement

    // The kit's spacing step is 4px: p-4 is 16px.
    expect(footer).toHaveClass('p-4', 'border-t', 'border-border')
    // Nothing on it takes a side of the padding, or the rule, back.
    expect(footer.className).not.toMatch(/(^|[\s:])(p[xytblrse]?-(?!4(\s|$))|border-(0|t-0|y-0|none|transparent))/)
  })
})

describe('um envio sem resposta', () => {
  it('prende os botões, e um segundo envio não manda nada', async () => {
    const { user, form } = await openForm()
    await fill(user, form)
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    const send = await form.findByRole('button', { name: 'Salvando…' })

    expect(send).toBeDisabled()
    expect(send).toHaveAttribute('type', 'submit')
    expect(form.getByRole('button', { name: 'Cancelar' })).toBeDisabled()
    expect(form.getByRole('button', { name: 'Fechar' })).toBeDisabled()
    await user.click(send)
    await user.type(form.getByLabelText('Descrição'), '{Enter}')

    expect(writes).toHaveLength(1)
  })
})

describe('o que o formulário mantém', SLOW, () => {
  it('passar de BRL para JPY com centavos digitados dá o erro da moeda, sem enviar nem mudar o texto', async () => {
    const { user, form } = await openForm()
    await fill(user, form)
    await user.selectOptions(form.getByLabelText('Moeda'), 'JPY')
    expect(form.getByLabelText('Valor (JPY)')).toHaveValue('12,34')

    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))

    const amount = form.getByLabelText('Valor (JPY)')
    expect(amount).toHaveAccessibleDescription('O iene não tem centavos: informe um valor inteiro.')
    expect(amount).toHaveAttribute('aria-invalid', 'true')
    expect(writes).toHaveLength(0)
  })

  it('um salvamento recusado deixa o texto digitado como estava', async () => {
    const { user, form } = await openForm()
    await fill(user, form)
    await user.clear(form.getByLabelText('Data'))
    await user.type(form.getByLabelText('Data'), '5/3/2026')
    await user.click(form.getByRole('button', { name: 'Adicionar transação' }))
    await waitFor(() => expect(writes).toHaveLength(1))
    expect(writes[0].body).toMatchObject({ amount: 12.34, date: '2026-03-05' })

    await writes[0].answer(json({ title: 'Conflito', status: 409, detail: DETAIL }, 409))

    expect(await form.findByRole('alert')).toHaveTextContent(DETAIL)
    expect(form.getByLabelText('Valor (BRL)')).toHaveValue('12,34')
    expect(form.getByLabelText('Data')).toHaveValue('05/03/2026')
    expect(form.getByLabelText('Descrição')).toHaveValue('Almoço')
  })
})

describe('excluir confirmado duas vezes', () => {
  it('manda um pedido só; recusado, o diálogo fica com o motivo', async () => {
    const { user, form } = await openForm()
    await user.click(form.getByRole('button', { name: 'Cancelar' }))
    await user.click(screen.getByRole('button', { name: 'Ações de Padaria' }))
    await user.click(screen.getByRole('menuitem', { name: 'Excluir' }))
    const confirmation = screen.getByRole('dialog', { name: 'Excluir transação' })

    await user.dblClick(within(confirmation).getByRole('button', { name: 'Excluir' }))

    expect(writes.map((write) => write.method)).toEqual(['DELETE'])
    await writes[0].answer(json({ title: 'Conflito', status: 409, detail: DETAIL }, 409))
    expect(await within(confirmation).findByRole('alert')).toHaveTextContent(DETAIL)
    expect(screen.getByRole('dialog', { name: 'Excluir transação' })).toBe(confirmation)
  })
})
