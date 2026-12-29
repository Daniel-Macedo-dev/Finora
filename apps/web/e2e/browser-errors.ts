import { writeFile } from 'node:fs/promises'
import { test, type BrowserContext, type Page, type Request } from '@playwright/test'

/**
 * Makes a failing test of the calling spec attach the browser's errors, from
 * every context and page opened through `browser`. Requests are watched on the
 * context: that is the only place where the ones made by the service worker are
 * reported. Nothing typed goes in: no query string, fragment or exception
 * message.
 */
export function recordBrowserErrors(): void {
  const lines: string[] = []
  const names = new Map<Page, string>()
  let contexts = 0
  const bare = (url: string) => url.split(/[?#]/)[0]
  // A navigation of a page still being created has no frame to ask.
  const pageOf = (request: Request) => {
    try { return request.frame().page() } catch { return null }
  }

  function record(context: BrowserContext): void {
    const number = ++contexts
    let pages = 0
    const from = (page: Page | null) => (page && names.get(page)) ?? `contexto ${number}`
    context.on('page', (page) => names.set(page, `página ${number}.${++pages}`))
    context.on('console', (message) => {
      if (message.type() !== 'error') return
      const { url, line } = message.location()
      lines.push(`[${from(message.page())}] console: ${message.text()} (${bare(url)}:${line + 1})`)
    })
    context.on('weberror', (webError) => {
      const error = webError.error()
      // The stack starts with the message, which is cut out before keeping the frames.
      const frames = (error.stack ?? '')
        .replace(error.message, '')
        .split('\n')
        .filter((frame) => /^\s+at /.test(frame))
        .map((frame) => frame.replace(/[?#].*?(?=(:\d+){2}\)?$)/, ''))
      lines.push([`[${from(webError.page())}] pageerror: ${error.name}`, ...frames].join('\n'))
    })
    context.on('requestfailed', (request) => {
      const origin = request.serviceWorker() ? `${from(null)}, service worker` : from(pageOf(request))
      lines.push(`[${origin}] requestfailed: ${bare(request.url())} ${request.failure()?.errorText}`)
    })
  }

  test.beforeAll(({ browser }) => { browser.on('context', record) })
  test.beforeEach(() => { lines.push(`--- começa: ${test.info().title}`) })
  test.afterEach(() => { lines.push(`--- termina: ${test.info().title}`) })

  // Attached here, not in afterEach: Playwright runs none when a beforeAll fails.
  // afterAll does run right after any failed test, with that test still current.
  test.afterAll(async ({ browser }) => {
    browser.off('context', record)
    if (test.info().status === test.info().expectedStatus) return
    const path = test.info().outputPath('browser-errors.txt')
    // A report that cannot be written must not replace the failure it describes.
    await writeFile(path, lines.join('\n'))
      .then(() => test.info().attach('browser-errors.txt', { path, contentType: 'text/plain' }))
      .catch((reason) => console.warn('browser-errors.txt não foi anexado', reason))
  })
}
