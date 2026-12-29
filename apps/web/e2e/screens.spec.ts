import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { STATES, type ScreenState } from './screen-states.ts'
import {
  beforeBuild,
  BUILD,
  BUILD_ORIGIN,
  differingPixels,
  inFlight,
  LONG_STARTS,
  named,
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
          // Every page opened here, for this build and the earlier one.
          const contexts: BrowserContext[] = []
          try {
            const { page, png } = await capture(browser, state, size, scheme, BUILD, contexts, unknown, errors)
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
                  const old = await capture(browser, state, size, scheme, before.folder, contexts, unknown, theirs)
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
            await Promise.all(contexts.map((context) => context.close()))
            // Said even when a step failed first: it is usually why it failed.
            // Named in the first line, which is what the report keeps.
            expect.soft([...unknown], `API calls without made-up data: ${[...unknown].join(', ')}`).toEqual([])
            expect.soft(errors, `page errors: ${errors.map((error) => error.split('\n')[0]).join(' | ')}`).toEqual([])
          }
        })
      }
    }
  }

  // The same states with every typed text as long as the API takes it: measured
  // and reported, nothing fails over what is found.
  for (const state of STATES.filter(showsTypedText)) {
    const size = SIZES[0]
    const viewport = `${size.width}x${size.height}`
    test(`${state.page} ${state.state} ${viewport} light long-names`, async ({ browser }, info) => {
      const unknown = new Set<string>()
      const errors: string[] = []
      const contexts: BrowserContext[] = []
      try {
        const { page, png } = await capture(browser, state, size, 'light', BUILD, contexts, unknown, errors, true)
        const name = `${state.page}-${state.state}-${viewport}-light-long-names`
        mkdirSync(join(OUTPUT, 'after'), { recursive: true })
        writeFileSync(join(OUTPUT, 'after', `${name}.png`), png)
        const found: Findings = { image: `../after/${name}.png`, ...(await measure(page, LONG_STARTS)) }
        await info.attach('screen', { body: JSON.stringify(found), contentType: 'application/json' })
      } finally {
        await Promise.all(contexts.map((context) => context.close()))
        expect.soft([...unknown], `API calls without made-up data: ${[...unknown].join(', ')}`).toEqual([])
        expect.soft(errors, `page errors: ${errors.map((error) => error.split('\n')[0]).join(' | ')}`).toEqual([])
      }
    })
  }
}

/** Signed in, with data: not a whole page that failed, is empty or is still loading. */
function showsTypedText({ state, signedIn }: ScreenState) {
  return (signedIn ?? true) && !/^(error|loading|first-use)$|(^|-)empty/.test(state)
}

/** Takes a state of one build to the screen and shoots it once it is still. */
async function capture(
  browser: Browser,
  state: ScreenState,
  size: Size,
  scheme: Scheme,
  build: string,
  contexts: BrowserContext[],
  unknown: Set<string>,
  errors: string[],
  long = false,
) {
  const signedIn = state.signedIn ?? true
  const page = await openPage(browser, { size, scheme, signedIn, replies: state.replies, build, long }, unknown)
  contexts.push(page.context())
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
  // A plain page whole; after clicks, what the window shows, unless the state says otherwise.
  const shoot = () =>
    page.screenshot({ fullPage: state.whole ?? state.steps === undefined, animations: 'disabled', caret: 'hide' })
  await page.goto(`${BUILD_ORIGIN}${state.path}`)
  if (state.steps) {
    // No step until the page it starts from is done, so that a click never
    // races data that is still arriving.
    const start = STATES.find((other) => other.state === 'loaded' && other.path === state.path)!
    await settled(page, `${start.page} loaded`, shown(page, start.requires), waiting, shoot)
    await state.steps(page)
    // A whole page is shot from its top, or the sticky header lands in the middle of it.
    if (state.whole) await page.evaluate(() => window.scrollTo(0, 0))
  }
  const png = await settled(page, `${state.page} ${state.state}`, shown(page, state.requires), waiting, shoot)
  return { page, png }
}

/** The text that proves a state drew, as this page shows it. */
const shown = (page: Page, proof: string | RegExp) => (typeof proof === 'string' ? named(page, proof) : proof)

/** What a person would otherwise have to look for in the picture. */
function measure(page: Page, longStarts?: string[]): Promise<Omit<Findings, 'image' | 'before'>> {
  return page.evaluate((longStarts) => {
    const root = document.documentElement
    const name = (element: Element) => {
      const classes = [...element.classList].slice(0, 2).map((part) => `.${part}`).join('')
      const words = (element.getAttribute('aria-label') ?? element.textContent ?? '').replace(/\s+/g, ' ').trim()
      return `${element.tagName.toLowerCase()}${classes}${words ? ` "${words.slice(0, 40)}"` : ''}`
    }
    /** Ten names at most: past that the picture has to be opened anyway. */
    const shortened = (names: string[]) =>
      !longStarts && names.length > 10 ? [...names.slice(0, 10), `and ${names.length - 10} more`] : names
    const sideways = (element: Element) => Math.max(0, element.scrollWidth - element.clientWidth)

    const dialog = [...document.querySelectorAll('dialog[open]')].at(-1)
    const scrollers = dialog
      ? [dialog, ...dialog.querySelectorAll('*')].filter((element) =>
          ['auto', 'scroll'].includes(getComputedStyle(element).overflowX))
      : []

    const cut: Element[] = []
    const outside: Element[] = []
    const ellipsis: Element[] = []
    // What a hard cut hides, to tell a lost line from a few stray pixels.
    const hidden = new Map<Element, string>()
    for (const element of document.body.querySelectorAll('*')) {
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue
      if (element.closest('.visually-hidden')) continue
      const box = element.getBoundingClientRect()
      // A pixel or less is text kept for screen readers.
      if (box.width <= 1 || box.height <= 1) continue
      const style = getComputedStyle(element)
      const wide = ['hidden', 'clip'].includes(style.overflowX)
        && element.clientWidth > 1
        && element.scrollWidth > element.clientWidth
      // With long names, lines lost below count too; a pixel is rounding.
      const tall = longStarts !== undefined
        && ['hidden', 'clip'].includes(style.overflowY)
        && element.clientHeight > 1
        && element.scrollHeight > element.clientHeight + 1
      if ((wide || tall) && element.textContent?.trim()) {
        const meant = longStarts !== undefined
          && (style.getPropertyValue('-webkit-line-clamp') !== 'none' || (!tall && style.textOverflow === 'ellipsis'))
        ;(meant ? ellipsis : cut).push(element)
        if (longStarts) {
          const beyond = [wide ? `${sideways(element)}px at the side` : '', tall ? `${element.scrollHeight - element.clientHeight}px below` : '']
          hidden.set(element, ` (${beyond.filter(Boolean).join(', ')})`)
        }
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

    const focused = document.activeElement as HTMLElement | null
    let focus: Findings['focus'] = null
    if (focused && focused !== document.body) {
      const clear = /transparent|rgba\([^)]*,\s*0\)|\/\s*0\)/
      /** What an element and its pseudo-elements paint that a ring can be made of. */
      const painted = (element: Element) => [null, '::before', '::after'].flatMap((pseudo) => {
        const style = getComputedStyle(element, pseudo)
        if (pseudo && style.content === 'none') return []
        const seen: string[] = []
        const line = (what: string, kind: string, width: string, colour: string) => {
          if (kind !== 'none' && parseFloat(width) > 0 && !clear.test(colour)) seen.push(`${what} ${kind} ${width} ${colour}`)
        }
        line(`outline at ${style.outlineOffset}`, style.outlineStyle, style.outlineWidth, style.outlineColor)
        for (const side of ['top', 'right', 'bottom', 'left']) {
          const of = (part: string) => style.getPropertyValue(`border-${side}-${part}`)
          line(`border ${side}`, of('style'), of('width'), of('color'))
        }
        // Each layer of the shadow, without splitting inside its colour.
        for (const layer of style.boxShadow.split(/,(?![^(]*\))/)) {
          const lengths = layer.replace(/[a-z]+\([^)]*\)/g, '').split(/\s+/)
          if (!clear.test(layer) && lengths.some((length) => Math.abs(parseFloat(length)) > 0)) {
            seen.push(`shadow ${layer.trim()}`)
          }
        }
        if (!clear.test(style.backgroundColor)) seen.push(`fill ${style.backgroundColor}`)
        if (style.backgroundImage !== 'none') seen.push(`image ${style.backgroundImage}`)
        return seen.map((what) => `${pseudo ?? ''} ${what}`)
      })

      // A field with a prefix draws the ring on the frame around it, which is no taller than it.
      const frame = focused.parentElement
      const framed = focused.matches('input, select, textarea')
        && frame !== null
        && frame.getBoundingClientRect().height <= focused.getBoundingClientRect().height + 8
      const looks = () => [focused, ...(framed ? [frame] : [])].map(painted)

      // A ring is what focus adds, so look again without it. The app must not
      // hear of this (a menu would close, a field would complain), and a colour
      // still easing would pass for no change.
      const hush = (event: Event) => event.stopImmediatePropagation()
      const events = ['blur', 'focus', 'focusin', 'focusout']
      for (const type of events) window.addEventListener(type, hush, true)
      const calm = document.head.appendChild(document.createElement('style'))
      calm.textContent = '*, *::before, *::after { transition: none !important }'
      const focusVisible = focused.matches(':focus-visible')
      const lit = looks()
      focused.blur()
      const unlit = looks()
      focused.focus({ preventScroll: true, focusVisible } as FocusOptions)
      calm.remove()
      for (const type of events) window.removeEventListener(type, hush, true)

      const ring = lit.some((seen, index) => seen.some((what) => !unlit[index].includes(what)))
      focus = { element: name(focused), ring }
    }

    return {
      sideways: {
        page: sideways(root),
        dialog: dialog ? Math.max(0, ...scrollers.map(sideways), sideways(dialog)) : null,
      },
      cut: shortened(cut.map((element) => `${name(element)}${hidden.get(element) ?? ''}`)),
      outside: shortened(outermost.map(name)),
      focus,
      ...(longStarts && {
        long: {
          ellipsis: ellipsis.map(name),
          onScreen: longStarts.some((start) => document.body.innerText.toLowerCase().includes(start.toLowerCase())),
        },
      }),
    }
  }, longStarts)
}
