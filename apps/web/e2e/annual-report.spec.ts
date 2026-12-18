import { readFile } from 'node:fs/promises'
import { expect, test, type Page } from '@playwright/test'
import { categoryId, pagePost, registerViaUi, uniqueIdentity } from './helpers.ts'

/**
 * The annual report (FX-S9) against the real stack.
 *
 * <p>Every test registers its own user and creates its data through the public
 * API, with synthetic descriptions only. All flows live in the year before the
 * current one, so every date is in the past whatever day the suite runs (the API
 * shares the machine's clock).
 *
 * <p>The characters Intl puts between a symbol and its digits are NBSPs, so the
 * amounts are matched with `\s` and never typed with a literal space.
 */

const YEAR = new Date().getFullYear() - 1
const MARCH_RATE_DAY = `${YEAR}-03-01`
const CSV_HEADER =
  'year,month,category,type,currency,native_amount,base_currency,converted_amount,rate_dates,status'

async function addTransaction(
  page: Page,
  type: 'INCOME' | 'EXPENSE',
  category: string,
  amount: number,
  currency: string,
  date: string,
) {
  const response = await pagePost(page, '/transactions', {
    type,
    amount,
    description: 'Lançamento sintético',
    date,
    categoryId: await categoryId(page.request, category, type),
    currency,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function seedMarch(page: Page) {
  await addTransaction(page, 'INCOME', 'Salário', 1000, 'BRL', `${YEAR}-03-02`)
  await addTransaction(page, 'EXPENSE', 'Alimentação', 120, 'USD', `${YEAR}-03-04`)
}

function marchSection(page: Page) {
  return page.getByRole('region', { name: new RegExp(`março de ${YEAR}`, 'i') })
}

test('sem cotação mostra o valor original e o caminho para cadastrá-la; com ela, o valor convertido', async ({
  page,
}) => {
  await registerViaUi(page, uniqueIdentity('rep'))
  await seedMarch(page)

  await page.goto(`/reports?year=${YEAR}`)
  await expect(page.getByRole('heading', { level: 1, name: 'Relatório anual' })).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Ano' })).toHaveValue(String(YEAR))

  const food = marchSection(page).getByRole('row', { name: /Alimentação/ })
  await expect(food).toContainText(/US\$\s120,00/)
  await expect(food).toContainText('falta cotação de USD para BRL')
  await expect(food).not.toContainText(/R\$\s600,00/)
  await expect(food).not.toContainText('convertido à taxa')

  // The way out leads to the quotations screen.
  await food.getByRole('link', { name: /Cadastrar cotações/ }).click()
  await expect(page).toHaveURL(/\/exchange-rates$/)

  // Register the quotation through the public API, then look again.
  const seeded = await pagePost(page, '/exchange-rates', {
    from: 'USD',
    to: 'BRL',
    rateDate: MARCH_RATE_DAY,
    rate: '5.00',
  })
  expect(seeded.status()).toBe(201)

  await page.goto(`/reports?year=${YEAR}`)
  const converted = marchSection(page).getByRole('row', { name: /Alimentação/ })
  // The original stays beside the converted value: 120 USD x 5,00 = 600.
  await expect(converted).toContainText(/US\$\s120,00/)
  await expect(converted).toContainText(/R\$\s600,00/)
  await expect(converted).toContainText(`convertido à taxa 5,00 de 01/03/${YEAR}`)
  await expect(converted.getByRole('link', { name: /Cadastrar cotações/ })).toHaveCount(0)

  // The year summary agrees with the month, and the fixed note about rounding is there.
  const summary = page.getByRole('region', { name: `Resumo de ${YEAR}` })
  await expect(summary).toContainText(/R\$\s1\.000,00/)
  await expect(summary).toContainText(/R\$\s600,00/)
  await expect(
    page.getByText('A soma das categorias pode diferir do total em centavos por arredondamento por grupo.'),
  ).toBeVisible()
})

test('o CSV baixado tem as colunas do contrato e a mesma linha que a tela mostra', async ({
  page,
}) => {
  await registerViaUi(page, uniqueIdentity('rep'))
  await seedMarch(page)
  const seeded = await pagePost(page, '/exchange-rates', {
    from: 'USD',
    to: 'BRL',
    rateDate: MARCH_RATE_DAY,
    rate: '5.00',
  })
  expect(seeded.status()).toBe(201)

  await page.goto(`/reports?year=${YEAR}`)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Baixar CSV' }).click(),
  ])

  expect(download.suggestedFilename()).toBe(`finora-relatorio-anual-${YEAR}.csv`)
  const lines = (await readFile(await download.path(), 'utf-8')).trim().split('\n')
  expect(lines[0]).toBe(CSV_HEADER)
  expect(lines).toContain(`${YEAR},3,Alimentação,EXPENSE,USD,120.00,BRL,600.00,${MARCH_RATE_DAY},COMPLETE`)
  expect(lines).toContain(`${YEAR},3,Salário,INCOME,BRL,1000.00,BRL,1000.00,,COMPLETE`)
  await expect(page.getByText(`Arquivo baixado: finora-relatorio-anual-${YEAR}.csv`)).toBeVisible()
})

test('sem cotação, o CSV deixa o valor convertido vazio em vez de repetir o original', async ({
  page,
}) => {
  await registerViaUi(page, uniqueIdentity('rep'))
  await seedMarch(page)

  await page.goto(`/reports?year=${YEAR}`)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Baixar CSV' }).click(),
  ])

  const lines = (await readFile(await download.path(), 'utf-8')).trim().split('\n')
  expect(lines).toContain(`${YEAR},3,Alimentação,EXPENSE,USD,120.00,BRL,,,RATE_MISSING`)
})

test('um ano sem lançamento convida a agir e não oferece o CSV; trocar o ano pede aquele ano', async ({
  page,
}) => {
  await registerViaUi(page, uniqueIdentity('rep'))
  await seedMarch(page)

  await page.goto('/reports')
  const thisYear = new Date().getFullYear()
  await expect(page.getByRole('heading', { name: `Nenhum lançamento em ${thisYear}` })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Baixar CSV' })).toHaveCount(0)

  await page.getByRole('combobox', { name: 'Ano' }).selectOption(String(YEAR))
  await expect(page).toHaveURL(new RegExp(`year=${YEAR}`))
  await expect(marchSection(page)).toBeVisible()
  await expect(page.getByRole('button', { name: 'Baixar CSV' })).toBeVisible()
})

test('o relatório é só do dono: outro usuário não vê os lançamentos dele', async ({
  page,
  browser,
}) => {
  await registerViaUi(page, uniqueIdentity('rep'))
  await seedMarch(page)

  const context = await browser.newContext({ locale: 'pt-BR' })
  const other = await context.newPage()
  try {
    await registerViaUi(other, uniqueIdentity('rep'))
    await other.goto(`/reports?year=${YEAR}`)
    await expect(other.getByRole('heading', { name: `Nenhum lançamento em ${YEAR}` })).toBeVisible()
    await expect(other.getByText('Alimentação')).toHaveCount(0)
  } finally {
    await context.close()
  }
})

test('o item "Relatório anual" está na navegação e leva à tela', async ({ page }) => {
  await registerViaUi(page, uniqueIdentity('rep'))

  await page.goto('/dashboard')
  await page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('link', { name: 'Relatório anual' }).click()

  await expect(page).toHaveURL(/\/reports$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Relatório anual' })).toBeVisible()
})
