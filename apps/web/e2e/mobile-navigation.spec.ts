import { expect, test } from '@playwright/test'
import { goTo, logoutViaUi, openGoTo, registerViaUi, uniqueIdentity } from './helpers.ts'

test.use({ viewport: { width: 390, height: 844 } })

test.describe('Cenário — Navegação e autenticação mobile', () => {
  test('registra, navega e sai da conta em tela pequena', async ({ page }) => {
    const identity = uniqueIdentity('mobile')
    await page.goto('/register')
    await page.getByLabel('Nome').fill(identity.displayName)
    await page.getByLabel('E-mail').fill(identity.email)
    await page.getByLabel('Senha', { exact: true }).fill(identity.password)
    await page.getByLabel('Confirmar senha').fill(identity.password)
    await page.getByRole('button', { name: 'Criar conta' }).click()
    await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible()

    // The four places are in sight on a phone too.
    const places = page.getByRole('navigation', { name: 'Navegação principal' })
    for (const name of ['Extrato', 'Contas', 'Cartões', 'Orçamentos']) {
      await expect(places.getByRole('link', { name, exact: true })).toBeVisible()
    }
    await goTo(page, 'Transações')
    await expect(page.getByRole('heading', { name: 'Transações', exact: true })).toBeVisible()

    await page.getByRole('button', { name: /^(Nova transação|Começar )/ }).first().click()
    const dialog = page.getByRole('dialog')
    await dialog.getByLabel(/^Valor \(/).fill('49,90')
    await dialog.getByLabel('Descrição').fill('Lanche mobile')
    await dialog.getByLabel('Categoria').selectOption({ label: 'Alimentação' })
    await dialog.getByRole('button', { name: 'Adicionar transação' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByText('Lanche mobile', { exact: true })).toBeVisible()

    const goToList = await openGoTo(page)
    // The list shows the person as initials and a first name; the full name is the link's name.
    await expect(goToList.getByRole('link', { name: `Perfil de ${identity.displayName}` })).toBeVisible()
    await page.getByRole('button', { name: 'Sair da conta' }).click()
    await expect(page.getByRole('heading', { name: 'Entrar' })).toBeVisible()
  })

  test('usuário não autenticado é enviado ao login', async ({ page }) => {
    await page.goto('/dashboard')
    await expect(page.getByRole('heading', { name: 'Entrar' })).toBeVisible()
  })

  test('login mobile leva ao dashboard', async ({ page }) => {
    const identity = await registerViaUi(page)
    await logoutViaUi(page)

    await page.getByLabel('E-mail').fill(identity.email)
    await page.getByLabel('Senha', { exact: true }).fill(identity.password)
    await page.getByRole('button', { name: 'Entrar' }).click()
    await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible()
  })
})
