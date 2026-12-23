import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { pageGet, pagePost, registerViaUi, uniqueIdentity } from './helpers.ts'

/**
 * Converted balances end to end (FX-S5), against the real stack.
 *
 * <p>A user holding reais and dollars first sees native amounts and a way to
 * register the missing quotation; after seeding a rate through the public API
 * the same screens show the converted figure and the quotation behind it. The
 * quotation date is two days before the API's own "today", so the run does not
 * depend on the calendar or on the machine's time zone.
 *
 * <p>The characters Intl puts between a symbol and its digits are NBSPs, so the
 * amounts are matched with `\s` and never typed with a literal space.
 */

async function createAccount(page: Page, name: string, currency: string, openingBalance: number) {
  const response = await pagePost(page, '/accounts', {
    name,
    type: 'CHECKING',
    openingBalance,
    currency,
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

function daysAgo(days: number): { iso: string; display: string } {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() - days)
  const iso = date.toISOString().slice(0, 10)
  const [year, month, day] = iso.split('-')
  return { iso, display: `${day}/${month}/${year}` }
}

test('sem cotação o saldo fica em cada moeda, com o caminho para cadastrá-la; com ela, aparece convertido', async ({
  page,
}) => {
  await registerViaUi(page)
  await createAccount(page, 'Conta em reais', 'BRL', 8000)
  await createAccount(page, 'Conta em dólares', 'USD', 1200)

  // Without a quotation: native amounts, no invented sum, a link to fix it.
  await page.goto('/accounts')
  const panel = page.getByRole('region', { name: 'Saldo das contas ativas' })
  await expect(panel).toContainText(/R\$\s8\.000,00/)
  await expect(panel).toContainText(/US\$\s1\.200,00/)
  await expect(panel).toContainText('falta cotação de USD para BRL')
  await expect(panel).not.toContainText(/9\.200/)
  await expect(panel).not.toContainText(/convertido à taxa/)

  // The link leads to the quotations screen.
  await panel.getByRole('link', { name: /Cadastrar cotações/ }).click()
  await expect(page).toHaveURL(/\/exchange-rates$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Câmbio' })).toBeVisible()

  // Register the quotation through the public API, then look again.
  const rateDay = daysAgo(2)
  const seeded = await pagePost(page, '/exchange-rates', {
    from: 'USD',
    to: 'BRL',
    rateDate: rateDay.iso,
    rate: '5.20',
  })
  expect(seeded.status()).toBe(201)

  // 8.000 + 1.200 USD x 5,20 = 14.240.
  await page.goto('/accounts')
  const converted = page.getByRole('region', { name: 'Saldo das contas ativas' })
  await expect(converted).toContainText(/R\$\s14\.240,00/)
  await expect(converted).toContainText(`convertido à taxa 5,20 de ${rateDay.display}`)
  await expect(converted.getByRole('link', { name: /Cadastrar cotações/ })).toHaveCount(0)

  // The dashboard headline agrees with the accounts screen.
  await page.goto('/month-summary')
  const balances = page.getByRole('region', { name: 'Saldo das contas' })
  await expect(balances).toContainText(/Total convertido para reais/)
  await expect(balances).toContainText(/R\$\s14\.240,00/)
  // Each currency keeps its own row, in its own value.
  await expect(balances).toContainText(/R\$\s8\.000,00/)
  await expect(balances).toContainText(/US\$\s1\.200,00/)
  // The quotation behind the converted figure is in the folded notes under the page.
  const notes = page.locator('details', { hasText: 'Notas de conversão e comparação' })
  await notes.getByText('Notas de conversão e comparação').click()
  await expect(notes).toContainText(`convertido à taxa 5,20 de ${rateDay.display}`)
})

test('um usuário só com reais não vê nota de conversão', async ({ page }) => {
  await registerViaUi(page)
  await createAccount(page, 'Conta em reais', 'BRL', 2500)

  await page.goto('/accounts')
  const panel = page.getByRole('region', { name: 'Saldo das contas ativas' })
  await expect(panel).toContainText(/R\$\s2\.500,00/)
  await expect(panel).not.toContainText('convertido')
  await expect(panel.getByRole('link', { name: /Cadastrar cotações/ })).toHaveCount(0)
})

/**
 * Visual QA of the converted states of the dashboard and the accounts screen.
 *
 * <p>Capture only, never part of a normal run. Run explicitly, against an
 * isolated database, with:
 *   $env:VISUAL_QA = "1"; npx playwright test e2e/dashboard-converted.spec.ts -g "visual"
 *
 * <p>One user per theme goes through three states, in this order, so every frame
 * shows what it claims (asserted before the shutter, not judged afterwards):
 *   base         reais only: no conversion note, no link;
 *   sem-cotacao  a dollar account, a dollar income and a euro expense, no quotation:
 *                native amounts and the link to register one;
 *   convertido   USD→BRL registered: the balance and the income converted, and the
 *                euro expense still without a rate (a partial month result).
 * 2 screens x 3 states x 2 viewports x 2 themes = 24 frames in
 * `qa-screenshots/dashboard-converted`.
 */
test.describe('visual', () => {
  const OUT = '../../qa-screenshots/dashboard-converted'

  const VIEWPORTS = [
    { name: '1440x900', width: 1440, height: 900 },
    { name: '390x844', width: 390, height: 844 },
  ]

  const THEMES = ['light', 'dark'] as const
  type Theme = (typeof THEMES)[number]

  async function themedContext(browser: Browser, theme: Theme): Promise<BrowserContext> {
    const context = await browser.newContext({
      locale: 'pt-BR',
      colorScheme: theme,
      reducedMotion: 'reduce',
      viewport: { width: VIEWPORTS[0].width, height: VIEWPORTS[0].height },
    })
    await context.addInitScript((value) => {
      localStorage.setItem('finora.theme', value as string)
    }, theme)
    return context
  }

  /** The machine's own calendar day, `offset` days back (the API shares the machine). */
  function day(offset: number): string {
    const date = new Date()
    date.setDate(date.getDate() - offset)
    const month = String(date.getMonth() + 1).padStart(2, '0')
    const dom = String(date.getDate()).padStart(2, '0')
    return `${date.getFullYear()}-${month}-${dom}`
  }

  async function categoryNamed(page: Page, type: 'INCOME' | 'EXPENSE', name: string) {
    const categories = await (await pageGet(page, `/categories?type=${type}`)).json()
    return (categories as Array<{ id: number; name: string }>).find((entry) => entry.name === name)!
  }

  async function transaction(
    page: Page,
    type: 'INCOME' | 'EXPENSE',
    categoryName: string,
    amount: number,
    currency: string,
  ) {
    const category = await categoryNamed(page, type, categoryName)
    const response = await pagePost(page, '/transactions', {
      type,
      amount,
      description: type === 'INCOME' ? 'Receita do mês' : 'Despesa do mês',
      date: day(0),
      categoryId: category.id,
      currency,
    })
    expect(response.ok(), await response.text()).toBeTruthy()
  }

  type State = 'base' | 'sem-cotacao' | 'convertido'

  interface Screen {
    name: 'dashboard' | 'accounts'
    path: string
    /** Proves the screen shows the state the frame claims. */
    ready: (page: Page, state: State) => Promise<void>
  }

  const SCREENS: Screen[] = [
    {
      name: 'dashboard',
      path: '/month-summary',
      async ready(page, state) {
        const hero = page.getByRole('region', { name: 'Saldo das contas' })
        const stats = page.getByRole('region', { name: 'Resultado do mês' })
        await expect(hero).toBeVisible()
        await expect(stats).toBeVisible()
        if (state === 'base') {
          await expect(hero).toContainText(/R\$\s8\.000,00/)
          await expect(page.getByRole('link', { name: /Cadastrar cotações|Informar cotação/ })).toHaveCount(0)
          await expect(page.getByText(/convertido à taxa/)).toHaveCount(0)
        } else if (state === 'sem-cotacao') {
          await expect(hero).toContainText('Falta a cotação do dólar (USD) para somar tudo em reais.')
          await expect(hero.getByRole('link', { name: /Informar cotação/ })).toBeVisible()
          await expect(stats).toContainText(/US\$\s1\.000,00/)
          await expect(stats.getByRole('link', { name: /Cadastrar cotações/ }).first()).toBeVisible()
          await expect(page.getByText(/convertido à taxa/)).toHaveCount(0)
        } else {
          // 8.000 + 1.200 USD x 5,20 = 14.240.
          await expect(hero).toContainText(/R\$\s14\.240,00/)
          // The quotations behind the converted figures live in the folded notes.
          await expect(
            page.locator('details', { hasText: 'Notas de conversão e comparação' }),
          ).toContainText('convertido à taxa 5,20')
          await expect(stats).toContainText(/R\$\s5\.200,00/)
          // The euro expense has no quotation: it keeps its native amount and a link.
          await expect(stats).toContainText('falta cotação de EUR para BRL')
          await expect(stats.getByRole('link', { name: /Cadastrar cotações/ }).first()).toBeVisible()
        }
      },
    },
    {
      name: 'accounts',
      path: '/accounts',
      async ready(page, state) {
        const panel = page.getByRole('region', { name: 'Saldo das contas ativas' })
        await expect(panel).toBeVisible()
        if (state === 'base') {
          await expect(panel).toContainText(/R\$\s8\.000,00/)
          await expect(panel.getByRole('link')).toHaveCount(0)
        } else if (state === 'sem-cotacao') {
          await expect(panel).toContainText(/US\$\s1\.200,00/)
          await expect(panel).toContainText('falta cotação de USD para BRL')
          await expect(panel.getByRole('link', { name: /Cadastrar cotações/ })).toBeVisible()
        } else {
          await expect(panel).toContainText(/R\$\s14\.240,00/)
          await expect(panel).toContainText('convertido à taxa 5,20')
          await expect(panel.getByRole('link')).toHaveCount(0)
        }
      },
    },
  ]

  async function capture(page: Page, state: State, theme: Theme): Promise<void> {
    for (const viewport of VIEWPORTS) {
      await page.setViewportSize({ width: viewport.width, height: viewport.height })
      for (const screen of SCREENS) {
        const where = `${screen.name} / ${state} @ ${viewport.name} / ${theme}`
        await page.goto(screen.path)
        // At phone width the shell's nav lives in a drawer that can cover the
        // content. Escape closes it, and is a no-op when it is shut.
        await page.keyboard.press('Escape')
        await screen.ready(page, state)
        await page.waitForLoadState('networkidle')

        await expect(page.locator('html'), where).toHaveAttribute('data-theme', theme)
        expect(await page.evaluate(() => window.innerWidth), where).toBe(viewport.width)
        await expect(page.locator('.skeleton'), where).toHaveCount(0, { timeout: 15_000 })

        // No hover state photographed as the resting one; fonts settled.
        await page.mouse.move(0, 0)
        await page.evaluate(async () => {
          await document.fonts.ready
        })

        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(overflow, `rolagem horizontal da página em ${where}`).toBeLessThanOrEqual(1)

        await page.screenshot({
          path: `${OUT}/${screen.name}-${state}-${viewport.name}-${theme}.png`,
          fullPage: true,
        })
      }
    }
  }

  for (const theme of THEMES) {
    test(`visual: dashboard e contas, convertido (${theme})`, async ({ browser }) => {
      test.skip(!process.env.VISUAL_QA, 'Somente com VISUAL_QA=1')
      test.setTimeout(300_000)
      const context = await themedContext(browser, theme)
      const page = await context.newPage()
      page.setDefaultTimeout(20_000)
      await registerViaUi(page, uniqueIdentity(`qa-convertido-${theme}`))

      // 1. Reais only: nothing to convert, nothing to explain.
      await createAccount(page, 'Conta em reais', 'BRL', 8000)
      await capture(page, 'base', theme)

      // 2. Dollars and euros appear, with no quotation yet.
      await createAccount(page, 'Conta em dólares', 'USD', 1200)
      await transaction(page, 'INCOME', 'Salário', 1000, 'USD')
      await transaction(page, 'EXPENSE', 'Alimentação', 300, 'EUR')
      await capture(page, 'sem-cotacao', theme)

      // 3. USD→BRL registered; EUR still has no rate.
      const seeded = await pagePost(page, '/exchange-rates', {
        from: 'USD',
        to: 'BRL',
        rateDate: day(1),
        rate: '5.20',
      })
      expect(seeded.status()).toBe(201)
      await capture(page, 'convertido', theme)
      await context.close()
    })
  }
})
