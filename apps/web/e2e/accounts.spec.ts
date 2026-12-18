import { expect, test } from '@playwright/test'
import { pagePost, registerViaUi } from './helpers.ts'

/**
 * The accounts screen against the real stack: a dollar account is created
 * through the form and comes back from the API in dollars, with its own total.
 */

test('creates a dollar account and lists it in dollars', async ({ page }) => {
  await registerViaUi(page)

  await page.getByRole('link', { name: 'Contas', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Contas', level: 1 })).toBeVisible()

  const name = `Conta em dólar ${Date.now()}`
  await page.getByRole('button', { name: 'Nova conta' }).click()
  const dialog = page.getByRole('dialog', { name: 'Nova conta' })
  await dialog.getByLabel('Nome da conta').fill(name)
  await dialog.getByLabel('Tipo').selectOption('SAVINGS')
  await dialog.getByLabel('Moeda').selectOption('USD')
  await dialog.getByLabel('Saldo inicial').fill('1.250,50')
  await dialog.getByRole('button', { name: 'Criar conta' }).click()

  await expect(dialog).toBeHidden()
  const card = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name }) })
  await expect(card).toBeVisible()
  await expect(card).toContainText('US$')
  await expect(card).toContainText('1.250,50')
  await expect(card).not.toContainText('R$')

  // The dollars get a total of their own; nothing is added to reais.
  const totals = page.getByRole('region', { name: 'Saldo das contas ativas' })
  await expect(totals).toContainText('US$')
  await expect(totals).toContainText('1.250,50')
})

test('archives an account from its menu and finds it behind the archived disclosure', async ({
  page,
}) => {
  await registerViaUi(page)
  const name = `Conta arquivável ${Date.now()}`
  const created = await pagePost(page, '/accounts', { name, type: 'CHECKING', openingBalance: 100 })
  expect(created.ok(), await created.text()).toBeTruthy()

  await page.goto('/accounts')
  // One visible "Editar"; archive and delete sit in the labelled menu.
  await expect(page.getByRole('button', { name: `Editar ${name}` })).toBeVisible()
  await page.getByRole('button', { name: `Mais ações de ${name}` }).click()
  await page.getByRole('menuitem', { name: 'Arquivar' }).click()

  // The archived section stays closed until asked for.
  const disclosure = page.getByRole('button', { name: 'Contas arquivadas (1)' })
  await expect(disclosure).toHaveAttribute('aria-expanded', 'false')
  await expect(page.getByRole('heading', { name })).toBeHidden()

  await disclosure.click()
  await expect(disclosure).toHaveAttribute('aria-expanded', 'true')
  await expect(page.getByRole('heading', { name })).toBeVisible()

  await page.getByRole('button', { name: `Mais ações de ${name}` }).click()
  await expect(page.getByRole('menuitem', { name: 'Desarquivar' })).toBeVisible()
  await expect(page.getByRole('menuitem', { name: 'Excluir' })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menu')).toBeHidden()
})
