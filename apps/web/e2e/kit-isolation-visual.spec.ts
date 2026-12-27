import { writeFileSync } from 'node:fs'
import { expect, test, type Page } from '@playwright/test'
import { differingPixels, drawn, openPage, PUBLIC, SIGNED_IN, SIZES, STABLE_PIXELS, still } from './screens.ts'

/**
 * Pages move to the component kit one at a time, and so far the entries page is
 * the one on it. Every other loaded screen, and the app header above that page,
 * must be pixel for pixel what a frozen build of the previous tree draws.
 *
 * The shared empty, error and loading states are on the kit on every page, so
 * they are not held to the earlier build: each list a route here draws is given
 * something to show, which keeps the whole screen comparable. A screen that is
 * an empty state whatever the data is compared above the page only.
 *
 * Opt-in: VISUAL_QA=1, and for that comparison KIT_BASE_URL too (a server with
 * that earlier build). The API is answered with made-up data (see screens.ts),
 * so no backend is needed.
 */
const BASE = process.env.KIT_BASE_URL ?? ''

test.skip(!process.env.VISUAL_QA, 'só com VISUAL_QA=1')
test.setTimeout(420_000)
test.use({ launchOptions: { args: STABLE_PIXELS } })

/** The screen of a route, loaded and no longer changing. */
async function settledShot(page: Page, url: string, proof: string | RegExp, header: boolean) {
  await page.goto(url)
  await page.waitForLoadState('networkidle')
  await drawn(page, url, proof)
  await expect(page.getByRole('button', { name: 'Tentar novamente' })).toHaveCount(0)
  return still(page, url, () =>
    header
      ? page.locator('.shell-header').screenshot({ animations: 'disabled', caret: 'hide' })
      : page.screenshot({ fullPage: true, animations: 'disabled', caret: 'hide' }),
  )
}

/** A form dialog of another page, and the question it asks before closing. */
async function otherDialog(page: Page, origin: string): Promise<Array<[string, Buffer]>> {
  await page.goto(`${origin}/accounts`)
  await page.getByRole('button', { name: 'Nova conta' }).first().click()
  const dialog = page.getByRole('dialog', { name: 'Nova conta' })
  await expect(dialog).toBeVisible()
  await page.waitForLoadState('networkidle')
  const shoot = () => page.screenshot({ animations: 'disabled', caret: 'hide' })
  const form = await still(page, 'the dialog', shoot)
  await dialog.getByRole('textbox').first().fill('Reserva exemplo')
  await page.keyboard.press('Escape')
  await expect(page.getByRole('alertdialog')).toBeVisible()
  return [
    ['dialog', form],
    ['dialog-question', await still(page, 'the question', shoot)],
  ]
}

test('the entries page follows a theme switched with it open', async ({ browser, baseURL }) => {
  const unknown = new Set<string>()
  const page = await openPage(browser, { size: SIZES[1], scheme: 'light', signedIn: true }, unknown)
  await page.goto(`${baseURL}/transactions`)
  await expect(page.getByText('Mercado exemplo')).toBeVisible()

  // What each part paints, beside what its token is worth on this page now.
  const painted = () =>
    page.evaluate(() => {
      const worth = (token: string) => {
        const probe = document.body.appendChild(document.createElement('i'))
        probe.style.color = `var(${token})`
        const colour = getComputedStyle(probe).color
        probe.remove()
        return colour
      }
      const style = (selector: string) => getComputedStyle(document.querySelector(selector)!)
      const button = style('.page-actions button[data-slot="button"]')
      const field = style('input.tx-search')
      return {
        'kit button, fill': [button.backgroundColor, worth('--cta-bg')],
        'kit button, ink': [button.color, worth('--cta-ink')],
        'field, fill': [field.backgroundColor, worth('--bg-surface')],
        'field, edge': [field.borderTopColor, worth('--control-border')],
        'rule under the day': [style('.tx-day').borderBottomColor, worth('--border')],
      }
    })
  // Colours ease from one theme to the other: wait for each to reach its token.
  const settled = async () => {
    await expect
      .poll(async () => Object.entries(await painted()).filter(([, [shown, token]]) => shown !== token))
      .toEqual([])
    return painted()
  }

  const light = await settled()
  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark')
  const dark = await settled()

  for (const part of Object.keys(light) as Array<keyof typeof light>) {
    expect(dark[part][0], part).not.toBe(light[part][0])
  }
  expect([...unknown], 'API reads without made-up data').toEqual([])
  await page.context().close()
})

test.describe('beside the earlier build', () => {
  test.skip(!BASE, 'só com KIT_BASE_URL')

  for (const size of SIZES) {
    for (const scheme of ['light', 'dark'] as const) {
      test(`nothing outside the entries page changes, ${size.width}x${size.height} ${scheme}`, async ({
        browser,
        baseURL,
      }, info) => {
        const unknown = new Set<string>()
        const different: string[] = []
        for (const signedIn of [false, true]) {
          const options = { size, scheme, signedIn }
          const before = await openPage(browser, options, unknown)
          const after = await openPage(browser, options, unknown)
          const routes: Array<[string, string | RegExp, boolean]> = signedIn
            ? [
                ...SIGNED_IN.map(([path, proof]): [string, string | RegExp, boolean] => [path, proof, false]),
                // Above the page only: the entries page is on the kit, and
                // offline sync with no unlocked copy is an empty state.
                ['/transactions', 'Mercado exemplo', true],
                ['/offline-sync', /offline/i, true],
              ]
            : PUBLIC.map(([path, proof]) => [path, proof, false])
          for (const [path, proof, header] of routes) {
            const was = await settledShot(before, `${BASE}${path}`, proof, header)
            const is = await settledShot(after, `${baseURL}${path}`, proof, header)
            const { count, where } = await differingPixels(after, was, is)
            if (count > 0) {
              const name = `${path.replace(/\W+/g, '-').slice(1)}${header ? '-header' : ''}`
              writeFileSync(info.outputPath(`${name}-base.png`), was)
              writeFileSync(info.outputPath(`${name}-current.png`), is)
              different.push(`${path}${header ? ' (header)' : ''}: ${count} pixels (${where})`)
            }
          }
          if (signedIn) {
            const were = await otherDialog(before, BASE)
            const are = await otherDialog(after, baseURL!)
            for (const [index, [name, was]] of were.entries()) {
              const { count, where } = await differingPixels(after, was, are[index][1])
              if (count > 0) {
                writeFileSync(info.outputPath(`${name}-base.png`), was)
                writeFileSync(info.outputPath(`${name}-current.png`), are[index][1])
                different.push(`${name} of /accounts: ${count} pixels (${where})`)
              }
            }
          }
          await before.context().close()
          await after.context().close()
        }
        expect([...unknown], 'API reads without made-up data').toEqual([])
        expect(different, 'screens that changed').toEqual([])
      })
    }
  }
})
