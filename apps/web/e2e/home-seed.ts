import { expect, type Page } from '@playwright/test'
import { pageGet, pagePost } from './helpers.ts'

/** Synthetic data for the first screen, created through the public API. */

export function isoFromToday(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() + days)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

async function created(page: Page, path: string, data: unknown) {
  const response = await pagePost(page, path, data)
  expect(response.ok(), await response.text()).toBeTruthy()
  return response.json()
}

export async function createAccount(page: Page, name: string, openingBalance: number, currency = 'BRL') {
  return (await created(page, '/accounts', { name, type: 'CHECKING', openingBalance, currency })).id as number
}

export async function seedStatement(page: Page) {
  const expense = (await (await pageGet(page, '/categories?type=EXPENSE')).json()) as Array<{ id: number; name: string }>
  const income = (await (await pageGet(page, '/categories?type=INCOME')).json()) as Array<{ id: number }>
  const category = (name: string) => (expense.find((entry) => entry.name === name) ?? expense[0]).id

  const account = await createAccount(page, 'Conta Corrente', 8600)

  async function bill(description: string, amount: number, start: number, categoryName: string, categoryId?: number) {
    const startDate = isoFromToday(start)
    await created(page, '/commitments', {
      description,
      amount,
      categoryId: categoryId ?? category(categoryName),
      cadence: 'MONTHLY',
      startDate,
      dueDay: Number(startDate.slice(8, 10)),
      targetKind: 'ACCOUNT_TRANSACTION',
      accountId: account,
      executionMode: 'MANUAL',
    })
  }
  async function entry(description: string, amount: number, offset: number, categoryName: string) {
    await created(page, '/transactions', {
      type: 'EXPENSE',
      amount,
      description,
      date: isoFromToday(offset),
      categoryId: category(categoryName),
      accountId: account,
    })
  }

  await bill('Plano de saúde familiar', 612.4, -22, 'Saúde')
  await bill('Aluguel do apartamento', 2100, -9, 'Moradia')
  await bill('Energia elétrica', 214.3, 6, 'Moradia')
  await bill('Internet', 119.9, 12, 'Moradia')
  await bill('Salário', 6500, 16, 'Salário', income[0].id)

  await entry('Aluguel pago no banco', 2100, -9, 'Moradia')
  await entry('Farmácia', 15.9, -12, 'Saúde')
  await entry('Mercado do bairro', 231.45, -4, 'Alimentação')
  await entry('Café e lanche', 25.75, -1, 'Alimentação')
  await entry('Corrida de aplicativo', 32, 0, 'Transporte')

  const card = await created(page, '/credit-cards', {
    name: 'Cartão Azul',
    brand: 'VISA',
    creditLimit: 8000,
    closingDay: 1,
    dueDay: 10,
    currency: 'BRL',
    defaultPaymentAccountId: account,
  })
  await created(page, `/credit-cards/${card.id}/purchases`, {
    description: 'Cadeira de escritório',
    categoryId: category('Compras'),
    purchaseDate: isoFromToday(-65),
    totalAmount: 975.73,
    installmentCount: 1,
  })
  return { account }
}
