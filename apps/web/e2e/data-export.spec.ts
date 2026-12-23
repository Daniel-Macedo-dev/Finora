import { readFile } from 'node:fs/promises'
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Download,
  type Page,
} from '@playwright/test'
import { categoryId, pagePost, registerViaUi, uniqueIdentity } from './helpers.ts'

/**
 * The data-export block in Configurações, end to end. Every test registers its
 * own user, so the ledger it exports is its own; transactions are created
 * through the public API, with synthetic descriptions only. The files are the
 * ones the browser actually downloads: what the server wrote is what is read.
 */

const CSV_HEADER_START = 'id,type,amount,currency,description,date'

const DOWNLOAD_BUTTONS = [
  'Baixar Transações (CSV)',
  'Baixar Contas (CSV)',
  'Baixar Categorias (CSV)',
  'Baixar Cartões de crédito (CSV)',
  'Baixar Metas (CSV)',
  'Baixar Lista de desejos (CSV)',
  'Baixar tudo (JSON)',
]

const JSON_SET_KEYS = [
  'transactions',
  'accounts',
  'categories',
  'creditCards',
  'goals',
  'wishlist',
  'exchangeRates',
]

const iso = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`

function daysAgo(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return iso(date)
}

async function addTransaction(page: Page, description: string, amount: number) {
  const response = await pagePost(page, '/transactions', {
    type: 'EXPENSE',
    amount,
    description,
    date: daysAgo(2),
    categoryId: await categoryId(page.request, 'Alimentação', 'EXPENSE'),
    currency: 'BRL',
  })
  expect(response.ok(), await response.text()).toBeTruthy()
}

async function openExportSection(page: Page) {
  await page.goto('/settings')
  const section = page.getByRole('region', { name: 'Exportar dados' })
  await expect(section).toBeVisible()
  return section
}

async function downloadFrom(page: Page, buttonName: string): Promise<Download> {
  const section = page.getByRole('region', { name: 'Exportar dados' })
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    section.getByRole('button', { name: buttonName }).click(),
  ])
  return download
}

async function textOf(download: Download): Promise<string> {
  const path = await download.path()
  return readFile(path, 'utf-8')
}

test('mostra o aviso de arquivo sem criptografia e os sete downloads', async ({ page }) => {
  await registerViaUi(page, uniqueIdentity('exp'))
  const section = await openExportSection(page)

  const notice = section.getByRole('note')
  await expect(notice).toContainText('não é criptografado')
  await expect(notice).toContainText('texto simples')

  // The notice comes before the buttons and is what each of them is described by.
  const buttons = section.getByRole('button')
  await expect(buttons).toHaveCount(7)
  for (const name of DOWNLOAD_BUTTONS) {
    const button = section.getByRole('button', { name })
    await expect(button).toBeVisible()
    await expect(button).toBeEnabled()
    await expect(button).toHaveAccessibleDescription(/não é criptografado/)
  }
  const noticeBox = await notice.boundingBox()
  const firstButtonBox = await buttons.first().boundingBox()
  expect(noticeBox!.y).toBeLessThan(firstButtonBox!.y)

  // The JSON says what it leaves out, so a partial file never passes for the whole.
  await expect(section.getByText(/Ainda não entram: .*orçamentos/)).toBeVisible()
  await expect(section.getByText(/schemaVersion: 1/)).toBeVisible()
})

test('o índice de Configurações leva à seção de exportação', async ({ page }) => {
  await registerViaUi(page, uniqueIdentity('exp-nav'))
  await page.goto('/settings')

  await page
    .getByRole('navigation', { name: 'Seções de configurações' })
    .getByRole('link', { name: 'Exportar dados' })
    .click()

  await expect(page).toHaveURL(/#settings-exportar$/)
  await expect(page.getByRole('heading', { level: 2, name: 'Exportar dados' })).toBeInViewport()
})

test('a seção clicada fica no topo quando o que está acima termina de carregar', async ({
  page,
  context,
}) => {
  await registerViaUi(page, uniqueIdentity('exp-late'))

  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  // context.route, not page.route: the service worker would hide the request from the page.
  await context.route(/\/api\/(settings|notification-preferences)$/, async (route) => {
    await held
    await route.continue()
  })
  await page.goto('/settings')
  // Still loading: what is above the section has not taken its final height.
  await expect(page.locator('.skeleton').first()).toBeVisible()

  await page
    .getByRole('navigation', { name: 'Seções de configurações' })
    .getByRole('link', { name: 'Exportar dados' })
    .click()
  await expect(page).toHaveURL(/#settings-exportar$/)

  release()
  await expect(page.locator('.skeleton')).toHaveCount(0)

  // In the viewport is not enough: pushed down, the heading can still be on screen.
  const heading = page.getByRole('heading', { level: 2, name: 'Exportar dados' })
  await expect(heading).toBeInViewport()
  await expect.poll(async () => (await heading.boundingBox())?.y).toBeLessThan(150)
})

test('baixa o CSV de transações com o cabeçalho e a descrição, e protege fórmulas', async ({
  page,
}) => {
  await registerViaUi(page, uniqueIdentity('exp-csv'))
  await addTransaction(page, 'Almoço sintético de teste', 42.5)
  await addTransaction(page, '=1+1', 10)
  await openExportSection(page)

  const download = await downloadFrom(page, 'Baixar Transações (CSV)')

  expect(download.suggestedFilename()).toMatch(/\.csv$/)
  const csv = await textOf(download)
  expect(csv.startsWith(CSV_HEADER_START)).toBe(true)
  expect(csv).toContain('Almoço sintético de teste')
  // A text cell that starts like a formula is written with a leading apostrophe,
  // never as the bare formula.
  expect(csv).toContain(",'=1+1,")
  expect(csv).not.toMatch(/,=1\+1,/)

  const section = page.getByRole('region', { name: 'Exportar dados' })
  await expect(section.getByRole('status')).toHaveText(
    `Arquivo baixado: ${download.suggestedFilename()}`,
  )
  await expect(section.getByRole('alert')).toHaveCount(0)
  // Buttons are back after the download.
  await expect(section.getByRole('button', { name: 'Baixar Transações (CSV)' })).toBeEnabled()
})

test('baixa o JSON completo com a versão do esquema e os conjuntos cobertos', async ({ page }) => {
  await registerViaUi(page, uniqueIdentity('exp-json'))
  await addTransaction(page, 'Compra sintética para o JSON', 19.9)
  await openExportSection(page)

  const download = await downloadFrom(page, 'Baixar tudo (JSON)')

  expect(download.suggestedFilename()).toMatch(/\.json$/)
  const exported = JSON.parse(await textOf(download)) as Record<string, unknown>
  expect(exported.schemaVersion).toBe(1)
  for (const key of JSON_SET_KEYS) {
    expect(Array.isArray(exported[key]), `conjunto ${key}`).toBe(true)
  }
  expect(exported.settings).toMatchObject({ baseCurrency: 'BRL' })
  expect(exported.coveredSets).toEqual(expect.arrayContaining(JSON_SET_KEYS))
  expect(exported.notCoveredSets).toEqual(expect.arrayContaining(['budgets']))
  const transactions = exported.transactions as Array<{ description: string }>
  expect(transactions.map((row) => row.description)).toContain('Compra sintética para o JSON')
})

test('cada um dos seis CSVs baixa um arquivo com cabeçalho', async ({ page }) => {
  await registerViaUi(page, uniqueIdentity('exp-six'))
  await openExportSection(page)

  for (const name of DOWNLOAD_BUTTONS.slice(0, 6)) {
    const download = await downloadFrom(page, name)
    expect(download.suggestedFilename(), name).toMatch(/\.csv$/)
    const csv = await textOf(download)
    expect(csv.split('\n')[0], name).toMatch(/^id,/)
  }
})

test('os dados de outro usuário nunca entram no arquivo', async ({ page, browser }) => {
  await registerViaUi(page, uniqueIdentity('exp-alice'))
  await addTransaction(page, 'Descrição privada da Alice', 11)

  const other = await secondUser(browser)
  try {
    await addTransaction(other.page, 'Descrição privada do Bruno', 22)

    await openExportSection(page)
    const aliceCsv = await textOf(await downloadFrom(page, 'Baixar Transações (CSV)'))
    const aliceJson = await textOf(await downloadFrom(page, 'Baixar tudo (JSON)'))

    await openExportSection(other.page)
    const brunoCsv = await textOf(await downloadFrom(other.page, 'Baixar Transações (CSV)'))
    const brunoJson = await textOf(await downloadFrom(other.page, 'Baixar tudo (JSON)'))

    expect(aliceCsv).toContain('Descrição privada da Alice')
    expect(aliceJson).toContain('Descrição privada da Alice')
    expect(aliceCsv).not.toContain('Bruno')
    expect(aliceJson).not.toContain('Bruno')

    expect(brunoCsv).toContain('Descrição privada do Bruno')
    expect(brunoJson).toContain('Descrição privada do Bruno')
    expect(brunoCsv).not.toContain('Alice')
    expect(brunoJson).not.toContain('Alice')
  } finally {
    await other.context.close()
  }
})

test('uma falha do servidor vira um aviso claro e deixa tentar de novo', async ({
  page,
  context,
}) => {
  await registerViaUi(page, uniqueIdentity('exp-fail'))
  await openExportSection(page)

  // context.route, not page.route: the service worker would hide the request from the page.
  await context.route(/\/api\/exports\/transactions\.csv$/, async (route) => {
    await route.fulfill({
      status: 500,
      contentType: 'application/problem+json',
      body: JSON.stringify({
        type: 'about:blank',
        title: 'Erro interno',
        status: 500,
        detail: 'Falha interna que o usuário não precisa ler.',
      }),
    })
  })

  const section = page.getByRole('region', { name: 'Exportar dados' })
  await section.getByRole('button', { name: 'Baixar Transações (CSV)' }).click()

  await expect(section.getByRole('alert')).toHaveText(
    'Não foi possível gerar o arquivo. Tente novamente.',
  )
  await expect(section.getByRole('button', { name: 'Baixar Transações (CSV)' })).toBeEnabled()

  await context.unroute(/\/api\/exports\/transactions\.csv$/)
  const download = await downloadFrom(page, 'Baixar Transações (CSV)')
  expect(download.suggestedFilename()).toMatch(/\.csv$/)
  await expect(section.getByRole('alert')).toHaveCount(0)
})

async function secondUser(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ locale: 'pt-BR' })
  const page = await context.newPage()
  await registerViaUi(page, uniqueIdentity('exp-bruno'))
  return { context, page }
}

/**
 * Visual QA: capture only, not a regression test. Run explicitly with
 *   $env:VISUAL_QA = "1"; npx playwright test e2e/data-export.spec.ts -g "visual"
 *
 * 2 viewports × 2 themes = 4 frames of the export section. What a thumbnail
 * hides (page scroll sideways, a button clipped out of its box, the notice
 * below the buttons) is asserted before each shutter.
 */
test.describe('visual', () => {
  test.skip(!process.env.VISUAL_QA, 'Somente com VISUAL_QA=1')

  const OUT = '../../qa-screenshots/data-export'
  const VIEWPORTS = [
    { name: '390x844', width: 390, height: 844 },
    { name: '1440x900', width: 1440, height: 900 },
  ]
  const THEMES = ['light', 'dark'] as const
  type Theme = (typeof THEMES)[number]

  async function themedContext(browser: Browser, theme: Theme): Promise<BrowserContext> {
    const context = await browser.newContext({
      locale: 'pt-BR',
      colorScheme: theme,
      reducedMotion: 'reduce',
      viewport: { width: 1440, height: 900 },
    })
    await context.addInitScript((value) => {
      localStorage.setItem('finora.theme', value as string)
    }, theme)
    return context
  }

  for (const theme of THEMES) {
    test(`exportar dados (${theme})`, async ({ browser }) => {
      test.setTimeout(180_000)
      const context = await themedContext(browser, theme)
      const page = await context.newPage()
      page.setDefaultTimeout(20_000)
      await registerViaUi(page, uniqueIdentity(`exp-qa-${theme}`))

      for (const viewport of VIEWPORTS) {
        const where = `exportar dados @ ${viewport.name} / ${theme}`
        await page.setViewportSize({ width: viewport.width, height: viewport.height })
        await page.goto('/settings')
        await page.keyboard.press('Escape')
        const section = page.getByRole('region', { name: 'Exportar dados' })
        await expect(section, where).toBeVisible()
        await expect(page.locator('.skeleton'), where).toHaveCount(0, { timeout: 15_000 })
        await section.scrollIntoViewIfNeeded()

        await expect(page.locator('html'), where).toHaveAttribute('data-theme', theme)
        expect(await page.evaluate(() => window.innerWidth), where).toBe(viewport.width)
        await expect(section.getByRole('note'), where).toBeVisible()
        await expect(section.getByRole('button'), where).toHaveCount(7)

        await page.mouse.move(0, 0)
        await page.evaluate(() => document.fonts.ready)

        const layout = await page.evaluate(() => {
          const root = document.documentElement
          const target = document.getElementById('settings-exportar')
          const overflowing = target
            ? Array.from(
                target.querySelectorAll('button, p, h3, [role="note"], [role="group"]'),
              ).filter(
                (node) => node.scrollWidth - node.clientWidth > 1,
              ).length
            : -1
          return { page: root.scrollWidth - root.clientWidth, overflowing }
        })
        expect(layout.page, `rolagem horizontal da página em ${where}`).toBeLessThanOrEqual(1)
        expect(layout.overflowing, `caixa com rolagem lateral em ${where}`).toBe(0)

        await section.screenshot({
          path: `${OUT}/exportar-dados-${viewport.name}-${theme}.png`,
        })
      }
      await context.close()
    })
  }
})
