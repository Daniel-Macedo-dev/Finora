import { expect, test } from '@playwright/test'
import { registerViaUi } from './helpers.ts'

test.describe('Cenário — Registrar atividade financeira (autenticado)', () => {
  test.beforeEach(async ({ page }) => {
    await registerViaUi(page)
  })

  test('registra receita e despesa e reflete na lista e no dashboard', async ({ page }) => {
    await page.goto('/transactions')

    await page.getByRole('button', { name: /^(Nova transação|Começar )/ }).first().click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Receita' }).click()
    await dialog.getByLabel(/^Valor \(/).fill('5000,00')
    await dialog.getByLabel('Descrição').fill('Salário do mês')
    await dialog.getByLabel('Categoria').selectOption({ label: 'Salário' })
    await dialog.getByRole('button', { name: 'Adicionar transação' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByText('Salário do mês', { exact: true })).toBeVisible()

    await page.getByRole('button', { name: /^(Nova transação|Começar )/ }).first().click()
    await dialog.getByLabel(/^Valor \(/).fill('320,50')
    await dialog.getByLabel('Descrição').fill('Supermercado semanal')
    await dialog.getByLabel('Categoria').selectOption({ label: 'Alimentação' })
    await dialog.getByRole('button', { name: 'Adicionar transação' }).click()
    await expect(dialog).toBeHidden()
    await expect(page.getByText('Supermercado semanal', { exact: true })).toBeVisible()

    await page.goto('/month-summary')
    // The month's result is the headline; income and expense sit in the strip under it.
    const stats = page.getByRole('region', { name: 'Resultado do mês' })
    await expect(stats.getByText('R$ 5.000,00').first()).toBeVisible()
    await expect(stats.getByText('R$ 320,50').first()).toBeVisible()
    await expect(stats.getByText('R$ 4.679,50').first()).toBeVisible()
  })

  test('valida campos obrigatórios sem fechar o formulário', async ({ page }) => {
    await page.goto('/transactions')
    await page.getByRole('button', { name: /^(Nova transação|Começar )/ }).first().click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Adicionar transação' }).click()
    await expect(dialog.getByText('Informe um valor maior que zero.')).toBeVisible()
    await expect(dialog).toBeVisible()
  })
})
