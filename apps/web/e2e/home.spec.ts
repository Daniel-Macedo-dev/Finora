import { expect, test, type Page } from '@playwright/test'
import { seedStatement } from './home-seed.ts'
import { pageGet, registerViaUi } from './helpers.ts'

/** The first screen: answering the bills that wait, and reaching all of it. */

const row = (page: Page, name: string | RegExp) => page.getByRole('article', { name })
const invoice = (page: Page) => row(page, /Cartão Azul/)
const plan = (page: Page) => row(page, 'Plano de saúde familiar')
/** The one closed line of a bill; pressing it opens the answers. */
const line = (bill: ReturnType<typeof row>) => bill.locator('[data-bill]')

async function open(page: Page) {
  await registerViaUi(page)
  await seedStatement(page)
  await page.goto('/dashboard')
  await expect(plan(page)).toBeVisible()
}

test('shows balance, lowest, the closed bills and the whole entry line on the first phone screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await open(page)
  await expect(page.getByRole('button', { name: 'provisório' })).toBeVisible()
  for (const part of [
    page.getByRole('heading', { level: 1 }),
    page.getByText(/^Menor saldo: R\$/),
    line(invoice(page)),
    line(plan(page)),
    line(row(page, 'Aluguel do apartamento')),
    page.getByRole('textbox', { name: 'Gastei' }),
    page.getByRole('textbox', { name: 'Com o quê' }),
    page.getByRole('button', { name: 'Anotar', exact: true }),
    page.getByRole('combobox', { name: 'de' }),
    page.getByRole('combobox', { name: 'Categoria' }),
  ]) {
    await expect(part).toBeInViewport({ ratio: 1 })
  }
  for (const bill of [invoice(page), plan(page)]) await expect(line(bill)).toHaveAttribute('aria-expanded', 'false')
  // One header row, and no second way in while the entry line is on screen.
  await expect(page.getByRole('button', { name: 'Anotar gasto' })).toBeHidden()
  // A shorter window, so that the end of the page leaves the entry line above it.
  await page.setViewportSize({ width: 390, height: 500 })
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect(page.getByRole('button', { name: 'Anotar gasto' })).toBeInViewport()
  const tops = await Promise.all(
    [/Notificações/, 'Ir para…', 'Anotar gasto'].map(async (name) =>
      (await page.getByRole('banner').getByRole('button', { name }).boundingBox())!.y),
  )
  expect(Math.max(...tops) - Math.min(...tops)).toBeLessThan(8)
})

async function balance(page: Page): Promise<number> {
  const accounts = await (await pageGet(page, '/accounts')).json()
  return accounts[0].currentBalance
}

test('pays the late invoice and posts a late bill from the home, then undoes both', async ({ page }) => {
  await open(page)
  const before = await balance(page)

  await line(invoice(page)).click()
  await invoice(page).getByRole('button', { name: /Registrar pagamento de/ }).click()
  await expect(invoice(page)).toContainText('O Finora só anota. O pagamento você faz no seu banco.')
  await invoice(page).getByRole('button', { name: /^Registrar R\$/ }).click()
  await expect(invoice(page)).toContainText(/Pagamento registrado em \d\d\/\d\d\./)

  await line(plan(page)).click()
  await plan(page).getByRole('button', { name: /Paguei: lançar/ }).click()
  await expect(plan(page)).toContainText(/Lançada com data de \d\d\/\d\d, em Conta Corrente\./)
  await expect.poll(() => balance(page)).toBeCloseTo(before - 975.73 - 612.4, 2)

  await plan(page).getByRole('button', { name: 'Desfazer' }).click()
  await expect(plan(page)).toContainText('Lançamento estornado.')
  await line(invoice(page)).click()
  await invoice(page).getByRole('button', { name: 'Desfazer' }).click()
  await expect(invoice(page).getByRole('button', { name: /Registrar pagamento de/ })).toBeVisible()
  await expect.poll(() => balance(page)).toBeCloseTo(before, 2)
})

for (const width of [390, 320]) {
  test(`fits ${width}px with targets of 44px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await open(page)
    await line(invoice(page)).click()
    await invoice(page).getByRole('button', { name: /Registrar pagamento de/ }).click()
    await page.getByRole('button', { name: 'provisório' }).click()
    await page.getByRole('button', { name: 'Lançamentos antigos' }).click()

    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0)
    const small = await page.locator('.home').evaluate((root) =>
      [...root.querySelectorAll<HTMLElement>('a, button, input, select')]
        .map((node) => ({ node, box: node.getBoundingClientRect() }))
        .filter(({ box }) => box.width > 1 && box.height > 1 && (box.width < 43.5 || box.height < 43.5))
        .map(({ node, box }) => `${node.textContent || node.getAttribute('aria-label')} ${box.width}x${box.height}`),
    )
    expect(small).toEqual([])
  })
}

test('opens a bill and walks its answers by keyboard', async ({ page }) => {
  await open(page)
  await line(plan(page)).focus()
  await page.keyboard.press('Enter')
  await expect(line(plan(page))).toHaveAttribute('aria-expanded', 'true')
  await page.keyboard.press('Tab')
  await expect(plan(page).getByRole('button', { name: /Paguei: lançar/ })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(plan(page).getByRole('button', { name: 'Ainda não' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(plan(page)).toContainText('continua na previsão como dinheiro que sai hoje')
  await expect(plan(page).getByRole('button', { name: 'Voltar à pergunta' })).toBeFocused()

  await line(plan(page)).focus()
  await page.keyboard.press('Space')
  await expect(line(plan(page))).toHaveAttribute('aria-expanded', 'false')
  await expect(line(plan(page))).toBeFocused()
})
