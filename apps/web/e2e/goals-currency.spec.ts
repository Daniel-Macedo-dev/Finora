import { expect, test } from '@playwright/test'
import { pagePost, registerViaUi } from './helpers.ts'

/**
 * A goal is shown in its own currency, against the real stack.
 *
 * <p>The API has always stored a currency per goal; the page used to print every
 * amount as reais regardless. The goal form is deliberately untouched here
 * (decision FIN3-D4): its labels still say reais until a currency selector
 * arrives in a later card, and this spec pins that too.
 */

test('a dollar goal shows dollars, and the goal form still speaks reais', async ({ page }) => {
  await registerViaUi(page)

  const name = `Viagem aos EUA ${Date.now()}`
  const created = await pagePost(page, '/goals', {
    name,
    targetAmount: 5000,
    currentAmount: 1250.5,
    currency: 'USD',
  })
  expect(created.ok(), await created.text()).toBeTruthy()
  expect((await created.json()).currency).toBe('USD')

  await page.goto('/goals')
  const card = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name }) })
  await expect(card).toBeVisible()
  await expect(card).toContainText('1.250,50')
  await expect(card).toContainText('5.000,00')
  await expect(card).toContainText('3.749,50')
  await expect(card).toContainText('US$')
  await expect(card).not.toContainText('R$')

  // FIN3-D4: the form is out of this slice and keeps its reais labels.
  await page.getByRole('button', { name: 'Nova meta' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByLabel('Valor alvo (R$)')).toBeVisible()
  await expect(dialog.getByLabel('Valor atual (R$)')).toBeVisible()
})
