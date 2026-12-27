import { expect, test, type Locator, type Page } from '@playwright/test'
import { createAccount, seedStatement } from './home-seed.ts'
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
  const bottoms: Record<string, number> = {}
  for (const [name, part] of [
    ['balance', page.locator('.home h1 strong')],
    ['lowest', page.getByText(/^Menor saldo: /)],
    ['last bill', line(row(page, 'Aluguel do apartamento'))],
    ['entry line', page.getByRole('button', { name: 'Anotar', exact: true })],
  ] as const) {
    const box = (await part.boundingBox())!
    bottoms[name] = Math.round(box.y + box.height)
  }
  console.log(`first screen at 390x844, bottom edges: ${JSON.stringify(bottoms)}`)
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

for (const [name, accounts, shown] of [
  ['nine digits in reais beside pounds', [['Conta Corrente', 123456789, 'BRL'], ['Libras', 565, 'GBP']], /123\.456\.789,00/],
  ['nine digits in a foreign currency', [['Franken', 123456789, 'CHF']], /CHF.*123.456.789/],
] as const) {
  test(`fits a balance of ${name} on a phone, also with 200% text`, async ({ page }) => {
    await registerViaUi(page)
    for (const [account, amount, currency] of accounts) await createAccount(page, account, amount, currency)
    await page.goto('/dashboard')
    const figure = page.locator('.home h1 strong')
    await expect(figure).toContainText(shown)
    for (const [width, text] of [[390, '100%'], [320, '200%']] as const) {
      await page.setViewportSize({ width, height: 844 })
      await page.evaluate((size) => { document.documentElement.style.fontSize = size }, text)
      const fit = await figure.evaluate((node) => {
        const range = document.createRange()
        range.selectNodeContents(node)
        return {
          size: parseFloat(getComputedStyle(node).fontSize),
          right: range.getBoundingClientRect().right,
          room: node.closest('header')!.getBoundingClientRect().right,
          lines: range.getClientRects().length,
          // The statement's own head; the frame around it is not measured here.
          head: node.closest('header')!.scrollWidth - node.closest('header')!.clientWidth,
        }
      })
      console.log(`${name} at ${width}px, text ${text}: ${JSON.stringify(fit)}`)
      expect(fit.right, `${width} ${text}`).toBeLessThanOrEqual(fit.room + 0.5)
      expect(fit.lines, `${width} ${text}`).toBe(1)
      expect(fit.head, `${width} ${text}`).toBeLessThanOrEqual(0)
    }
  })
}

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

/** Both boxes from the same moment: a page that moves cannot fall between two reads. */
async function boxes(first: Locator, second: Locator) {
  return first.evaluate(
    (node, other) => [node, other!].map((each) => each.getBoundingClientRect().toJSON() as DOMRect),
    await second.elementHandle(),
  )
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
  // On a wide screen the date and its button share a line, clear of each other.
  const [date, move] = await boxes(plan(page).getByLabel('Vou pagar em'), plan(page).getByRole('button', { name: 'Mudar a data' }))
  expect(Math.abs(date.y + date.height / 2 - (move.y + move.height / 2))).toBeLessThan(2)
  expect(move.x - (date.x + date.width)).toBeGreaterThanOrEqual(6)

  await line(plan(page)).focus()
  await page.keyboard.press('Space')
  await expect(line(plan(page))).toHaveAttribute('aria-expanded', 'false')
  await expect(line(plan(page))).toBeFocused()

  await line(invoice(page)).click()
  await invoice(page).getByRole('button', { name: /Registrar pagamento de/ }).click()
  const [label, field] = await boxes(invoice(page).getByText('Saiu da conta'), invoice(page).getByLabel('Saiu da conta'))
  expect(field.y - (label.y + label.height)).toBeCloseTo(6, 0)
})

test.describe('while the balance is still being read', () => {
  // A service worker would take the request before `page.route` could hold it.
  test.use({ serviceWorkers: 'block' })

  test('keeps the bills in place when the balance arrives', async ({ page }) => {
    await registerViaUi(page)
    await seedStatement(page)
    let release = () => {}
    const held = new Promise<void>((resolve) => { release = resolve })
    await page.route(/api\/dashboard\?/, async (route) => {
      await held
      await route.continue()
    })
    await page.goto('/dashboard')
    await expect(plan(page)).toBeVisible()
    await expect(page.locator('.home h1')).toHaveText('Carregando o seu saldo…')
    const before = (await plan(page).boundingBox())!.y
    release()
    await expect(page.locator('.home h1 strong')).toContainText('R$')
    expect(Math.abs((await plan(page).boundingBox())!.y - before)).toBeLessThan(1)
  })
})
