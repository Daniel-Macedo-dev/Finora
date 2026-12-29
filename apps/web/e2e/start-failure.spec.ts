import { expect, test, type Page, type Route } from '@playwright/test'

/*
 * The app is served as built. No API runs: every call is answered here, so the
 * normal first screen is the login screen.
 */
test.use({ serviceWorkers: 'block', viewport: { width: 1000, height: 700 } })

const TITLE = 'O Finora não conseguiu abrir'
const ENTRY = /<script type="module"[^>]* src="([^"]+)"/

const message = (page: Page) => page.getByRole('alert').filter({ hasText: TITLE })
const reloadButton = (page: Page) => page.getByRole('button', { name: 'Recarregar o aplicativo' })
const loginHeading = (page: Page) => page.getByRole('heading', { name: 'Entrar' })

/** The lines the page writes about a failed start; the browser's own errors are left out. */
function startFailureLines(page: Page): string[] {
  const lines: string[] = []
  page.on('console', (entry) => {
    if (entry.type() === 'error' && entry.text().startsWith('start failed:')) lines.push(entry.text())
  })
  return lines
}

test.beforeEach(async ({ page }) => {
  await page.route('**/api/**', (route) =>
    route.fulfill({
      status: 401,
      contentType: 'application/problem+json',
      body: JSON.stringify({ title: 'Unauthorized', status: 401, code: 'AUTH_UNAUTHENTICATED' }),
    }),
  )
})

async function entryPath(page: Page): Promise<string> {
  const html = await (await page.request.get('/')).text()
  const entry = html.match(ENTRY)?.[1]
  expect(entry, 'the built page has a module entry script').toBeTruthy()
  return entry!
}

/** A file the entry imports statically: without it the entry never runs. */
async function staticImportPath(page: Page): Promise<string> {
  const entry = await entryPath(page)
  const code = await (await page.request.get(entry)).text()
  // `import{a}from"./x.js"`, `export*from"./x.js"` and `import"./x.js"`, never `import("./x.js")`.
  const found = code.match(/(?:\bfrom|\bimport)\s*["'](\.{1,2}\/[^"']+\.js)["']/)?.[1]
  expect(found, 'the build has no static import in its entry').toBeTruthy()
  return new URL(found!, new URL(entry, 'http://build.invalid')).pathname
}

/** Aborts one file and says how many requests for it were cut. */
async function abortFile(page: Page, path: string) {
  let aborted = 0
  const matches = (url: URL) => url.pathname === path
  const handler = (route: Route) => {
    aborted += 1
    return route.abort()
  }
  await page.route(matches, handler)
  return { count: () => aborted, restore: () => page.unroute(matches, handler) }
}

async function expectFailureMessage(page: Page) {
  await expect(message(page)).toBeVisible()
  await expect(message(page).getByRole('heading', { name: TITLE })).toBeVisible()
  await expect(message(page)).toContainText('Um arquivo do aplicativo não carregou.')
  await expect(reloadButton(page)).toBeVisible()
}

test('a missing entry script shows the message, reachable by keyboard', async ({ page }) => {
  const entry = await entryPath(page)
  const fault = await abortFile(page, entry)
  const lines = startFailureLines(page)

  await page.goto('/')

  await expectFailureMessage(page)
  expect(fault.count()).toBeGreaterThan(0)
  expect(lines).toHaveLength(1)
  expect(lines[0]).toContain(entry)
  await page.keyboard.press('Tab')
  await expect(reloadButton(page)).toBeFocused()
})

test('a missing static import of the entry shows the message', async ({ page }) => {
  const fault = await abortFile(page, await staticImportPath(page))

  await page.goto('/')

  await expectFailureMessage(page)
  expect(fault.count()).toBeGreaterThan(0)
})

test('an error before anything is drawn shows the message', async ({ page }) => {
  const entry = await entryPath(page)
  await page.route(
    (url) => url.pathname === entry,
    (route) => route.fulfill({ contentType: 'text/javascript', body: 'throw new Error("broken start")' }),
  )
  const lines = startFailureLines(page)

  await page.goto('/')

  await expectFailureMessage(page)
  await expect(page.locator('body')).not.toContainText('broken start')
  expect(lines).toHaveLength(1)
  expect(lines[0]).toContain(`${entry}:1`)
  expect(lines[0]).not.toContain('broken start')
})

test('the app takes over the message if it does start after an early error', async ({ page }) => {
  const entry = await entryPath(page)
  const html = await (await page.request.get('/')).text()
  await page.route(
    (url) => url.pathname === '/',
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: html.replace('</body>', '<script>throw new Error("unrelated")</script></body>'),
      }),
  )
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(
    (url) => url.pathname === entry,
    async (route) => {
      await held
      await route.continue()
    },
  )

  await page.goto('/', { waitUntil: 'commit' })
  await expectFailureMessage(page)
  release()

  await expect(loginHeading(page)).toBeVisible()
  await expect(message(page)).toHaveCount(0)
})

test('the button reloads, keeps what is stored and opens the app once the file is back', async ({ page }) => {
  const fault = await abortFile(page, await entryPath(page))
  await page.goto('/')
  await expectFailureMessage(page)
  await page.evaluate(() => localStorage.setItem('start-failure.kept', 'yes'))

  await fault.restore()
  await reloadButton(page).click()

  await expect(loginHeading(page)).toBeVisible()
  await expect(message(page)).toHaveCount(0)
  expect(await page.evaluate(() => localStorage.getItem('start-failure.kept'))).toBe('yes')
})

test('a normal start never shows the message, and later errors do not either', async ({ page }) => {
  await watchForMessage(page)
  const lines = startFailureLines(page)

  await page.goto('/')
  await expect(loginHeading(page)).toBeVisible()

  await throwUncaught(page)
  await expect(message(page)).toHaveCount(0)
  // Even if what was drawn goes away afterwards.
  await page.evaluate(() => document.getElementById('root')!.replaceChildren())
  await throwUncaught(page)
  await expect(message(page)).toHaveCount(0)
  expect(await messageWasShown(page)).toBe(false)
  expect(lines).toEqual([])
})

test('a slow start never shows the message', async ({ page }) => {
  const entry = await entryPath(page)
  let delayed = 0
  let release = () => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  await page.route(
    (url) => url.pathname === entry,
    async (route) => {
      delayed += 1
      await held
      await route.continue()
    },
  )
  await watchForMessage(page)

  await page.goto('/', { waitUntil: 'commit' })
  // The delay is what is under test, so it is a fixed wait.
  await page.waitForTimeout(6_000)
  expect(delayed).toBeGreaterThan(0)
  await expect(message(page)).toHaveCount(0)
  release()

  await expect(loginHeading(page)).toBeVisible()
  await expect(message(page)).toHaveCount(0)
  expect(await messageWasShown(page)).toBe(false)
})

test('a style sheet, image, icon or preload that does not load is not a failed start', async ({ page }) => {
  const html = await (await page.request.get('/')).text()
  const entry = await entryPath(page)
  const sheet = html.match(/<link rel="stylesheet"[^>]* href="([^"]+)"/)?.[1]
  expect(sheet, 'the built page has a style sheet').toBeTruthy()
  const broken = [sheet!, '/broken-icon.svg', '/broken-preload.js', '/broken-image.png']
  await page.route(
    (url) => url.pathname === '/',
    (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: html
          .replace(
            '</head>',
            '<link rel="icon" href="/broken-icon.svg"><link rel="preload" as="script" href="/broken-preload.js"></head>',
          )
          .replace('<body>', '<body><img alt="" src="/broken-image.png">'),
      }),
  )
  const failed = new Set<string>()
  await page.route(
    (url) => broken.includes(url.pathname),
    (route) => {
      failed.add(new URL(route.request().url()).pathname)
      return route.abort()
    },
  )
  // The entry waits, so that those errors happen while nothing is drawn yet.
  await page.route(
    (url) => url.pathname === entry,
    async (route) => {
      await expect.poll(() => failed.has(sheet!) && failed.has('/broken-image.png')).toBe(true)
      await page.waitForTimeout(500)
      await route.continue()
    },
  )
  await watchForMessage(page)

  await page.goto('/')

  await expect(loginHeading(page)).toBeVisible()
  expect([...failed]).toEqual(expect.arrayContaining([sheet, '/broken-preload.js', '/broken-image.png']))
  expect(await messageWasShown(page)).toBe(false)
})

for (const theme of ['light', 'dark'] as const) {
  // With and without the style sheet: the message carries its own look.
  for (const styles of ['with', 'without'] as const) {
    test(`the message follows the ${theme} theme ${styles} the style sheet`, async ({ page }, testInfo) => {
      await page.addInitScript((value) => localStorage.setItem('finora.theme', value), theme)
      if (styles === 'without') await page.route(/\.css$/, (route) => route.abort())
      await abortFile(page, await entryPath(page))

      await page.goto('/')
      await expectFailureMessage(page)

      const [ground, ink] = theme === 'light'
        ? ['rgb(246, 244, 240)', 'rgb(27, 25, 21)']
        : ['rgb(16, 18, 20)', 'rgb(236, 238, 240)']
      await expect(message(page)).toHaveCSS('background-color', ground)
      await expect(message(page)).toHaveCSS('color', ink)
      // The app's own button and family (docs/design/DESIGN.md).
      await expect(reloadButton(page)).toHaveCSS('height', '32px')
      await expect(reloadButton(page)).toHaveCSS('border-radius', '10px')
      await expect(reloadButton(page)).toHaveCSS('font-size', '14px')
      await expect(reloadButton(page)).toHaveCSS('font-weight', '500')
      await expect(reloadButton(page)).toHaveCSS('font-family', /DM Sans.*system-ui/)
      await page.keyboard.press('Tab')
      await expect(reloadButton(page)).toBeFocused()
      await expect(reloadButton(page)).not.toHaveCSS('outline-style', 'none')

      const suffix = styles === 'with' ? '' : '-no-css'
      // The window sizes of the app: smallest, as it opens, and full screen.
      for (const [width, height, size] of [[1000, 700, ''], [1280, 800, '-1280'], [1920, 1080, '-1920']] as const) {
        await page.setViewportSize({ width, height })
        await expect(reloadButton(page)).toBeInViewport({ ratio: 1 })
        await page.screenshot({ path: testInfo.outputPath(`start-failure-${theme}${suffix}${size}.png`) })
      }
    })
  }
}

/** Records the title showing up at any moment, however briefly. */
async function watchForMessage(page: Page) {
  await page.addInitScript((title) => {
    new MutationObserver(() => {
      if (document.body?.textContent?.includes(title)) {
        document.documentElement.dataset.sawStartFailure = 'yes'
      }
    }).observe(document, { childList: true, subtree: true })
  }, TITLE)
}

async function messageWasShown(page: Page) {
  return page.evaluate(() => document.documentElement.dataset.sawStartFailure === 'yes')
}

async function throwUncaught(page: Page) {
  const seen = page.waitForEvent('pageerror')
  await page.evaluate(() => {
    setTimeout(() => {
      throw new Error('late failure')
    })
  })
  await seen
}
