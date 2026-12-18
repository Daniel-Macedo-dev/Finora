import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { pageGet, pagePost, registerViaUi, uniqueIdentity } from './helpers.ts'

/**
 * The "Câmbio" screen end to end. Every test registers its own user, so the
 * ledger it reads is its own; rates are seeded through the public API, and the
 * dates are fixed past days (the API owns "today").
 */

async function seedRate(page: Page, from: string, to: string, rateDate: string, rate: string) {
  const response = await pagePost(page, '/exchange-rates', { from, to, rateDate, rate })
  expect(response.status()).toBe(201)
}

/** The actions of a quote sit behind one button per row: open it, pick the item. */
async function chooseRowAction(page: Page, label: string, item: 'Editar' | 'Excluir') {
  await page.getByRole('button', { name: `Ações da cotação ${label}` }).click()
  await page.getByRole('menuitem', { name: item }).click()
}

test.beforeEach(async ({ page }) => {
  await registerViaUi(page, uniqueIdentity('fx'))
})

test('um usuário novo vê o convite e registra a primeira cotação', async ({ page }) => {
  await page.goto('/exchange-rates')
  await expect(page.getByRole('heading', { level: 1, name: 'Câmbio' })).toBeVisible()
  await expect(page.getByRole('heading', { name: 'Nenhuma cotação registrada' })).toBeVisible()

  await page.getByRole('button', { name: 'Nova cotação' }).click()
  const dialog = page.getByRole('dialog', { name: 'Nova cotação' })
  await dialog.getByLabel('Moeda de origem').selectOption('USD')
  await dialog.getByLabel('Moeda de destino').selectOption('BRL')
  await dialog.getByLabel('Data da cotação').fill('2026-11-10')
  await dialog.getByLabel('Taxa').fill('5,4321')
  await dialog.getByRole('button', { name: 'Registrar cotação' }).click()

  await expect(dialog).toBeHidden()
  await expect(page.getByRole('status').filter({ hasText: 'registrada' })).toBeVisible()
  const row = page.getByRole('row', { name: /USD → BRL/ })
  await expect(row).toContainText('10/11/2026')
  await expect(row).toContainText('5,4321')
  await expect(row).not.toContainText('1 USD =')

  // What the screen showed is what the API holds.
  const stored = await (await pageGet(page, '/exchange-rates')).json()
  expect(stored.content[0].rate).toBe('5.4321000000')
})

test('a navegação lateral leva a Câmbio', async ({ page }) => {
  await page.getByRole('link', { name: 'Câmbio' }).first().click()
  await expect(page).toHaveURL(/\/exchange-rates$/)
  await expect(page.getByRole('heading', { level: 1, name: 'Câmbio' })).toBeVisible()
})

test('o servidor recusa data futura, mesmo par e data repetidos e moedas iguais, junto do campo', async ({
  page,
}) => {
  await seedRate(page, 'USD', 'BRL', '2026-11-10', '5.40')
  await page.goto('/exchange-rates')
  await page.getByRole('button', { name: 'Nova cotação' }).click()
  const dialog = page.getByRole('dialog', { name: 'Nova cotação' })

  // Future date: the input's own `max` keeps the picker honest, but a typed date
  // still reaches the API, whose answer is the one that counts.
  await dialog.getByLabel('Moeda de origem').selectOption('EUR')
  await dialog.getByLabel('Moeda de destino').selectOption('BRL')
  await dialog.getByLabel('Data da cotação').fill('2099-01-01')
  await dialog.getByLabel('Taxa').fill('6,10')
  await dialog.getByRole('button', { name: 'Registrar cotação' }).click()
  await expect(dialog.getByLabel('Data da cotação')).toHaveAccessibleDescription(/não pode ser futura/)

  // Same pair and date as the seeded rate.
  await dialog.getByLabel('Moeda de origem').selectOption('USD')
  await dialog.getByLabel('Data da cotação').fill('2026-11-10')
  await dialog.getByRole('button', { name: 'Registrar cotação' }).click()
  await expect(dialog.getByLabel('Data da cotação')).toHaveAccessibleDescription(
    /já tem uma cotação para este par nesta data/,
  )

  // Same currency on both sides.
  await dialog.getByLabel('Moeda de destino').selectOption('USD')
  await dialog.getByLabel('Data da cotação').fill('2026-11-11')
  await dialog.getByRole('button', { name: 'Registrar cotação' }).click()
  await expect(dialog.getByLabel('Moeda de destino')).toHaveAccessibleDescription(
    /diferente da moeda de origem/,
  )
  await expect(dialog).toBeVisible()
})

test('lista, filtra por origem e navega entre páginas', async ({ page }) => {
  await seedRate(page, 'EUR', 'BRL', '2026-11-12', '6.2')
  for (let day = 1; day <= 21; day += 1) {
    await seedRate(page, 'USD', 'BRL', `2026-10-${String(day).padStart(2, '0')}`, '5.3')
  }
  await page.goto('/exchange-rates')

  // Newest first, twenty to a page.
  await expect(page.getByText('Página 1 de 2')).toBeVisible()
  await expect(page.getByRole('row', { name: /EUR → BRL/ })).toBeVisible()
  await page.getByRole('button', { name: 'Próxima' }).click()
  await expect(page.getByText('Página 2 de 2')).toBeVisible()
  await expect(page.getByRole('row', { name: /EUR → BRL/ })).toHaveCount(0)

  await page.getByLabel('Filtrar por moeda de origem').selectOption('EUR')
  await expect(page.getByRole('row', { name: /USD → BRL/ })).toHaveCount(0)
  await expect(page.getByRole('row', { name: /EUR → BRL/ })).toHaveCount(1)
  await page.getByRole('button', { name: 'Limpar filtros' }).click()
  await expect(page.getByText('Página 1 de 2')).toBeVisible()
})

test('mostra a cotação mais recente de cada par acima da lista', async ({ page }) => {
  await seedRate(page, 'USD', 'BRL', '2026-11-10', '5.40')
  await seedRate(page, 'USD', 'BRL', '2026-11-12', '5.55')
  await seedRate(page, 'EUR', 'BRL', '2026-11-11', '6.2')
  await page.goto('/exchange-rates')

  const latest = page.getByRole('region', { name: 'Cotações mais recentes' })
  await expect(latest.getByRole('listitem')).toHaveCount(2)
  await expect(latest.getByRole('listitem').filter({ hasText: 'USD → BRL' })).toContainText('5,5500')
  await expect(latest.getByRole('listitem').filter({ hasText: 'EUR → BRL' })).toContainText('6,2000')
})

test('um filtro sem resultado oferece registrar a cotação do par, já preenchida', async ({
  page,
}) => {
  await seedRate(page, 'USD', 'BRL', '2026-11-10', '5.40')
  await page.goto('/exchange-rates')

  await page.getByLabel('Filtrar por moeda de origem').selectOption('JPY')
  await page.getByLabel('Filtrar por moeda de destino').selectOption('BRL')
  await expect(page.getByRole('heading', { name: 'Nenhuma cotação encontrada' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Limpar filtros' })).toHaveCount(1)

  await page.getByRole('button', { name: 'Registrar cotação JPY → BRL' }).click()
  const dialog = page.getByRole('dialog', { name: 'Nova cotação' })
  await expect(dialog.getByLabel('Moeda de origem')).toHaveValue('JPY')
  await expect(dialog.getByLabel('Moeda de destino')).toHaveValue('BRL')
})

test('edita só a taxa e vê o valor novo', async ({ page }) => {
  await seedRate(page, 'USD', 'BRL', '2026-11-10', '5.40')
  await page.goto('/exchange-rates')

  await chooseRowAction(page, 'USD → BRL de 10/11/2026', 'Editar')
  const dialog = page.getByRole('dialog', { name: 'Editar cotação' })
  await expect(dialog.getByLabel('Moeda de origem')).toHaveCount(0)
  await dialog.getByLabel('Taxa').fill('5,55')
  await dialog.getByRole('button', { name: 'Salvar alteração' }).click()

  await expect(dialog).toBeHidden()
  await expect(page.getByRole('row', { name: /USD → BRL/ })).toContainText('5,5500')
})

test('um conflito de versão avisa que a cotação está desatualizada e recarrega a pedido', async ({
  page,
}) => {
  await seedRate(page, 'USD', 'BRL', '2026-11-10', '5.40')
  await page.goto('/exchange-rates')
  await chooseRowAction(page, 'USD → BRL de 10/11/2026', 'Editar')
  const dialog = page.getByRole('dialog', { name: 'Editar cotação' })

  // Another tab saves first: the version this dialog holds is now stale.
  const stored = await (await pageGet(page, '/exchange-rates')).json()
  const response = await page.request.put(
    `${new URL(page.url()).origin}/api/exchange-rates/${stored.content[0].id}`,
    {
      headers: {
        'X-XSRF-TOKEN': decodeURIComponent(
          (await page.context().cookies()).find((cookie) => cookie.name === 'XSRF-TOKEN')!.value,
        ),
      },
      data: { rate: '5.90', version: stored.content[0].version },
    },
  )
  expect(response.ok()).toBeTruthy()

  await dialog.getByLabel('Taxa').fill('5,55')
  await dialog.getByRole('button', { name: 'Salvar alteração' }).click()
  await expect(dialog.getByRole('alert')).toContainText('desatualizada')

  await dialog.getByRole('button', { name: 'Recarregar cotações' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('row', { name: /USD → BRL/ })).toContainText('5,9000')
})

test('exclui só depois da confirmação', async ({ page }) => {
  await seedRate(page, 'USD', 'BRL', '2026-11-10', '5.40')
  await seedRate(page, 'EUR', 'BRL', '2026-11-11', '6.20')
  await page.goto('/exchange-rates')

  await chooseRowAction(page, 'USD → BRL de 10/11/2026', 'Excluir')
  const dialog = page.getByRole('dialog', { name: 'Excluir cotação' })
  await dialog.getByRole('button', { name: 'Cancelar' }).click()
  await expect(page.getByRole('row', { name: /USD → BRL/ })).toBeVisible()

  await chooseRowAction(page, 'USD → BRL de 10/11/2026', 'Excluir')
  await dialog.getByRole('button', { name: 'Excluir' }).click()
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('row', { name: /USD → BRL/ })).toHaveCount(0)
  await expect(page.getByRole('row', { name: /EUR → BRL/ })).toBeVisible()
})

test.describe('importação de CSV', () => {
  const CSV = [
    'date,from,to,rate',
    '2026-11-10,USD,BRL,5.40',
    '2026-11-10,EUR,BRL,6.20',
    '2026-11-11,USD,BRL,5.45',
    '2026-11-12,USD,USD,1.00',
    'não-é-data,USD,BRL,5.40',
    '2026-11-11,USD,BRL,5.99',
  ].join('\n')

  async function chooseFile(page: Page, content: string) {
    await page.getByRole('button', { name: 'Importar CSV' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Importar cotações' })
    await dialog.getByLabel('Arquivo CSV').setInputFiles({
      name: 'cotacoes.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(content, 'utf-8'),
    })
    await dialog.getByRole('button', { name: 'Pré-visualizar' }).click()
    await expect(dialog.getByRole('region', { name: 'Pré-visualização' })).toBeVisible()
    return dialog
  }

  test('pré-visualiza sem gravar, depois importa e mostra as contagens', async ({ page }) => {
    await seedRate(page, 'USD', 'BRL', '2026-11-11', '5.00')
    await page.goto('/exchange-rates')

    const dialog = await chooseFile(page, CSV)
    // Reading wrote nothing: still one rate in the ledger.
    const before = await (await pageGet(page, '/exchange-rates')).json()
    expect(before.totalElements).toBe(1)

    await expect(dialog.getByRole('table', { name: 'Linhas inválidas' })).toBeVisible()
    await expect(dialog.getByRole('table', { name: 'Linhas duplicadas' })).toContainText(
      'Já existe no razão',
    )

    await dialog.getByRole('button', { name: 'Importar cotações' }).click()
    await expect(dialog.getByRole('status')).toContainText('Importação concluída')
    await dialog.getByRole('button', { name: 'Concluir' }).click()

    // The default keeps the stored 5.00; two new rows were created.
    const after = await (await pageGet(page, '/exchange-rates')).json()
    expect(after.totalElements).toBe(3)
    const kept = after.content.find(
      (item: { rateDate: string; from: string }) =>
        item.rateDate === '2026-11-11' && item.from === 'USD',
    )
    expect(kept.rate).toBe('5.0000000000')
  })

  test('substituir troca a taxa guardada pela do arquivo', async ({ page }) => {
    await seedRate(page, 'USD', 'BRL', '2026-11-11', '5.00')
    await page.goto('/exchange-rates')

    const dialog = await chooseFile(page, CSV)
    await dialog.getByRole('radio', { name: 'Substituir pela taxa do arquivo' }).check()
    await dialog.getByRole('button', { name: 'Importar cotações' }).click()
    await expect(dialog.getByRole('status')).toContainText('Importação concluída')

    const after = await (await pageGet(page, '/exchange-rates')).json()
    const replaced = after.content.find(
      (item: { rateDate: string; from: string }) =>
        item.rateDate === '2026-11-11' && item.from === 'USD',
    )
    expect(replaced.rate).toBe('5.4500000000')
  })

  test('recusa um arquivo que não é CSV sem chamar o servidor', async ({ page }) => {
    await page.goto('/exchange-rates')
    await page.getByRole('button', { name: 'Importar CSV' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Importar cotações' })
    await dialog.getByLabel('Arquivo CSV').setInputFiles({
      name: 'cotacoes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('date,from,to,rate\n', 'utf-8'),
    })
    await expect(dialog.getByLabel('Arquivo CSV')).toHaveAccessibleDescription(/arquivo CSV/)
    await expect(dialog.getByRole('button', { name: 'Pré-visualizar' })).toBeDisabled()
  })
})

/**
 * Visual QA: capture only, not a regression test. Run explicitly with
 *   $env:VISUAL_QA = "1"; npx playwright test e2e/exchange-rates.spec.ts -g "visual"
 *
 * 4 states × 2 viewports × 2 themes = 16 frames. What a thumbnail hides (page
 * scroll sideways, a dialog wider than the screen, a skeleton photographed as
 * content, a rate rounded to two places) is asserted before each shutter.
 */
test.describe('visual', () => {
  test.skip(!process.env.VISUAL_QA, 'Somente com VISUAL_QA=1')

  const OUT = '../../qa-screenshots/exchange-rates'
  const VIEWPORTS = [
    { name: '390x844', width: 390, height: 844 },
    { name: '1440x900', width: 1440, height: 900 },
  ]
  const THEMES = ['light', 'dark'] as const
  type Theme = (typeof THEMES)[number]

  const CSV = [
    'date,from,to,rate',
    '2026-11-10,USD,BRL,5.40',
    '2026-11-10,EUR,BRL,6.20',
    '2026-11-12,USD,USD,1.00',
    '2026-11-11,USD,BRL,5.99',
  ].join('\n')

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

  async function seedRates(page: Page) {
    const rows: Array<[string, string, string, string]> = [
      ['USD', 'BRL', '2026-11-11', '5.4321'],
      ['EUR', 'BRL', '2026-11-10', '6.1234'],
      ['JPY', 'BRL', '2026-11-09', '0.0356'],
      ['GBP', 'BRL', '2026-11-08', '7.0512345678'],
    ]
    for (const [from, to, rateDate, rate] of rows) {
      await seedRate(page, from, to, rateDate, rate)
    }
  }

  async function openCreateWithRefusal(page: Page) {
    await page.getByRole('button', { name: 'Nova cotação' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Nova cotação' })
    await dialog.getByLabel('Moeda de origem').selectOption('USD')
    await dialog.getByLabel('Moeda de destino').selectOption('BRL')
    await dialog.getByLabel('Data da cotação').fill('2026-11-11')
    await dialog.getByLabel('Taxa').fill('5,5')
    await dialog.getByRole('button', { name: 'Registrar cotação' }).click()
    await expect(dialog.getByLabel('Data da cotação')).toHaveAccessibleDescription(
      /já tem uma cotação/,
    )
  }

  async function openImportPreview(page: Page) {
    await page.getByRole('button', { name: 'Importar CSV' }).first().click()
    const dialog = page.getByRole('dialog', { name: 'Importar cotações' })
    await dialog.getByLabel('Arquivo CSV').setInputFiles({
      name: 'cotacoes.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(CSV, 'utf-8'),
    })
    await dialog.getByRole('button', { name: 'Pré-visualizar' }).click()
    await expect(dialog.getByRole('region', { name: 'Pré-visualização' })).toBeVisible()
  }

  const SCENARIOS: Array<{
    state: string
    seeded: boolean
    open: (page: Page) => Promise<void>
  }> = [
    { state: 'vazio', seeded: false, open: async () => undefined },
    { state: 'lista', seeded: true, open: async () => undefined },
    { state: 'erro-no-formulario', seeded: true, open: openCreateWithRefusal },
    { state: 'importacao', seeded: true, open: openImportPreview },
  ]

  for (const theme of THEMES) {
    for (const scenario of SCENARIOS) {
      test(`câmbio: ${scenario.state} (${theme})`, async ({ browser }) => {
        test.setTimeout(180_000)
        const context = await themedContext(browser, theme)
        const page = await context.newPage()
        page.setDefaultTimeout(20_000)
        await registerViaUi(page, uniqueIdentity(`fx-qa-${scenario.state}`))
        if (scenario.seeded) {
          await seedRates(page)
        }

        for (const viewport of VIEWPORTS) {
          const where = `${scenario.state} @ ${viewport.name} / ${theme}`
          await page.setViewportSize({ width: viewport.width, height: viewport.height })
          await page.goto('/exchange-rates')
          await page.keyboard.press('Escape')
          await expect(page.getByRole('heading', { level: 1, name: 'Câmbio' }), where).toBeVisible()
          await expect(page.locator('.skeleton'), where).toHaveCount(0, { timeout: 15_000 })
          await scenario.open(page)

          await expect(page.locator('html'), where).toHaveAttribute('data-theme', theme)
          expect(await page.evaluate(() => window.innerWidth), where).toBe(viewport.width)
          if (scenario.state === 'lista') {
            // The rate alone, four places; a rate with more significant places
            // keeps every stored digit (never rounded).
            await expect(page.getByRole('row', { name: /USD → BRL/ }), where).toContainText(
              '5,4321',
            )
            await expect(page.getByRole('row', { name: /GBP → BRL/ }), where).toContainText(
              '7,0512345678',
            )
          }

          await page.mouse.move(0, 0)
          await page.evaluate(() => document.fonts.ready)

          const layout = await page.evaluate(() => {
            const root = document.documentElement
            return {
              page: root.scrollWidth - root.clientWidth,
              dialogs: Array.from(document.querySelectorAll('dialog[open]')).filter(
                (node) => node.scrollWidth - node.clientWidth > 1,
              ).length,
            }
          })
          expect(layout.page, `rolagem horizontal da página em ${where}`).toBeLessThanOrEqual(1)
          expect(layout.dialogs, `diálogo com rolagem lateral em ${where}`).toBe(0)

          await page.screenshot({
            path: `${OUT}/${scenario.state}-${viewport.name}-${theme}.png`,
            fullPage: true,
          })
        }
        await context.close()
      })
    }
  }

  /**
   * The list endpoint answers 500 (RFC 9457). The frame is taken only once the
   * query has given up retrying and the error UI is on screen: a skeleton
   * photographed as the error state would prove nothing.
   */
  for (const theme of THEMES) {
    test(`câmbio: erro-de-carga (${theme})`, async ({ browser }) => {
      test.setTimeout(180_000)
      const context = await themedContext(browser, theme)
      const page = await context.newPage()
      page.setDefaultTimeout(20_000)
      await registerViaUi(page, uniqueIdentity('fx-qa-erro-de-carga'))

      // context.route, not page.route: the service worker would hide the request from the page.
      await context.route(/\/api\/exchange-rates(\?.*)?$/, async (route) => {
        if (route.request().method() !== 'GET') {
          await route.fallback()
          return
        }
        await route.fulfill({
          status: 500,
          contentType: 'application/problem+json',
          body: JSON.stringify({
            type: 'about:blank',
            title: 'Erro interno',
            status: 500,
            detail: 'Não foi possível consultar as cotações agora.',
          }),
        })
      })

      for (const viewport of VIEWPORTS) {
        const where = `erro-de-carga @ ${viewport.name} / ${theme}`
        await page.setViewportSize({ width: viewport.width, height: viewport.height })
        await page.goto('/exchange-rates')
        await page.keyboard.press('Escape')
        await expect(page.getByRole('heading', { level: 1, name: 'Câmbio' }), where).toBeVisible()

        // Retries settle slowly: wait for the error UI itself, not for a delay.
        const alert = page.getByRole('alert')
        await expect(alert, where).toBeVisible({ timeout: 45_000 })
        await expect(alert, where).toContainText('Não foi possível consultar as cotações agora.')
        await expect(page.getByRole('button', { name: 'Tentar novamente' }), where).toBeVisible()
        await expect(page.locator('.skeleton'), where).toHaveCount(0)
        await expect(page.getByRole('table'), where).toHaveCount(0)

        await expect(page.locator('html'), where).toHaveAttribute('data-theme', theme)
        expect(await page.evaluate(() => window.innerWidth), where).toBe(viewport.width)
        await page.mouse.move(0, 0)
        await page.evaluate(() => document.fonts.ready)
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
        )
        expect(overflow, `rolagem horizontal da página em ${where}`).toBeLessThanOrEqual(1)

        await page.screenshot({
          path: `${OUT}/erro-de-carga-${viewport.name}-${theme}.png`,
          fullPage: true,
        })
      }
      await context.close()
    })
  }

  /**
   * Width sweep on the seeded list, across the 901px sidebar breakpoint and the
   * widths where a fixed multi-column layout starves its title column. The pair
   * ("USD → BRL") is the row's title: it must keep at least 12rem.
   */
  const SWEEP_WIDTHS = [768, 901, 960, 1024, 1280]
  for (const theme of THEMES) {
    test(`câmbio: lista em larguras intermediárias (${theme})`, async ({ browser }) => {
      test.setTimeout(240_000)
      const context = await themedContext(browser, theme)
      const page = await context.newPage()
      page.setDefaultTimeout(20_000)
      await registerViaUi(page, uniqueIdentity('fx-qa-sweep'))
      await seedRates(page)

      for (const width of SWEEP_WIDTHS) {
        const where = `lista @ ${width} / ${theme}`
        await page.setViewportSize({ width, height: 900 })
        await page.goto('/exchange-rates')
        await page.keyboard.press('Escape')
        await expect(page.locator('.skeleton'), where).toHaveCount(0, { timeout: 15_000 })
        await expect(page.getByRole('row', { name: /USD → BRL/ }), where).toBeVisible()
        await expect(page.locator('html'), where).toHaveAttribute('data-theme', theme)
        expect(await page.evaluate(() => window.innerWidth), where).toBe(width)

        const measured = await page.evaluate(() => {
          const pairs = Array.from(document.querySelectorAll('td.fx-pair')).filter(
            (node) => (node as HTMLElement).offsetParent !== null,
          )
          const widths = pairs.map((node) => node.getBoundingClientRect().width)
          const wrap = document.querySelector('.fx-list .fx-table-wrap')
          return {
            count: widths.length,
            narrowest: Math.min(...widths),
            page: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            insideScroll: wrap ? wrap.scrollWidth - wrap.clientWidth : 0,
          }
        })
        expect(measured.count, `linhas visíveis em ${where}`).toBe(4)
        expect(measured.narrowest, `título da linha (par) estreito em ${where}`).toBeGreaterThanOrEqual(192)
        expect(measured.page, `rolagem horizontal da página em ${where}`).toBeLessThanOrEqual(1)
        expect(measured.insideScroll, `tabela rolando de lado em ${where}`).toBeLessThanOrEqual(1)

        await page.mouse.move(0, 0)
        await page.evaluate(() => document.fonts.ready)
        await page.screenshot({
          path: `${OUT}/lista-${width}-${theme}.png`,
          fullPage: true,
        })
      }
      await context.close()
    })
  }
})
