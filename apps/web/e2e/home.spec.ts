import { expect, test, type Page } from '@playwright/test'
import { seedStatement } from './home-seed.ts'
import { pageGet, registerViaUi } from './helpers.ts'

/** The first screen: answering the bills that wait, and reaching all of it. */

const row = (page: Page, name: string | RegExp) => page.getByRole('article', { name })
const invoice = (page: Page) => row(page, /Cartão Azul/)
const plan = (page: Page) => row(page, 'Plano de saúde familiar')

async function open(page: Page) {
  await registerViaUi(page)
  await seedStatement(page)
  await page.goto('/dashboard')
  await expect(plan(page)).toBeVisible()
}

async function balance(page: Page): Promise<number> {
  const accounts = await (await pageGet(page, '/accounts')).json()
  return accounts[0].currentBalance
}

test('pays the late invoice and posts a late bill from the home, then undoes both', async ({ page }) => {
  await open(page)
  const before = await balance(page)

  await invoice(page).getByRole('button', { name: /Registrar pagamento de/ }).click()
  await expect(invoice(page)).toContainText('O Finora só anota. O pagamento você faz no seu banco.')
  await invoice(page).getByRole('button', { name: 'Registrar pagamento', exact: true }).click()
  await expect(invoice(page)).toContainText(/Pagamento registrado em \d\d\/\d\d\./)

  await plan(page).getByRole('button', { name: /Sim, lançar/ }).click()
  await expect(plan(page)).toContainText(/Lançada em \d\d\/\d\d, em Conta Corrente\./)
  await expect.poll(() => balance(page)).toBeCloseTo(before - 975.73 - 612.4, 2)

  await plan(page).getByRole('button', { name: 'Desfazer' }).click()
  await expect(plan(page)).toContainText('Lançamento estornado.')
  await invoice(page).getByRole('button', { name: 'Desfazer' }).click()
  await expect(invoice(page).getByRole('button', { name: /Registrar pagamento de/ })).toBeVisible()
  await expect.poll(() => balance(page)).toBeCloseTo(before, 2)
})

for (const width of [390, 320]) {
  test(`fits ${width}px with targets of 44px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 })
    await open(page)
    await invoice(page).getByRole('button', { name: /Registrar pagamento de/ }).click()
    await page.getByRole('button', { name: 'Dia seguinte' }).focus()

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

test('walks the answers and the ruler by keyboard', async ({ page }) => {
  await open(page)
  const yes = plan(page).getByRole('button', { name: /Sim, lançar/ })
  await yes.focus()
  await page.keyboard.press('Tab')
  await expect(plan(page).getByRole('button', { name: 'Ainda não' })).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(plan(page)).toContainText('continua na previsão como dinheiro que sai hoje')
  await expect(plan(page).getByRole('button', { name: 'Voltar à pergunta' })).toBeFocused()

  const slider = page.getByRole('slider', { name: 'Dia do extrato' })
  await slider.focus()
  await expect(slider).toHaveAttribute('aria-valuetext', /hoje/)
  await page.keyboard.press('ArrowRight')
  await expect(slider).not.toHaveAttribute('aria-valuetext', /hoje/)
  await expect(page.getByRole('heading', { level: 1 })).toContainText('a previsão é de')
  await page.keyboard.press('Escape')
})
