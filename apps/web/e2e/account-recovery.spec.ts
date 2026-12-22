import { expect, test, type Page } from '@playwright/test'
import { loginViaUi, logoutViaUi, registerViaUi, submitLogin } from './helpers.ts'

const NEW_PASSWORD = 'senha-recuperada-7'
const INVALID = 'Usuário ou código de recuperação inválidos.'
const CODE_FORMAT = /^[0-9A-HJKMNP-TV-Z]{5}(-[0-9A-HJKMNP-TV-Z]{5}){3}$/

/** Creates an account through the UI, signs out and opens the recovery screen. */
async function forgetPassword(page: Page) {
  const identity = await registerViaUi(page)
  const recoveryCode = identity.recoveryCode ?? ''
  expect(recoveryCode).toMatch(CODE_FORMAT)
  await logoutViaUi(page)
  await page.getByRole('link', { name: 'Esqueci minha senha' }).click()
  await expect(page.getByRole('heading', { name: 'Esqueci minha senha' })).toBeVisible()
  return { identity, recoveryCode }
}

async function submitRecovery(page: Page, username: string, code: string, newPassword: string) {
  await page.getByLabel('Usuário').fill(username)
  await page.getByLabel('Código de recuperação').fill(code)
  await page.getByLabel('Nova senha', { exact: true }).fill(newPassword)
  await page.getByLabel('Confirmar nova senha').fill(newPassword)
  await page.getByRole('button', { name: 'Redefinir senha' }).click()
}

/** The save step after a recovery: returns the new code and goes to the login. */
async function keepNewCode(page: Page): Promise<string> {
  await expect(
    page.getByRole('heading', { name: 'Guarde seu código de recuperação' }),
  ).toBeVisible()
  const code = ((await page.getByRole('group', { name: 'Seu código' }).textContent()) ?? '').trim()
  await expect(page.getByRole('link', { name: 'Voltar para entrar' })).toHaveCount(0)

  const signIn = page.getByRole('button', { name: 'Entrar' })
  await expect(signIn).toBeDisabled()
  await page.getByLabel('Guardei meu código em um lugar seguro').check()
  await signIn.click()
  await expect(page).toHaveURL(/\/login$/)
  return code
}

test.describe('Cenário — Recuperação de conta pelo código', () => {
  test('o código salvo cria uma senha nova, mostra outro código uma vez e deixa de valer', async ({
    page,
  }) => {
    const { identity, recoveryCode } = await forgetPassword(page)

    await submitRecovery(page, identity.username, recoveryCode, NEW_PASSWORD)
    const newCode = await keepNewCode(page)
    expect(newCode).toMatch(CODE_FORMAT)
    expect(newCode).not.toBe(recoveryCode)

    // Once the step is left, the code is not shown again.
    await page.goto('/forgot-password')
    await expect(page.getByRole('button', { name: 'Redefinir senha' })).toBeVisible()
    await expect(page.getByRole('group', { name: 'Seu código' })).toHaveCount(0)

    // The spent code no longer works.
    await submitRecovery(page, identity.username, recoveryCode, 'outra-senha-forte-3')
    await expect(page.getByRole('alert')).toHaveText(INVALID)

    // The new password is the one that signs in.
    await loginViaUi(page, { ...identity, password: NEW_PASSWORD })
  })

  test('aceita o código digitado em minúsculas e com espaços', async ({ page }) => {
    const { identity, recoveryCode } = await forgetPassword(page)
    const typed = ` ${recoveryCode.toLowerCase().replaceAll('-', ' ')} `

    await submitRecovery(page, identity.username, typed, NEW_PASSWORD)
    await keepNewCode(page)

    await loginViaUi(page, { ...identity, password: NEW_PASSWORD })
  })

  test('código errado é recusado e a senha continua a mesma', async ({ page }) => {
    const { identity, recoveryCode } = await forgetPassword(page)
    const wrong = `${recoveryCode.startsWith('A') ? 'B' : 'A'}${recoveryCode.slice(1)}`

    await submitRecovery(page, identity.username, wrong, NEW_PASSWORD)
    await expect(page.getByRole('alert')).toHaveText(INVALID)

    await page.getByRole('link', { name: 'Voltar para entrar' }).click()
    // The recovery screen also has "Usuário": wait until the login screen replaced it.
    await expect(page.getByRole('heading', { name: 'Entrar no Finora' })).toBeVisible()
    await submitLogin(page, identity.username, identity.password)
    await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible()
  })
})
