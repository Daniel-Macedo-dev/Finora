import { expect, test, type Page } from '@playwright/test'
import { createAccount, isoFromToday, seedStatement } from './home-seed.ts'
import { pageGet, pagePost, registerViaUi } from './helpers.ts'

/**
 * Captures of the first screen in its states. Opt-in, like the other visual
 * suites: VISUAL_QA=1. Images go to HOME_SHOTS_DIR or `qa-screenshots`.
 */
const OUT = process.env.HOME_SHOTS_DIR ?? 'qa-screenshots'

test.skip(!process.env.VISUAL_QA, 'capturas só com VISUAL_QA=1')
test.setTimeout(180_000)
// The failed-forecast capture answers the request itself.
test.use({ serviceWorkers: 'block' })
// Native date fields follow the browser's own language, not the page's.
test.use({ locale: 'pt-BR', launchOptions: { args: ['--lang=pt-BR'] } })

const VIEWS = [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]

async function shoot(page: Page, state: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
    for (const size of VIEWS) {
      await page.setViewportSize(size)
      await page.evaluate(() => window.dispatchEvent(new Event('resize')))
      await page.waitForTimeout(250)
      await page.screenshot({ path: `${OUT}/${state}_${size.width}_${theme}.png` })
    }
  }
  await page.setViewportSize(VIEWS[0])
  await page.emulateMedia({ colorScheme: 'light' })
}

/** The same page part way down, for both the new screen and the old one. */
async function scrollFrames(page: Page, name: string) {
  for (const theme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: 'reduce' })
    for (const size of VIEWS) {
      await page.setViewportSize(size)
      for (const percent of [25, 55, 85]) {
        await page.evaluate((part) => {
          window.scrollTo(0, Math.round((document.documentElement.scrollHeight - window.innerHeight) * part))
        }, percent / 100)
        await page.waitForTimeout(150)
        await page.screenshot({ path: `${OUT}/${name}-scroll${percent}_${size.width}_${theme}.png` })
      }
      await page.evaluate(() => window.scrollTo(0, 0))
    }
  }
  await page.setViewportSize(VIEWS[0])
  await page.emulateMedia({ colorScheme: 'light' })
}

const plan = (page: Page) => page.getByRole('article', { name: 'Plano de saúde familiar' })
const invoice = (page: Page) => page.getByRole('article', { name: /Cartão Azul/ })
const openRow = (page: Page, name: string | RegExp) => page.getByRole('article', { name }).locator('[data-bill]').click()

async function shootPhone(page: Page, name: string) {
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
  await page.setViewportSize(VIEWS[1])
  await page.screenshot({ path: `${OUT}/${name}_390_light.png` })
  await page.setViewportSize(VIEWS[0])
}

/**
 * Words on the first screen: a run of letters, or a figure with its R$.
 * Text a sighted person does not see is left out.
 */
async function words(page: Page): Promise<number> {
  return page.evaluate(() => {
    const WORD = /R\$\s?\d[\d.]*(?:,\d+)?|\d+(?:[./,]\d+)*|\p{L}+(?:-\p{L}+)*/gu
    const seen = (rect: DOMRect) => {
      const x = rect.left + rect.width / 2
      const y = rect.top + rect.height / 2
      return rect.width > 1 && x > 0 && x < innerWidth && y > 0 && y < innerHeight
    }
    const hidden = 'script,style,select,.visually-hidden,.shell-goto-label,[hidden]'
    const found: string[] = []
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const element = node.parentElement!
      // On a wide screen the glass is hidden and the label is the visible name.
      const label = element.matches('.shell-goto-label') && innerWidth >= 640
      if (!node.textContent!.trim() || (!label && element.closest(hidden)) || !element.checkVisibility()) continue
      const range = document.createRange()
      range.selectNodeContents(node)
      if (seen(range.getBoundingClientRect())) found.push(node.textContent!)
    }
    for (const field of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input,select')) {
      if (!field.checkVisibility() || !seen(field.getBoundingClientRect())) continue
      found.push(field instanceof HTMLSelectElement ? (field.selectedOptions[0]?.text ?? '') : field.value || field.placeholder)
    }
    return found.reduce((total, text) => total + (text.replace(/\u00a0/g, ' ').match(WORD) ?? []).length, 0)
  })
}

test.describe('from the offline copy', () => {
  // Reopening with no network needs the service worker.
  test.use({ serviceWorkers: 'allow' })

  test('the statement opens and says it cannot answer', async ({ page }) => {
    const password = 'senha-offline-sintetica'
    await registerViaUi(page)
    await seedStatement(page)
    await page.goto('/settings')
    await page.getByLabel('Senha offline (mínimo de 12 caracteres)').fill(password)
    await page.getByLabel('Confirmar senha offline').fill(password)
    await page.getByRole('button', { name: 'Ativar acesso offline neste computador' }).click()
    await expect(page.getByText('Acesso offline ativado neste computador.')).toBeVisible({ timeout: 20_000 })
    await page.goto('/dashboard')
    await expect(plan(page)).toBeVisible()
    await page.evaluate(async () => Boolean(await navigator.serviceWorker.ready))

    await page.context().setOffline(true)
    await page.reload()
    await page.getByLabel('Senha offline').fill(password)
    await page.getByRole('button', { name: 'Desbloquear', exact: true }).click()
    await expect(page.getByText(/Dados salvos em/)).toBeVisible()
    await expect(page.getByText(/Para anotar, use “Anotar gasto” no topo/)).toBeVisible()
    await shoot(page, 'offline-copy')
  })
})

test('the statement in its states', async ({ page }) => {
  await registerViaUi(page)
  await page.goto('/dashboard')
  await expect(page.getByRole('link', { name: 'Cadastrar a primeira conta' })).toBeVisible()
  await shoot(page, 'empty')

  await seedStatement(page)
  await page.goto('/dashboard')
  await expect(plan(page)).toBeVisible()
  await expect(page.getByRole('button', { name: 'provisório' })).toBeVisible()
  await expect(page.getByText('Corrida de aplicativo')).toBeAttached()
  for (const [size, most] of [[VIEWS[0], 120], [VIEWS[1], 92]] as const) {
    await page.setViewportSize(size)
    await page.waitForTimeout(250)
    const count = await words(page)
    console.log(`words on the first screen at ${size.width}: ${count}`)
    expect.soft(count, `${size.width}`).toBeLessThanOrEqual(most)
  }
  await page.setViewportSize(VIEWS[0])
  await shoot(page, 'opening')
  await scrollFrames(page, 'new')

  // The header once the entry line has left the screen: the window is as short
  // as it takes for the end of the page to leave the line above it.
  await page.getByRole('button', { name: 'Lançamentos antigos' }).click()
  for (const size of VIEWS) {
    await page.setViewportSize(size)
    const height = await page.evaluate(() => {
      const line = document.querySelector('.home-write')!.getBoundingClientRect().bottom + window.scrollY
      return Math.min(500, Math.floor(document.documentElement.scrollHeight - line) + 40)
    })
    await page.setViewportSize({ width: size.width, height })
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    await expect(page.getByRole('button', { name: 'Anotar gasto' })).toBeInViewport()
    await page.screenshot({ path: `${OUT}/anotar-gasto_${size.width}_light.png` })
    await page.evaluate(() => window.scrollTo(0, 0))
  }
  await page.setViewportSize(VIEWS[0])
  await page.reload()
  await expect(plan(page)).toBeVisible()

  await openRow(page, 'Plano de saúde familiar')
  await shoot(page, 'bill-open')
  await openRow(page, 'Aluguel do apartamento')
  await expect(page.getByRole('button', { name: /É esse: ligar/ })).toBeVisible()
  await shootPhone(page, 'maybe-recorded-open')
  await openRow(page, 'Aluguel do apartamento')
  await page.getByRole('button', { name: 'provisório' }).click()
  await shootPhone(page, 'provisional-open')
  await page.reload()
  await expect(plan(page)).toBeVisible()

  await page.goto('/month-summary')
  await expect(page.getByRole('heading', { name: 'Resumo do mês' })).toBeVisible()
  await page.waitForTimeout(800)
  await shoot(page, 'old-overview')
  await scrollFrames(page, 'old-overview')
  await page.goto('/dashboard')

  await openRow(page, 'Plano de saúde familiar')
  await plan(page).getByRole('button', { name: 'Ainda não' }).click()
  await plan(page).getByLabel('Vou pagar em').fill(isoFromToday(5))
  await shoot(page, 'in-use')
  await openRow(page, /Cartão Azul/)
  await invoice(page).getByRole('button', { name: /Registrar pagamento de/ }).click()
  await shoot(page, 'pay-form')
  await page.reload()

  await openRow(page, 'Plano de saúde familiar')
  await plan(page).getByRole('button', { name: /Paguei: lançar/ }).click()
  await expect(plan(page).getByRole('button', { name: 'Desfazer' })).toBeVisible()
  // The shots are of the new figures: the reads after the answer have to be back.
  await expect(page.getByRole('button', { name: 'Notificações: 2 não lidas' })).toBeVisible()
  await expect(page.locator('.home')).not.toContainText(/atualizando/i)
  await expect(page.getByRole('heading', { level: 1 })).toContainText(/5\.582,50/)
  await shoot(page, 'recorded')

  await page.route('**/api/forecast**', (route) => route.fulfill({ status: 500, json: { detail: 'falha' } }))
  await page.reload()
  await expect(page.getByTestId('lead')).toContainText('A previsão não carregou', { timeout: 20_000 })
  await shoot(page, 'error')
  await page.unroute('**/api/forecast**')

  // Nothing pending: every waiting bill answered through the API.
  const forecast = await (await pageGet(page, '/forecast?days=30')).json()
  for (const event of forecast.events) {
    if (event.dueStatus === 'AHEAD') continue
    if (event.commitmentId && event.scheduledDate) {
      await pagePost(page, `/commitments/${event.commitmentId}/occurrences/${event.scheduledDate}/skip`, {})
    } else if (event.invoiceId) {
      await pagePost(page, `/credit-cards/${event.creditCardId}/invoices/${event.invoiceId}/payments`, {
        accountId: event.accountId,
        amount: Math.abs(event.amount),
        paidOn: isoFromToday(0),
      })
    }
  }
  await page.reload()
  await expect(page.getByTestId('lead')).toContainText('Nenhuma conta esperando')
  await shoot(page, 'nothing-pending')

  await createAccount(page, 'Libras', 565, 'GBP')
  await page.reload()
  await expect(page.getByRole('link', { name: 'Informar cotação' })).toBeVisible()
  await shoot(page, 'missing-rate')

  await page.context().setOffline(true)
  await expect(page.getByRole('button', { name: 'Tentar novamente' }).first()).toBeVisible()
  await shoot(page, 'offline')
  await page.context().setOffline(false)
})
