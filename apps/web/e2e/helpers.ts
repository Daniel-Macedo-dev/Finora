import { expect, type APIRequestContext, type Locator, type Page } from '@playwright/test'
import { API } from './env.ts'

let userCounter = 0

export interface TestIdentity {
  username: string
  password: string
  displayName: string
  /** Known once the account was created through the UI. */
  recoveryCode?: string
}

/** A unique identity per call — E2E isolation comes from distinct users, not
 * from destructive global cleanup (which no longer exists post-auth). */
export function uniqueIdentity(prefix = 'user'): TestIdentity {
  userCounter += 1
  // Random, because each worker has its own counter and they share the clock.
  // The sign-up rule allows 32 characters: the prefix is cut if it does not fit.
  const stamp = `-${crypto.randomUUID().slice(-12)}`
  return {
    username: `${prefix.slice(0, 32 - stamp.length)}${stamp}`,
    password: 'senha-de-teste-123',
    displayName: `Pessoa ${prefix} ${userCounter}`,
  }
}

/** The first screen is up: its heading is a sentence that depends on the data. */
export async function expectHome(page: Page): Promise<void> {
  await expect(page.locator('.home h1')).toBeVisible()
}

/**
 * On Configurações, waits until the app says it opens without a network. Before
 * that the service worker is still downloading it and an offline load fails.
 */
export async function expectOfflineReady(page: Page): Promise<void> {
  await expect(page.getByRole('definition').filter({ hasText: /^Ativo$/ })).toBeVisible({ timeout: 20_000 })
}

/**
 * The step that follows every sign-up: the code is on screen once, and the app
 * is only reachable after saying it was kept. Returns the code.
 */
export async function passRecoveryCodeStep(page: Page): Promise<string> {
  await expect(
    page.getByRole('heading', { name: 'Guarde seu código de recuperação' }),
  ).toBeVisible()
  // textContent, not innerText: the hyphen between the two rows is not drawn.
  const code = ((await page.getByRole('group', { name: 'Seu código' }).textContent()) ?? '').trim()
  await page.getByLabel('Guardei meu código em um lugar seguro').check()
  await page.getByRole('button', { name: 'Continuar para a visão geral' }).click()
  return code
}

/** Registers a user through the UI and lands on the authenticated dashboard. */
export async function registerViaUi(page: Page, identity = uniqueIdentity()): Promise<TestIdentity> {
  await page.goto('/register')
  await page.getByLabel('Nome').fill(identity.displayName)
  await page.getByLabel('Usuário').fill(identity.username)
  await page.getByLabel('Senha', { exact: true }).fill(identity.password)
  await page.getByLabel('Confirmar senha').fill(identity.password)
  await page.getByRole('button', { name: 'Criar conta' }).click()
  identity.recoveryCode = await passRecoveryCodeStep(page)
  await expectHome(page)
  return identity
}

/** Fills the login form that is already on screen and submits it. */
export async function submitLogin(page: Page, username: string, password: string): Promise<void> {
  await page.getByLabel('Usuário').fill(username)
  await page.getByLabel('Senha', { exact: true }).fill(password)
  await page.getByRole('button', { name: 'Entrar' }).click()
}

export async function loginViaUi(page: Page, identity: TestIdentity): Promise<void> {
  await page.goto('/login')
  await submitLogin(page, identity.username, identity.password)
  await expectHome(page)
}

/** Opens "Ir para…", which lists what is not in the top bar and holds sign-out. */
export async function openGoTo(page: Page): Promise<Locator> {
  await page.getByRole('button', { name: 'Ir para…' }).click()
  const dialog = page.getByRole('dialog', { name: 'Ir para' })
  await expect(dialog).toBeVisible()
  return dialog
}

export async function closeGoTo(page: Page): Promise<void> {
  const dialog = page.getByRole('dialog', { name: 'Ir para' })
  await dialog.getByRole('button', { name: 'Fechar' }).click()
  await expect(dialog).toBeHidden()
}

/** Waits until the vault has settled enough for signing out to be offered. */
export async function expectSignOutReady(page: Page): Promise<void> {
  await openGoTo(page)
  await expect(page.getByRole('button', { name: 'Sair da conta' })).toBeEnabled({ timeout: 20_000 })
  await closeGoTo(page)
}

/** Goes to a destination listed by "Ir para…". */
export async function goTo(page: Page, label: string): Promise<void> {
  const dialog = await openGoTo(page)
  await dialog.getByRole('link', { name: label, exact: true }).click()
  await expect(dialog).toBeHidden()
}

export async function logoutViaUi(page: Page): Promise<void> {
  await openGoTo(page)
  await page.getByRole('button', { name: 'Sair da conta' }).click()
  await expect(page.getByRole('heading', { name: 'Entrar' })).toBeVisible()
}

/* ---------- API-backed session for direct requests ---------- */

/**
 * Registers a user via the API and returns a request context that carries that
 * user's session cookie + CSRF token — used for direct cross-user attack
 * assertions that must bypass the UI.
 */
export async function apiSession(request: APIRequestContext, identity = uniqueIdentity()) {
  // Bootstrap CSRF token, then register.
  const csrf = await request.get(`${API}/auth/csrf`)
  const token = csrfTokenFrom(csrf.headers()['set-cookie'])
  const register = await request.post(`${API}/auth/register`, {
    headers: { 'X-XSRF-TOKEN': token },
    data: {
      displayName: identity.displayName,
      username: identity.username,
      password: identity.password,
    },
  })
  if (!register.ok()) {
    throw new Error(`Falha ao registrar usuário de teste: ${await register.text()}`)
  }
  const id = (await register.json()).id as number
  return { identity, id, token }
}

function csrfTokenFrom(setCookie: string | undefined): string {
  if (!setCookie) {
    throw new Error('resposta /auth/csrf não trouxe Set-Cookie')
  }
  const match = setCookie.match(/XSRF-TOKEN=([^;]+)/)
  if (!match) {
    throw new Error('cookie XSRF-TOKEN ausente')
  }
  return decodeURIComponent(match[1])
}

/* ---------- browser-session API calls ---------- */

/**
 * POSTs through the page's own browser context (session + CSRF cookies),
 * for fast test-data setup that the UI flow under test doesn't cover.
 */
export async function pagePost(page: Page, path: string, data: unknown) {
  const cookies = await page.context().cookies()
  const token = cookies.find((cookie) => cookie.name === 'XSRF-TOKEN')?.value
  if (!token) {
    throw new Error('sessão do navegador sem cookie XSRF-TOKEN')
  }
  return page.request.post(`${API}${path}`, {
    headers: { 'X-XSRF-TOKEN': decodeURIComponent(token) },
    data,
  })
}

export async function pagePut(page: Page, path: string, data: unknown) {
  const cookies = await page.context().cookies()
  const token = cookies.find((cookie) => cookie.name === 'XSRF-TOKEN')?.value
  if (!token) {
    throw new Error('sessão do navegador sem cookie XSRF-TOKEN')
  }
  return page.request.put(`${API}${path}`, {
    headers: { 'X-XSRF-TOKEN': decodeURIComponent(token) },
    data,
  })
}

export async function pageGet(page: Page, path: string) {
  return page.request.get(`${API}${path}`)
}

export async function categoryId(
  request: APIRequestContext,
  name: string,
  type: 'INCOME' | 'EXPENSE',
): Promise<number> {
  const categories = await (await request.get(`${API}/categories?type=${type}`)).json()
  const category = (categories as Array<{ id: number; name: string }>).find(
    (entry) => entry.name === name,
  )
  if (!category) {
    throw new Error(`Categoria padrão não encontrada: ${name}`)
  }
  return category.id
}
