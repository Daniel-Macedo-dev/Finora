import { expect, test, type Locator, type Page } from '@playwright/test'
import { pageGet, pagePost, registerViaUi } from './helpers.ts'

/**
 * One ordinary month, created through the public API, read back on every screen
 * that shows it. The expected figures are worked out by hand from the written
 * rules; the test never adds up what the screen or the API returned.
 */

// The API's day and the browser's must be the same one.
test.use({ timezoneId: 'UTC' })

// 2.000 opening + 4.100 - 2.480 - 310 card paid + 5.200 - 1.450; nothing future or unrecorded.
const BALANCE = 'R$ 7.060,00'
const OPENING = 'R$ 2.000,00'
// 7.060 - 175 late - 230 due today + 620 due today.
const TODAY_CLOSE = 'R$ 7.275,00'
// 7.275 - 380: on the last day the card invoice is due too.
const TODAY_CLOSE_LAST_DAY = 'R$ 6.895,00'
// 7.060 + 620 in - (175 + 230 + 870) out - 380 invoice; also the lowest, on the 1st of next month.
const FORECAST_END = 'R$ 6.025,00'
// The recurring income, 620.
const INCOMING = 'R$ 620,00'
// Account outflows: 175 + 230 + 870.
const OUTFLOWS = 'R$ 1.275,00'
// The late bill.
const LATE = 'R$ 175,00'
// The bill due today.
const DUE = 'R$ 230,00'
// The one card purchase of this month.
const CARD = 'R$ 380,00'
// 3.000 limit - 380 used.
const CARD_FREE = 'R$ 2.620,00'
// 900 budget - 380 spent.
const BUDGET_LEFT = 'R$ 520,00'
// 5.200 income - (1.450 + 380) expense.
const MONTH_RESULT = 'R$ 3.370,00'
// 7.060 - 6.600.
const CASH_AFTER = 'R$ 460,00'
// Previous month income.
const AVERAGE_INCOME = 'R$ 4.100,00'
// 4.100 - (2.480 + 310).
const AVERAGE_SURPLUS = 'R$ 1.310,00'
// 6.600 - (7.060 - 870 recorded ahead).
const MISSING_CASH = 'R$ 410,00'

const DAY = 86_400_000
const MONTHS = [
  'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
]

const addDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10)
/** dd/mm */
const short = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`
/** dd/mm/aaaa */
const long = (iso: string) => `${short(iso)}/${iso.slice(0, 4)}`

async function created(page: Page, path: string, data: unknown) {
  const response = await pagePost(page, path, data)
  expect(response.ok(), await response.text()).toBeTruthy()
  return response.json()
}

async function read<T>(page: Page, path: string): Promise<T> {
  const response = await pageGet(page, path)
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()) as T
}

const apiToday = async (page: Page) => (await read<{ from: string }>(page, '/forecast?days=30')).from

/** The list item that has the heading of that name. */
const itemHeaded = (page: Page, name: string) =>
  page.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) })

/** The value of a definition list entry, by its exact term. */
const definition = (page: Page, scope: Locator, term: string) =>
  scope
    .locator('dl > div')
    .filter({ has: page.getByRole('term').filter({ hasText: new RegExp(`^${term}$`) }) })
    .getByRole('definition')

test('one ordinary month shows the same hand-worked figures on every screen', async ({ page }) => {
  test.setTimeout(300_000)

  // Too close to midnight UTC the data would be created on one day and read on another.
  const untilMidnight = DAY - (Date.now() % DAY)
  if (untilMidnight < 3 * 60_000) await page.waitForTimeout(untilMidnight + 5_000)

  await registerViaUi(page)

  const today = await apiToday(page)
  const browserDay = await page.evaluate(() => {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  })
  expect(today, "the API's `from` equals the browser's date (run the API in UTC)").toBe(browserDay)

  const first = `${today.slice(0, 7)}-01`
  // 31 days after the 1st is always inside the next month.
  const next1 = `${addDays(first, 31).slice(0, 7)}-01`
  const last = addDays(next1, -1)
  const prevLast = addDays(first, -1)
  const prevFirst = `${prevLast.slice(0, 7)}-01`
  const late = addDays(today, -10)
  const isLastDay = today === last
  // On the 1st of a 31-day month the next month is past the 30 days of the Extrato.
  const next1BeyondSpan = next1 > addDays(today, 30)
  const monthName = MONTHS[Number(today.slice(5, 7)) - 1]
  const previousMonthName = MONTHS[Number(prevLast.slice(5, 7)) - 1]

  let cardId = 0
  let invoiceId = 0
  let wishId = 0

  await test.step('data', async () => {
    type Category = { id: number; name: string }
    const expense = await read<Category[]>(page, '/categories?type=EXPENSE')
    const income = await read<Category[]>(page, '/categories?type=INCOME')
    const category = (list: Category[], name: string) => {
      const found = list.find((entry) => entry.name === name)
      expect(found, `default category ${name}`).toBeDefined()
      return found!.id
    }

    const accountId = (await created(page, '/accounts', {
      name: 'Conta Corrente', type: 'CHECKING', openingBalance: 2000, currency: 'BRL',
    })).id as number
    const entry = (type: 'INCOME' | 'EXPENSE', description: string, amount: number, date: string, categoryId: number) =>
      created(page, '/transactions', { type, amount, description, date, categoryId, accountId })

    await entry('INCOME', 'Salário anterior', 4100, prevLast, category(income, 'Salário'))
    await entry('EXPENSE', 'Mercado anterior', 2480, prevLast, category(expense, 'Alimentação'))

    cardId = (await created(page, '/credit-cards', {
      name: 'Cartão Azul', brand: 'VISA', creditLimit: 3000, closingDay: 1, dueDay: 31,
      currency: 'BRL', defaultPaymentAccountId: accountId,
    })).id as number
    const purchase = (description: string, categoryName: string, purchaseDate: string, totalAmount: number) =>
      created(page, `/credit-cards/${cardId}/purchases`, {
        description, categoryId: category(expense, categoryName), purchaseDate, totalAmount, installmentCount: 1,
      })

    await purchase('Passagem anterior', 'Transporte', prevFirst, 310)
    type Invoice = { id: number; referenceMonth: string }
    const invoiceOf = async (month: string) => {
      const invoices = await read<Invoice[]>(page, `/credit-cards/${cardId}/invoices`)
      const found = invoices.find((invoice) => invoice.referenceMonth === month)
      expect(found, `invoice of ${month}`).toBeDefined()
      return found!.id
    }
    await created(page, `/credit-cards/${cardId}/invoices/${await invoiceOf(prevLast.slice(0, 7))}/payments`, {
      accountId, amount: 310, paidOn: prevLast,
    })

    await entry('INCOME', 'Salário do mês', 5200, first, category(income, 'Salário'))
    await entry('EXPENSE', 'Aluguel', 1450, first, category(expense, 'Moradia'))
    await purchase('Mercado no cartão', 'Alimentação', first, 380)
    invoiceId = await invoiceOf(today.slice(0, 7))

    const recurring = (description: string, amount: number, date: string, categoryId: number) =>
      created(page, '/commitments', {
        description, amount, categoryId, cadence: 'MONTHLY', dueDay: Number(date.slice(8, 10)),
        startDate: date, endDate: date, targetKind: 'ACCOUNT_TRANSACTION', accountId, executionMode: 'MANUAL',
      })
    await recurring('Internet', 230, today, category(expense, 'Moradia'))
    await recurring('Energia', 175, late, category(expense, 'Moradia'))
    await recurring('Vaga alugada', 620, today, category(income, 'Outros'))
    await entry('EXPENSE', 'Seguro', 870, next1, category(expense, 'Saúde'))

    await created(page, '/budgets', {
      month: today.slice(0, 7), categoryId: category(expense, 'Alimentação'), limitAmount: 900,
    })
    wishId = (await created(page, '/wishlist', { name: 'Notebook', priority: 'MEDIUM', currency: 'BRL' })).id as number
    await created(page, `/wishlist/${wishId}/options`, { merchant: 'Loja Exemplo', kind: 'CASH', basePrice: 6600 })
  })

  await test.step('Extrato', async () => {
    await page.goto('/dashboard')
    const heading = page.getByRole('heading', { level: 1 })
    await expect(heading, 'E1').toContainText(`Você tem ${BALANCE}`)
    await expect
      .soft(page.getByText(/(Com o que está previsto para hoje|Pagando as contas em aberto), ficam/), 'E2')
      .toContainText(`ficam ${isLastDay ? TODAY_CLOSE_LAST_DAY : TODAY_CLOSE}`)
    await expect
      .soft(page.getByRole('region', { name: 'Esperando a sua resposta' }), 'E3')
      .toContainText(`1 atrasada listada · ${LATE}`)
    if (!next1BeyondSpan) {
      const lowest = page.getByText(/^Menor saldo:/)
      await expect.soft(lowest, 'E4').toContainText(`Menor saldo: ${FORECAST_END} em`)
      await expect.soft(lowest, 'E5').toContainText(`em ${short(next1)}`)
    }
    await expect.soft(heading, 'E6').toContainText(`Cobre o previsto até ${short(addDays(today, 30))}.`)
    await expect.soft(page.getByRole('button', { name: 'provisório' }), 'E7').toHaveCount(0)
  })

  await test.step('Resumo do mês', async () => {
    await page.goto('/month-summary')
    const result = page.getByRole('region', { name: 'Resultado do mês' })
    const monthTitle = monthName.charAt(0).toUpperCase() + monthName.slice(1)
    await expect(result, 'M1').toContainText(`${monthTitle} até hoje: sobrou ${MONTH_RESULT}`)
    // -34,4%: (1.830 - 2.790) / 2.790.
    await expect.soft(result, 'M2').toContainText(`despesas -34,4% sobre ${previousMonthName}`)
    // 64,8%: 3.370 / 5.200.
    await expect.soft(result, 'M3').toContainText('guardou 64,8%')

    const table = page.getByRole('table', {
      name: `Entradas, saídas, sobra e categorias nos seis meses até ${monthName} de ${today.slice(0, 4)}, em BRL`,
    })
    const cells = (row: string) =>
      table
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name: row, exact: true }) })
        .getByRole('cell')
    /** The text of a cell: an amount, or the words said for the dash. */
    const amount = (figure: string) => new RegExp(`^R\\$\\s${figure.replace('.', '\\.')}$`)
    const nothing = /^—Sem lançamento$/

    for (const [row, previous, current] of [
      // 4.100 and 5.200 in; 2.480 + 310 and 1.450 + 380 out; the differences.
      ['Entrou', '4.100,00', '5.200,00'],
      ['Saiu', '2.790,00', '1.830,00'],
      ['Sobrou', '1.310,00', '3.370,00'],
    ]) {
      await expect.soft(cells(row).nth(5), `M4 ${row}`).toHaveText(amount(current))
      await expect.soft(cells(row).nth(4), `M5 ${row}`).toHaveText(amount(previous))
      for (let column = 0; column < 4; column++) {
        await expect.soft(cells(row).nth(column), `M6 ${row}, column ${column + 1}`).toHaveText(nothing)
      }
    }

    // One entry per category and month, except the empty sides.
    for (const [id, row, previous, current] of [
      ['M7', 'Moradia', null, '1.450,00'],
      ['M8', 'Alimentação', '2.480,00', '380,00'],
      ['M9', 'Transporte', '310,00', null],
      ['M10', 'Salário', '4.100,00', '5.200,00'],
    ] as const) {
      await expect.soft(cells(row).nth(4), `${id} previous`).toHaveText(previous ? amount(previous) : nothing)
      await expect.soft(cells(row).nth(5), `${id} current`).toHaveText(current ? amount(current) : nothing)
    }
    await expect.soft(table.getByRole('rowheader', { name: 'Saúde', exact: true }), 'no row for Saúde').toHaveCount(0)

    const results = page.getByRole('list', { name: 'Resultado mês a mês' }).getByRole('listitem')
    await expect.soft(results.nth(4), 'M11 item 5').toContainText('R$ 1.310,00')
    await expect.soft(results.nth(5), 'M11 item 6').toContainText(MONTH_RESULT)

    // The month axis under the bars is hidden from the accessibility tree, so it is not an item.
    const largest = page.getByRole('list', { name: `Maiores gastos de ${monthName}` }).getByRole('listitem')
    await expect.soft(largest, 'M12 nothing else').toHaveCount(2)
    await expect.soft(largest.nth(0), 'M12 first').toContainText('Moradia')
    await expect.soft(largest.nth(0), 'M12 first').toContainText('R$ 1.450,00')
    await expect.soft(largest.nth(1), 'M12 second').toContainText('Alimentação')
    await expect.soft(largest.nth(1), 'M12 second').toContainText(CARD)
  })

  await test.step('Recorrentes', async () => {
    await page.goto('/commitments')
    const upcoming = page.getByRole('complementary', { name: 'Próximos vencimentos' })
    await expect(upcoming, 'R1').toContainText(`A vencer: ${DUE}`)
    await expect.soft(upcoming, 'R2').toContainText(`A receber: ${INCOMING}`)
    await expect.soft(page.getByRole('heading', { name: 'Precisa de você' }), 'R3 heading').toBeVisible()
    await expect
      .soft(page.getByRole('button', { name: 'Ocorrências de Energia' }), 'R3 button')
      .toHaveAccessibleDescription(/Atrasada/)
  })

  await test.step('Previsão', async () => {
    await page.goto('/forecast')
    const forecast = page.getByRole('region', { name: 'Previsão em BRL' })
    await expect(forecast, 'P1').toContainText(`hoje ${BALANCE}`)
    await expect.soft(definition(page, forecast, 'Entradas projetadas'), 'P2').toHaveText(INCOMING)
    await expect.soft(definition(page, forecast, 'Saídas em conta'), 'P3').toHaveText(OUTFLOWS)
    await expect.soft(definition(page, forecast, 'Faturas de cartão no vencimento'), 'P4').toHaveText(CARD)
    await expect.soft(forecast, 'P5').toContainText(`em ${long(addDays(today, 90))} ${FORECAST_END}`)
    await expect.soft(forecast, 'P6').toContainText(`Menor saldo ${FORECAST_END} em`)
    await expect.soft(forecast, 'P7').toContainText(new RegExp(`Menor saldo R\\$\\s[\\d.,]+ em ${long(next1)}`))
    await expect
      .soft(page.getByRole('heading', { name: /^Atrasadas listadas:/ }), 'P8')
      .toHaveText(`Atrasadas listadas: 1 · ${LATE}`)
  })

  await test.step('Contas', async () => {
    await page.goto('/accounts')
    const account = itemHeaded(page, 'Conta Corrente')
    await expect(account, 'C1').toContainText(`Saldo atual: ${BALANCE}`)
    await expect.soft(page.getByRole('group', { name: 'Contas em BRL' }), 'C2').toContainText(`total ${BALANCE}`)
    await expect.soft(account, 'C3').toContainText(`Saldo inicial: ${OPENING}`)
  })

  await test.step('Cartões: the card', async () => {
    await page.goto(`/credit-cards/${cardId}`)
    await expect(page.getByText(/^Usado /), 'F1').toContainText(`Usado ${CARD} de R$ 3.000,00`)
  })

  await test.step('Cartões: the list', async () => {
    await page.goto('/credit-cards')
    const card = page
      .getByRole('listitem')
      .filter({ has: page.getByRole('link', { name: 'Cartão Azul', exact: true }) })
    await expect(card, 'F2').toContainText(`Em aberto ${CARD}`)
    await expect.soft(card, 'F3').toContainText(`Vence em ${long(last)}`)
    await expect.soft(card, 'F8').toContainText(`Limite livre ${CARD_FREE}`)
    await expect.soft(card, 'F9').not.toContainText('Venceu')
  })

  await test.step('Cartões: the invoice', async () => {
    await page.goto(`/credit-cards/${cardId}/invoices/${invoiceId}`)
    const summary = page.getByRole('region', { name: 'Resumo da fatura' })
    const term = (label: string) =>
      summary.getByRole('listitem').filter({ has: page.getByText(label, { exact: true }) })
    await expect(term('Compras'), 'F4').toContainText(CARD)
    await expect.soft(term('Total da fatura'), 'F5').toContainText(CARD)
    await expect.soft(term('Pago'), 'F6').toContainText('R$ 0,00')
    await expect.soft(term('Em aberto'), 'F7').toContainText(CARD)
  })

  await test.step('Orçamentos', async () => {
    await page.goto('/budgets')
    const budget = itemHeaded(page, 'Alimentação')
    await expect(budget, 'O1').toContainText(`${CARD} de R$ 900,00`)
    await expect.soft(budget, 'O2').toContainText(`Restam ${BUDGET_LEFT}`)
    // 42%: 380 / 900, decimals optional.
    await expect
      .soft(page.getByRole('img', { name: /^Alimentação: 42(,\d+)?% do limite consumido$/ }), 'O3')
      .toBeVisible()
    const month = page.getByRole('region', { name: 'Resumo do mês' })
    await expect.soft(month, 'O4 left').toContainText(`Restam ${BUDGET_LEFT}`)
    await expect.soft(month, 'O4 spent').toContainText(`${CARD} de R$ 900,00`)
    await expect
      .soft(page.getByRole('region', { name: 'Saudável' }).getByRole('heading', { name: 'Alimentação' }), 'O5')
      .toBeVisible()
  })

  await test.step('Posso comprar isso?', async () => {
    await page.goto(`/wishlist/${wishId}`)
    const assumptions = page.getByRole('region', { name: 'Premissas da análise' })
    await expect(definition(page, assumptions, 'Caixa disponível'), 'W1').toHaveText(BALANCE)

    const options = page.getByRole('region', { name: 'Comparação de opções' })
    // "Caixa após compra" is the fifth column; a positive figure may carry its sign.
    await expect
      .soft(options.getByRole('row').filter({ hasText: 'Loja Exemplo' }).getByRole('cell').nth(4), 'W2')
      .toHaveText(new RegExp(`^\\+?\\s*${CASH_AFTER.replace('$', '\\$').replace(' ', '\\s')}$`))
    await expect.soft(definition(page, assumptions, 'Renda média mensal'), 'W3').toHaveText(AVERAGE_INCOME)
    await expect.soft(definition(page, assumptions, 'Sobra média mensal'), 'W4').toHaveText(AVERAGE_SURPLUS)
    await expect.soft(definition(page, assumptions, 'Reserva mínima'), 'W5').toHaveText('R$ 0,00')
    await expect.soft(definition(page, assumptions, 'Meses de histórico usados'), 'W6').toHaveText('1 de 3')

    const verdict = page.getByRole('region', { name: 'Recomendação' })
    // With next month past the 30-day span, the entry ahead does not hold the purchase back.
    await expect
      .soft(verdict.getByText(next1BeyondSpan ? 'Comprar à vista' : 'Aguardar', { exact: true }), 'W7')
      .toBeVisible()
    if (next1BeyondSpan) {
      await expect.soft(verdict, 'W8 absent').not.toContainText('Faltam aproximadamente')
      await expect.soft(verdict, 'W9 absent').not.toContainText('guardando a sobra média mensal')
    } else {
      await expect.soft(verdict, 'W8').toContainText(`Faltam aproximadamente ${MISSING_CASH}`)
      // 410 / 1.310, rounded up.
      await expect.soft(verdict, 'W9').toContainText('Cerca de 1 mês guardando a sobra média mensal.')
    }
  })

  expect(await apiToday(page), 'the day changed during the test').toBe(today)
})
