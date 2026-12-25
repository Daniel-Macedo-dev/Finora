import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import {
  expectOfflineReady, goTo, loginViaUi, pageGet, pagePost, pagePut, registerViaUi, uniqueIdentity,
} from './helpers.ts'
import type { TestIdentity } from './helpers.ts'

/**
 * The base-currency guard across devices and across the offline queue.
 *
 * Changing the base currency is only safe while the ledger is empty, and the
 * offline queue is the one place where "empty" is not the server's call alone:
 * a device can be holding work that the server has not seen yet. These journeys
 * drive the real settings control, the real sync centre and the real endpoints.
 * There is no backdoor into the queue; offline is Playwright's network switch.
 *
 * Amounts are asserted as the text the person reads, never by importing the
 * application's own formatter: a test that shares the code under test agrees
 * with it by construction.
 */

const OFFLINE_PASSWORD = 'senha-offline-sintetica'

const PENDING_REASON =
  'Há 1 alteração offline não sincronizada. Sincronize antes de trocar a moeda base.'
const BLOCKED_REASON = 'A moeda base não pode mais ser trocada: já existem dados registrados nela.'

/* ---------- local helpers, copied from offline-sync.spec.ts ---------- */

async function enableVault(page: Page): Promise<void> {
  await page.goto('/settings')
  await page.getByLabel('Senha offline (mínimo de 12 caracteres)').fill(OFFLINE_PASSWORD)
  await page.getByLabel('Confirmar senha offline').fill(OFFLINE_PASSWORD)
  await page.getByRole('button', { name: 'Ativar acesso offline neste computador' }).click()
  await expect(page.getByText('Acesso offline ativado neste computador.')).toBeVisible({
    timeout: 20_000,
  })
  await expectOfflineReady(page)
}

async function registerAndEnableVault(page: Page, identity: TestIdentity): Promise<void> {
  await registerViaUi(page, identity)
  await enableVault(page)
}

/**
 * Unlocks the vault if this navigation landed on the unlock screen. The derived
 * key lives only in memory, so every full page load asks for the password again.
 */
async function unlockIfLocked(page: Page): Promise<void> {
  const locked = page.getByRole('heading', { name: 'Desbloquear dados offline' })
  const unlocked = page.locator('#main-content')
  await Promise.race([
    locked.waitFor({ state: 'visible', timeout: 20_000 }).catch(() => undefined),
    unlocked.waitFor({ state: 'visible', timeout: 20_000 }).catch(() => undefined),
  ])
  if (await locked.isVisible().catch(() => false)) {
    await page.getByLabel('Senha offline').fill(OFFLINE_PASSWORD)
    await page.getByRole('button', { name: 'Desbloquear', exact: true }).click()
    await expect(page.getByRole('heading', { name: 'Desbloquear dados offline' })).toBeHidden({
      timeout: 20_000,
    })
    return
  }
  // Online, only the sync centre offers the way back in.
  const inPlace = page.getByRole('button', { name: 'Desbloquear cópia offline' })
  await inPlace.waitFor({ state: 'visible', timeout: 3_000 }).catch(() => undefined)
  if (await inPlace.isVisible().catch(() => false)) {
    await page.getByLabel('Senha offline').fill(OFFLINE_PASSWORD)
    await inPlace.click()
    await expect(inPlace).toBeHidden({ timeout: 20_000 })
  }
}

/** Navigates and unlocks again when the reload asks for it. */
async function visit(page: Page, path: string): Promise<void> {
  await page.goto(path)
  await unlockIfLocked(page)
}

async function goOfflineAndUnlock(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(true)
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { name: 'Desbloquear dados offline' })).toBeVisible()
  await unlockIfLocked(page)
  await expect(page.getByRole('heading', { name: 'Transações', exact: true })).toBeVisible({ timeout: 20_000 })
}

/**
 * Switches "sincronizar automaticamente ao reconectar" through the real control.
 * Reconnecting is itself a replay trigger; these journeys need the first attempt
 * to be one the test presses, so the entry stays pending until then.
 */
async function setAutoReplay(page: Page, enabled: boolean): Promise<void> {
  await visit(page, '/settings')
  const toggle = page.getByLabel('Sincronizar automaticamente quando o Finora voltar a responder')
  if ((await toggle.isChecked()) !== enabled) await toggle.click()
  await expect(toggle).toBeChecked({ checked: enabled, timeout: 20_000 })
}

async function reconnect(context: BrowserContext, page: Page): Promise<void> {
  await context.setOffline(false)
  await visit(page, '/offline-sync')
  await expect(page.getByRole('heading', { name: 'Sincronização offline' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Sincronizar agora' })).toBeVisible({
    timeout: 20_000,
  })
}

/** Drains the queue and waits for it to be empty. */
async function syncNow(page: Page): Promise<void> {
  const button = page.getByRole('button', { name: 'Sincronizar agora' })
  if (await button.isEnabled().catch(() => false)) {
    await button.click()
  }
  await expect(page.getByRole('heading', { name: 'Nenhuma alteração pendente' })).toBeVisible({
    timeout: 30_000,
  })
}

async function createTransactionOffline(
  page: Page,
  description: string,
  amount: string,
  accountName?: string,
  queued = 1,
): Promise<void> {
  await visit(page, '/transactions')
  await page.getByRole('button', { name: /^(Nova transação|Começar )/ }).first().click()
  await page.getByLabel('Descrição', { exact: true }).fill(description)
  await page.getByLabel(/^Valor \(/).fill(amount)
  await page.getByLabel('Categoria', { exact: true }).selectOption({ index: 1 })
  if (accountName) {
    await page.getByLabel('Conta (opcional)').selectOption({ label: accountName })
  }
  await page.getByRole('button', { name: /Adicionar transação|Salvar/ }).first().click()
  // The count, not just the badge: a second entry must not be taken for the first.
  await expect(
    page.getByRole('link', { name: new RegExp(`^${queued} alteração\\(ões\\) offline`) }),
  ).toBeVisible({ timeout: 20_000 })
}

async function createBudgetOffline(page: Page, limit: string): Promise<void> {
  await visit(page, '/budgets')
  await page.getByRole('button', { name: /Novo orçamento/ }).first().click()
  await page.getByLabel('Categoria', { exact: true }).selectOption({ index: 1 })
  await page.getByLabel(/Limite/).fill(limit)
  await page.getByRole('button', { name: 'Criar orçamento' }).click()
  await expect(page.getByRole('link', { name: /alteração\(ões\) offline/ })).toBeVisible({
    timeout: 20_000,
  })
}

/* ---------- local helpers for this spec ---------- */

function monthParam(offset: number): string {
  const now = new Date()
  const target = new Date(now.getFullYear(), now.getMonth() + offset, 1)
  return `${target.getFullYear()}-${String(target.getMonth() + 1).padStart(2, '0')}`
}

/**
 * Every budget the server holds for the user across the months around today.
 *
 * Budgets are listed per month and the month the form defaulted to depends on
 * the browser's clock, so the neighbours are read too instead of trusting one
 * calendar reading to agree with another.
 */
async function serverBudgets(page: Page): Promise<unknown[]> {
  const found: unknown[] = []
  for (const offset of [-1, 0, 1]) {
    const response = await pageGet(page, `/budgets?month=${monthParam(offset)}`)
    expect(response.ok(), await response.text()).toBeTruthy()
    const body = (await response.json()) as { budgets: unknown[] }
    found.push(...body.budgets)
  }
  return found
}

interface ServerSettings {
  baseCurrency: string
  baseCurrencyChangeable: boolean
}

async function serverSettings(page: Page): Promise<ServerSettings> {
  const response = await pageGet(page, '/settings')
  expect(response.ok(), await response.text()).toBeTruthy()
  return (await response.json()) as ServerSettings
}

function baseCurrencySelect(page: Page) {
  return page.getByRole('combobox', { name: 'Moeda base' })
}

async function createAccount(
  page: Page,
  name: string,
  currency: 'USD' | 'JPY',
  openingBalance: number,
): Promise<void> {
  const response = await pagePost(page, '/accounts', {
    name,
    type: 'CHECKING',
    openingBalance,
    currency,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

test.describe('Moeda base e fila offline', () => {
  test('orçamento offline vira conflito quando outro dispositivo troca a moeda base e o descarte deixa o ledger vazio', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const identity = uniqueIdentity('base-conflict')
    const deviceA = await browser.newContext({ locale: 'pt-BR' })
    const deviceB = await browser.newContext({ locale: 'pt-BR' })
    try {
      const pageA = await deviceA.newPage()
      await registerAndEnableVault(pageA, identity)

      // Device A, offline: the budget is written under the base it can see (BRL).
      await goOfflineAndUnlock(deviceA, pageA)
      await createBudgetOffline(pageA, '800,00')
      // The first attempt has to be the one pressed below, not the reconnect's.
      await setAutoReplay(pageA, false)

      // Device B, online, same user: the server ledger is still empty, so the
      // change is allowed and goes through the real settings control.
      const pageB = await deviceB.newPage()
      await loginViaUi(pageB, identity)
      await pageB.goto('/settings')
      await baseCurrencySelect(pageB).selectOption('USD')
      await expect(
        pageB.getByRole('heading', { name: 'Confirmar troca da moeda base' }),
      ).toBeVisible()
      await pageB.getByRole('button', { name: 'Confirmar troca' }).click()
      await expect(pageB.getByText('Moeda base alterada para USD.')).toBeVisible()
      expect((await serverSettings(pageB)).baseCurrency).toBe('USD')

      // Device A reconnects and syncs: the budget is refused as a conflict.
      await reconnect(deviceA, pageA)
      await expect(pageA.getByRole('button', { name: 'Sincronizar agora' })).toBeEnabled({
        timeout: 20_000,
      })
      await pageA.getByRole('button', { name: 'Sincronizar agora' }).click()
      await expect(pageA.getByText('Conflito', { exact: true }).first()).toBeVisible({
        timeout: 20_000,
      })
      await expect(
        pageA.getByText('0 operação(ões) sincronizada(s), 1 conflito(s), 0 recusada(s).'),
      ).toBeVisible()
      await expect(pageA.getByText(/Orçamento · Criação/)).toBeVisible()

      // Nothing was written under the wrong currency.
      expect(await serverBudgets(pageA)).toEqual([])

      await pageA.getByRole('button', { name: /^Resolver conflito:/ }).click()
      await expect(
        pageA.getByText(
          'Esta operação foi criada offline com a moeda base BRL, mas a moeda base atual é USD.',
          { exact: false },
        ),
      ).toBeVisible()
      // Re-entering the values or dropping the operation are the only ways out:
      // there is no server value to keep and no safe way to apply the old one.
      await expect(pageA.getByRole('button', { name: 'Editar e tentar de novo' })).toBeVisible()
      await expect(pageA.getByRole('button', { name: 'Descartar minha alteração' })).toBeVisible()
      await expect(pageA.getByRole('button', { name: 'Aplicar minha alteração' })).toHaveCount(0)
      await expect(pageA.getByRole('button', { name: 'Manter o do Finora' })).toHaveCount(0)

      await pageA.getByRole('button', { name: 'Descartar minha alteração' }).click()
      await expect(pageA.getByRole('heading', { name: 'Nenhuma alteração pendente' })).toBeVisible()

      // The base stays what device B chose, and the ledger is still empty, so
      // the base is still changeable.
      const settings = await serverSettings(pageA)
      expect(settings.baseCurrency).toBe('USD')
      expect(settings.baseCurrencyChangeable).toBe(true)
      expect(await serverBudgets(pageA)).toEqual([])

      await visit(pageA, '/settings')
      await expect(baseCurrencySelect(pageA)).toHaveValue('USD')
    } finally {
      await deviceA.close()
      await deviceB.close()
    }
  })

  test('alteração offline pendente neste dispositivo bloqueia a troca e o dado sincronizado a bloqueia de vez', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const identity = uniqueIdentity('base-pending')
    const context = await browser.newContext({ locale: 'pt-BR' })
    try {
      const page = await context.newPage()
      await registerAndEnableVault(page, identity)
      expect((await serverSettings(page)).baseCurrencyChangeable).toBe(true)

      await goOfflineAndUnlock(context, page)
      await createTransactionOffline(page, 'Pendente da moeda base', '25,00')
      await setAutoReplay(page, false)

      // Online again, with the copy open and the entry still queued. The copy
      // is unlocked in the sync centre and the settings screen is reached by
      // navigating inside the app: a reload would drop the in-memory key and
      // the device would only know it holds something unreadable.
      await reconnect(context, page)
      await goTo(page, 'Configurações')
      await expect(page.getByRole('heading', { name: 'Configurações' })).toBeVisible()

      const select = baseCurrencySelect(page)
      await expect(select).toHaveAttribute('aria-disabled', 'true', { timeout: 20_000 })
      await expect(page.getByText(PENDING_REASON)).toBeVisible()
      // The reason is not decoration beside the control: it is its description.
      await expect(select).toHaveAccessibleDescription(
        /Há 1 alteração offline não sincronizada\. Sincronize antes de trocar a moeda base\./,
      )

      // Playwright reads aria-disabled as disabled, so the control cannot be
      // driven; no confirmation is offered and the server base is untouched.
      await expect(select).toBeDisabled()
      await expect(select).toHaveValue('BRL')
      await expect(page.getByRole('button', { name: 'Confirmar troca' })).toHaveCount(0)
      expect((await serverSettings(page)).baseCurrency).toBe('BRL')

      // The way out is the sync centre, named in the reason itself.
      await page
        .getByRole('region', { name: 'Moeda base' })
        .getByRole('link', { name: 'Abrir central de sincronização' })
        .click()
      await expect(page.getByRole('heading', { name: 'Sincronização offline' })).toBeVisible()
      await syncNow(page)

      // Now the server holds a transaction, and no action of the user's lifts that.
      const created = await pageGet(
        page,
        `/transactions?search=${encodeURIComponent('Pendente da moeda base')}`,
      )
      expect(created.ok(), await created.text()).toBeTruthy()
      const body = (await created.json()) as { content: { description: string }[] }
      expect(body.content.map((row) => row.description)).toContain('Pendente da moeda base')
      const settings = await serverSettings(page)
      expect(settings.baseCurrencyChangeable).toBe(false)
      expect(settings.baseCurrency).toBe('BRL')

      await goTo(page, 'Configurações')
      await expect(baseCurrencySelect(page)).toHaveAttribute('aria-disabled', 'true', {
        timeout: 20_000,
      })
      await expect(page.getByText(BLOCKED_REASON)).toBeVisible()
      await expect(page.getByText(PENDING_REASON)).toHaveCount(0)
      await expect(baseCurrencySelect(page)).toHaveAccessibleDescription(
        /A moeda base não pode mais ser trocada: já existem dados registrados nela\./,
      )
    } finally {
      await context.close()
    }
  })

  test('transação com conta mantém a própria moeda e sincroniza sem conflito diante de uma troca recusada', async ({
    browser,
  }) => {
    test.setTimeout(240_000)
    const identity = uniqueIdentity('base-account')
    const context = await browser.newContext({ locale: 'pt-BR' })
    try {
      const page = await context.newPage()
      await registerViaUi(page, identity)
      // Created before the offline copy so the copy knows both accounts, which
      // is what lets the form offer them with no connection.
      await createAccount(page, 'Conta Dólar', 'USD', 1000)
      await createAccount(page, 'Conta Iene', 'JPY', 100000)
      await enableVault(page)

      await goOfflineAndUnlock(context, page)
      await createTransactionOffline(page, 'Hospedagem em dólar', '80,00', 'Conta Dólar')
      await createTransactionOffline(page, 'Passagem em iene', '5000', 'Conta Iene', 2)
      await setAutoReplay(page, false)
      await context.setOffline(false)

      // Someone tries to change the base while these entries wait. Accounts
      // already exist, so the server refuses and nothing is reinterpreted.
      const attempt = await pagePut(page, '/settings', {
        baseCurrency: 'USD',
        minimumCashBuffer: 0,
        maxInstallmentCommitmentRatio: 0.3,
        monthlyOpportunityRate: 0,
        budgetWarningThreshold: 0.8,
      })
      expect(attempt.status()).toBe(422)
      expect(((await attempt.json()) as { code: string }).code).toBe(
        'BASE_CURRENCY_CHANGE_BLOCKED',
      )
      expect((await serverSettings(page)).baseCurrency).toBe('BRL')

      // Both name an account, so neither depends on the base: applied, no conflict.
      await visit(page, '/offline-sync')
      await expect(page.getByRole('button', { name: 'Sincronizar agora' })).toBeEnabled({
        timeout: 20_000,
      })
      await page.getByRole('button', { name: 'Sincronizar agora' }).click()
      // The result line reports the last pass only, so the proof is the empty queue.
      await expect(page.getByRole('heading', { name: 'Nenhuma alteração pendente' })).toBeVisible({
        timeout: 30_000,
      })
      await expect(page.getByText('Conflito', { exact: true })).toHaveCount(0)

      // Each keeps its own account's currency, read as the person reads it. The
      // yen has no centavos, so a ",00" there would be a wrong number.
      await visit(page, '/transactions')
      const dollar = page.getByRole('listitem').filter({ hasText: 'Hospedagem em dólar' })
      await expect(dollar).toContainText(/US\$\s80,00/)
      await expect(dollar).not.toContainText('R$')
      const yen = page.getByRole('listitem').filter({ hasText: 'Passagem em iene' })
      await expect(yen).toContainText(/JP¥\s5\.000/)
      await expect(yen).not.toContainText(/JP¥\s5\.000,/)
      await expect(yen).not.toContainText('R$')

      // And the base is now locked for good, in the control as in the server.
      const settings = await serverSettings(page)
      expect(settings.baseCurrency).toBe('BRL')
      expect(settings.baseCurrencyChangeable).toBe(false)
      await visit(page, '/settings')
      await expect(baseCurrencySelect(page)).toHaveAttribute('aria-disabled', 'true', {
        timeout: 20_000,
      })
      await expect(page.getByText(BLOCKED_REASON)).toBeVisible()
    } finally {
      await context.close()
    }
  })
})
