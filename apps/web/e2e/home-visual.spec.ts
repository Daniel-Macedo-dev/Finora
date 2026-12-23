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
    await page.getByRole('button', { name: 'Ativar acesso offline neste dispositivo' }).click()
    await expect(page.getByText('Acesso offline ativado neste dispositivo.')).toBeVisible({ timeout: 20_000 })
    await page.goto('/dashboard')
    await expect(plan(page)).toBeVisible()
    await page.evaluate(async () => Boolean(await navigator.serviceWorker.ready))

    await page.context().setOffline(true)
    await page.reload()
    await page.getByLabel('Senha offline').fill(password)
    await page.getByRole('button', { name: 'Desbloquear', exact: true }).click()
    await expect(page.getByText(/Dados salvos em/)).toBeVisible()
    await expect(plan(page)).toContainText('Responder precisa de conexão.')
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
  await expect(page.getByRole('button', { name: /Sim, é o de/ })).toBeVisible()
  await shoot(page, 'opening')
  await scrollFrames(page, 'new')
  // With bills waiting, today's writing line is in the first screen, above the ruler.
  for (const size of VIEWS) {
    await page.setViewportSize(size)
    await page.evaluate(() => window.scrollTo(0, 0))
    const line = await page.getByRole('textbox', { name: 'Gastei' }).boundingBox()
    const ruler = await page.getByRole('region', { name: 'Régua dos dias' }).boundingBox()
    expect(line!.y + line!.height, `${size.width}`).toBeLessThanOrEqual(ruler!.y)
  }
  await page.setViewportSize(VIEWS[0])
  // The open ruler, with its marks and balance stretches.
  await page.getByTestId('day-line').click()
  await shoot(page, 'ruler-open')
  await page.reload()
  await expect(plan(page)).toBeVisible()

  await page.goto('/month-summary')
  await expect(page.getByRole('heading', { name: 'Visão geral' })).toBeVisible()
  await page.waitForTimeout(800)
  await shoot(page, 'old-overview')
  await scrollFrames(page, 'old-overview')
  await page.goto('/dashboard')

  await expect(page.getByText('Corrida de aplicativo')).toBeVisible()
  const slider = page.getByRole('slider', { name: 'Dia do extrato' })
  await slider.focus()
  for (let step = 0; step < 14; step += 1) await page.keyboard.press('ArrowRight')
  await expect(page.locator('li[data-chosen-mark]')).toBeInViewport()
  await shoot(page, 'future-day')
  await page.reload()

  await plan(page).getByRole('button', { name: 'Ainda não' }).click()
  await plan(page).getByLabel('Vou pagar em').fill(isoFromToday(5))
  await page.getByRole('article', { name: /Cartão Azul/ }).getByRole('button', { name: /Registrar pagamento de/ }).click()
  await shoot(page, 'in-use')
  await page.reload()

  await plan(page).getByRole('button', { name: /Sim, lançar/ }).click()
  await expect(plan(page).getByRole('button', { name: 'Desfazer' })).toBeVisible()
  // The answer reaches the sentence without a reload.
  await expect(page.getByTestId('lead')).toContainText('2 contas esperam')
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
