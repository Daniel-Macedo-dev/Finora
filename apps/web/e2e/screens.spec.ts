import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { STATES, type ScreenState } from './screen-states.ts'
import {
  beforeBuild,
  BUILD,
  BUILD_ORIGIN,
  differingPixels,
  inFlight,
  openPage,
  OUTPUT,
  settled,
  SIZES,
  STABLE_PIXELS,
  type Findings,
  type Scheme,
  type Size,
} from './screens.ts'

/**
 * The capture command (npm run shots; see docs/testing.md): one test per page,
 * state, size and theme, over the build in dist and a made-up API. It fails when
 * a state does not show up, the app calls something with no made-up answer or a
 * page error happens; what it measures and any difference are only reported.
 *
 * Without VISUAL_QA nothing is declared, so the e2e run keeps its count of tests.
 */
if (process.env.VISUAL_QA) {
  test.use({ launchOptions: { args: STABLE_PIXELS } })

  for (const state of STATES) {
    for (const size of SIZES) {
      for (const scheme of ['light', 'dark'] as const) {
        const viewport = `${size.width}x${size.height}`
        const name = `${state.page}-${state.state}-${viewport}-${scheme}`
        test(`${state.page} ${state.state} ${viewport} ${scheme}`, async ({ browser }, info) => {
          const unknown = new Set<string>()
          const errors: string[] = []
          try {
            const { page, png } = await capture(browser, state, size, scheme, BUILD, unknown, errors)
            mkdirSync(join(OUTPUT, 'after'), { recursive: true })
            writeFileSync(join(OUTPUT, 'after', `${name}.png`), png)
            const found: Findings = { image: `../after/${name}.png`, ...(await measure(page)) }

            const before = beforeBuild()
            if (before) {
              const folder = join(OUTPUT, `before-${before.hash}`)
              const file = join(folder, `${name}.png`)
              let missing = ''
              // Taken once from that build, then reused by the runs that follow.
              if (!existsSync(file)) {
                const theirs: string[] = []
                const known = unknown.size
                try {
                  const old = await capture(browser, state, size, scheme, before.folder, unknown, theirs)
                  await old.page.context().close()
                  if (theirs.length === 0 && unknown.size === known) {
                    mkdirSync(folder, { recursive: true })
                    // Renamed into place: an interrupted run leaves no half picture to reuse.
                    // One part per worker: --repeat-each takes the same picture side by side.
                    const part = `${file}.${info.workerIndex}.part`
                    writeFileSync(part, old.png)
                    renameSync(part, file)
                  } else {
                    missing = theirs[0] ?? 'the earlier build made a call with no made-up answer'
                  }
                } catch (error) {
                  missing = `the earlier build did not reach this state: ${String(error).split('\n')[0]}`
                }
              }
              if (missing) {
                found.before = { missing }
              } else {
                const { count, where } = await differingPixels(page, readFileSync(file), png)
                found.before = { pixels: count, where }
              }
            }
            await info.attach('screen', { body: JSON.stringify(found), contentType: 'application/json' })
          } finally {
            // Said even when a step failed first: it is usually why it failed.
            // Named in the first line, which is what the report keeps.
            expect.soft([...unknown], `API calls without made-up data: ${[...unknown].join(', ')}`).toEqual([])
            expect.soft(errors, `page errors: ${errors.map((error) => error.split('\n')[0]).join(' | ')}`).toEqual([])
          }
        })
      }
    }
  }
}

/** Takes a state of one build to the screen and shoots it once it is still. */
async function capture(
  browser: Browser,
  state: ScreenState,
  size: Size,
  scheme: Scheme,
  build: string,
  unknown: Set<string>,
  errors: string[],
) {
  const signedIn = state.signedIn ?? true
  const page = await openPage(browser, { size, scheme, signedIn, replies: state.replies, build }, unknown)
  page.on('pageerror', (error) => errors.push(error.message))
  // The fixed clock runs the timers itself and only logs what they throw. This
  // goes in after it and throws it again, so that it is a page error.
  await page.addInitScript(() => {
    for (const timer of ['setTimeout', 'setInterval', 'requestAnimationFrame'] as const) {
      const start = window[timer] as (callback: unknown, ...rest: unknown[]) => number
      Object.assign(window, {
        [timer]: (callback: unknown, ...rest: unknown[]) =>
          start(
            typeof callback !== 'function'
              ? callback
              : (...args: unknown[]) => {
                  try {
                    callback(...args)
                  } catch (error) {
                    queueMicrotask(() => {
                      throw error
                    })
                  }
                },
            ...rest,
          ),
      })
    }
  })
  const waiting = inFlight(page)
  // A plain page whole; after clicks, what the window shows.
  const shoot = () =>
    page.screenshot({ fullPage: state.steps === undefined, animations: 'disabled', caret: 'hide' })
  await page.goto(`${BUILD_ORIGIN}${state.path}`)
  if (state.steps) {
    // No step until the page it starts from is done, so that a click never
    // races data that is still arriving.
    const start = STATES.find((other) => other.state === 'loaded' && other.path === state.path)!
    await settled(page, `${start.page} loaded`, start.requires, waiting, shoot)
    await state.steps(page)
  }
  const png = await settled(page, `${state.page} ${state.state}`, state.requires, waiting, shoot)
  return { page, png }
}

/** What a person would otherwise have to look for in the picture. */
function measure(page: Page): Promise<Omit<Findings, 'image' | 'before'>> {
  return page.evaluate(() => {
    const root = document.documentElement
    const name = (element: Element) => {
      const classes = [...element.classList].slice(0, 2).map((part) => `.${part}`).join('')
      const words = (element.getAttribute('aria-label') ?? element.textContent ?? '').replace(/\s+/g, ' ').trim()
      return `${element.tagName.toLowerCase()}${classes}${words ? ` "${words.slice(0, 40)}"` : ''}`
    }
    /** Ten names at most: past that the picture has to be opened anyway. */
    const shortened = (names: string[]) =>
      names.length > 10 ? [...names.slice(0, 10), `and ${names.length - 10} more`] : names
    const sideways = (element: Element) => Math.max(0, element.scrollWidth - element.clientWidth)

    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1)
    const scrollers = dialog
      ? [dialog, ...dialog.querySelectorAll('*')].filter((element) =>
          ['auto', 'scroll'].includes(getComputedStyle(element).overflowX))
      : []

    const cut: Element[] = []
    const outside: Element[] = []
    for (const element of document.body.querySelectorAll('*')) {
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
      if (element.closest('.visually-hidden')) continue
      const box = element.getBoundingClientRect()
      // A pixel or less is text kept for screen readers.
      if (box.width <= 1 || box.height <= 1) continue
      const style = getComputedStyle(element)
      if (
        ['hidden', 'clip'].includes(style.overflowX)
        && element.clientWidth > 1
        && element.scrollWidth > element.clientWidth
        && element.textContent?.trim()
      ) {
        cut.push(element)
      }

      // Parked past the top or the left on purpose, as the skip link is.
      if (box.right <= 0 || box.bottom + window.scrollY <= 0) continue
      // Only what is left after the boxes around it clip or scroll it.
      let { left, right, top, bottom } = box
      let layer = false
      for (let node: Element | null = element; node && node !== document.body; node = node.parentElement) {
        const around = getComputedStyle(node)
        if (node !== element && (around.overflowX !== 'visible' || around.overflowY !== 'visible')) {
          const frame = node.getBoundingClientRect()
          left = Math.max(left, frame.left)
          right = Math.min(right, frame.right)
          top = Math.max(top, frame.top)
          bottom = Math.min(bottom, frame.bottom)
        }
        if (node.matches('dialog, [role="menu"], [role="listbox"]') || around.position === 'fixed') layer = true
        // Nothing further out clips a box that is fixed to the window.
        if (around.position === 'fixed' || node.matches('dialog')) break
      }
      if (right <= left || bottom <= top) continue
      // A page scrolls down, so only what floats over it can leave by the top or bottom.
      if (
        left < -0.5
        || right > root.clientWidth + 0.5
        || (layer && (top < -0.5 || bottom > window.innerHeight + 0.5))
      ) {
        outside.push(element)
      }
    }
    // The outermost is enough: what is inside it left with it.
    const outermost = outside.filter((element) => !outside.some((other) => other !== element && other.contains(element)))

    const focused = document.activeElement
    let focus: Findings['focus'] = null
    if (focused && focused !== document.body) {
      const clear = /transparent|rgba\([^)]*,\s*0\)|\/\s*0\)/
      const ringed = (element: Element) => {
        const style = getComputedStyle(element)
        const outline = style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) > 0 && !clear.test(style.outlineColor)
        // Each layer of the shadow, without splitting inside its colour.
        const shadow = style.boxShadow !== 'none' && style.boxShadow.split(/,(?![^(]*\))/).some((layer) =>
          !clear.test(layer)
          && layer.replace(/[a-z]+\([^)]*\)/g, '').split(/\s+/).some((length) => Math.abs(parseFloat(length)) > 0))
        return outline || shadow
      }
      // A field with a prefix draws the ring on the frame around it, which is no taller than it.
      const frame = focused.parentElement
      const framed = focused.matches('input, select, textarea')
        && frame !== null
        && frame.getBoundingClientRect().height <= focused.getBoundingClientRect().height + 8
        && ringed(frame)
      focus = { element: name(focused), ring: ringed(focused) || framed }
    }

    return {
      sideways: {
        page: sideways(root),
        dialog: dialog ? Math.max(0, ...scrollers.map(sideways), sideways(dialog)) : null,
      },
      cut: shortened(cut.map(name)),
      outside: shortened(outermost.map(name)),
      focus,
    }
  })
}
