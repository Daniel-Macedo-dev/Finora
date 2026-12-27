// Job W: the new version installed clean, with synthetic data. How much room the page gets in the
// installed app at the opening and at the minimum window size, what the pages, the header menu and a
// dialog look like there, and what a start file that does not load shows. Each part is its own step,
// so one that fails does not stop the later ones.
import fs from 'node:fs'
import path from 'node:path'

const OPENING = { key: 'opening', label: 'opening size', width: 1280, height: 800 }
const MINIMUM = { key: 'minimum', label: 'minimum size', width: 1000, height: 700 }
const SIZES = [OPENING, MINIMUM]

const PARTS = [
  ['home', 'Início'],
  ['transactions', 'Transações'],
  ['exchange', 'Câmbio'],
  ['card', 'A card'],
  ['invoice', 'Its invoice'],
  ['notifications', 'Notificações'],
  ['menu', 'Header with a menu open'],
  ['purchase', '"Nova compra" open'],
  ['refused', '"Nova compra" after a refused save'],
]

const stepId = (size, part) => `W-${size.key}-${part}`

export const WINDOW_STEPS = [
  ['1-session', 'Session facts'],
  ['A-build', 'Installer built from this commit'],
  ['W0-screen', 'Screen large enough for the window'],
  ['W1-install', 'Silent install of the built version on a clean runner'],
  ['W2-data', 'Synthetic person and data'],
  ...SIZES.flatMap((size) => [
    [`W-${size.key}-room`, `Room for the page at the ${size.label}`],
    ...PARTS.map(([part, title]) => [stepId(size, part), `${title}, ${size.label}`]),
  ]),
  ['S1-start-failure', 'A start file does not load: the message'],
  ['S2-start-back', 'The file is back, the button pressed, the app open'],
]

/* ---------- read inside the page ---------- */

const measure = () => {
  const root = document.documentElement
  const box = document.createElement('div')
  box.style.cssText = 'position:absolute;top:-300px;width:100px;height:100px;overflow:scroll'
  document.body.append(box)
  const scrollbarWidth = box.offsetWidth - box.clientWidth
  box.remove()
  return {
    innerWidth: window.innerWidth,
    innerHeight: window.innerHeight,
    devicePixelRatio: window.devicePixelRatio,
    scrollbarWidth,
    pageScrollbarWidth: window.innerWidth - root.clientWidth,
    clientWidth: root.clientWidth,
    scrollWidth: root.scrollWidth,
    scrollHeight: root.scrollHeight,
    headerFit: document.querySelector('.shell-bar')?.dataset.fit ?? null,
  }
}

const insideWindow = (element) => {
  const r = element.getBoundingClientRect()
  return r.width > 0 && r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth
}

/** The focused element: is it inside the window, and is it what is drawn at its own middle? */
const focused = () => {
  const el = document.activeElement
  const r = el.getBoundingClientRect()
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
  return {
    what: (el.labels?.[0]?.textContent || el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 60),
    tag: el.tagName,
    inDialog: Boolean(el.closest('dialog')),
    submit: el.getAttribute('type') === 'submit',
    inside: r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth,
    covered: !(hit && (el === hit || el.contains(hit))),
  }
}

/* ---------- the run ---------- */

export async function windowRun(ctx) {
  const { step, NotProven, call, sleep, psJson, tryShot, OUT } = ctx

  const needPage = () => {
    const page = ctx.page()
    if (!page) throw new NotProven('the app window is not available (see the earlier steps)')
    return page
  }

  await step('W0-screen', 3, async (facts) => {
    Object.assign(facts, psJson('display.ps1'))
    if (facts.width < OPENING.width || facts.workingHeight < OPENING.height) {
      throw new NotProven(`the screen is ${facts.width}x${facts.height}: the sizes below may be cut`)
    }
  })

  await step('W1-install', 6, ctx.installBuilt)

  await step('W2-data', 8, ctx.registerAndSeed)

  /** Shows one address of the app and waits for its heading. */
  async function go(route, heading) {
    const page = needPage()
    await page.goto(`${ctx.origin()}${route}`)
    const title = heading ? page.getByRole('heading', { level: 1, name: heading }) : ctx.homeHeading(page)
    await title.first().waitFor({ state: 'visible', timeout: 30_000 })
    await sleep(1500)
    return page
  }

  /** The measures and the picture of what is on screen; sideways scroll is a failure. */
  async function record(page, id, facts) {
    Object.assign(facts, await page.evaluate(measure))
    facts.sidewaysScroll = facts.scrollWidth - facts.clientWidth
    facts.picture = `${id}.png`
    await page.screenshot({ path: path.join(OUT, facts.picture) })
  }

  const noSidewaysScroll = (facts) => {
    if (facts.sidewaysScroll > 0) throw new Error(`the page scrolls sideways by ${facts.sidewaysScroll} px`)
  }

  const firstCard = async () => {
    const [card] = await call('GET', '/credit-cards')
    if (!card) throw new NotProven('there is no card (see W2-data)')
    return card
  }

  async function openPurchase() {
    const card = await firstCard()
    const page = await go(`/credit-cards/${card.id}`, card.name)
    await page.getByRole('button', { name: 'Nova compra' }).first().click({ timeout: 20_000 })
    const dialog = page.getByRole('dialog', { name: 'Nova compra no cartão' })
    await dialog.waitFor({ state: 'visible', timeout: 20_000 })
    await sleep(1000)
    return { page, dialog }
  }

  const parts = {
    home: async (id, facts) => {
      const page = await go('/dashboard', null)
      await record(page, id, facts)
      tryShot(`${id}-desktop`, facts)
      noSidewaysScroll(facts)
    },
    transactions: async (id, facts) => {
      await record(await go('/transactions', 'Transações'), id, facts)
      noSidewaysScroll(facts)
    },
    exchange: async (id, facts) => {
      await record(await go('/exchange-rates', 'Câmbio'), id, facts)
      noSidewaysScroll(facts)
    },
    card: async (id, facts) => {
      const card = await firstCard()
      await record(await go(`/credit-cards/${card.id}`, card.name), id, facts)
      noSidewaysScroll(facts)
    },
    invoice: async (id, facts) => {
      const card = await firstCard()
      const [invoice] = await call('GET', `/credit-cards/${card.id}/invoices`)
      if (!invoice) throw new NotProven('the card has no invoice (see W2-data)')
      await record(await go(`/credit-cards/${card.id}/invoices/${invoice.id}`, /^Fatura/), id, facts)
      noSidewaysScroll(facts)
    },
    notifications: async (id, facts) => {
      await record(await go('/notifications', 'Notificações'), id, facts)
      noSidewaysScroll(facts)
    },
    menu: async (id, facts) => {
      const page = await go('/dashboard', null)
      const fit = await page.evaluate(measure)
      // Where the four menus do not fit, one button stands for them.
      facts.menu = fit.headerFit === 'joined' ? 'Mais telas' : 'Ajustes'
      await page.locator('.shell-menus').getByRole('button', { name: facts.menu }).click({ timeout: 20_000 })
      const link = page.getByRole('link', { name: /^Câmbio/ })
      await link.waitFor({ state: 'visible', timeout: 20_000 })
      await sleep(1000)
      facts.cambioLinkInsideWindow = await link.evaluate(insideWindow)
      await record(page, id, facts)
      noSidewaysScroll(facts)
    },
    purchase: async (id, facts) => {
      const { page } = await openPurchase()
      await record(page, id, facts)
      noSidewaysScroll(facts)
    },
    refused: async (id, facts) => {
      const { page, dialog } = await openPurchase()
      await dialog.getByLabel('Descrição').fill('Compra acima do limite')
      await dialog.getByLabel('Categoria').selectOption({ index: 1 })
      await dialog.getByLabel(/^Valor total/).fill('999999')
      const save = dialog.getByRole('button', { name: 'Registrar compra' })
      await save.click()
      // The footer's alert is the answer of the API; the one beside the fields shows before it.
      const refusal = dialog.locator('.cc-form-foot [role="alert"]').first()
      await refusal.waitFor({ state: 'visible', timeout: 30_000 })
      await sleep(1000)
      facts.refusal = await refusal.innerText()
      facts.refusalInsideWindow = await refusal.evaluate(insideWindow)
      facts.saveInsideWindow = await save.evaluate(insideWindow)
      await record(page, id, facts)

      // Through every field by Tab: none may be outside the window or under the held footer.
      await dialog.getByLabel('Descrição').focus()
      facts.tabbed = [await page.evaluate(focused)]
      // A date field takes several presses.
      for (let i = 0; i < 20; i++) {
        await page.keyboard.press('Tab')
        await sleep(300)
        const at = await page.evaluate(focused)
        if (!at.inDialog) break
        facts.tabbed.push(at)
        if (at.tag === 'TEXTAREA') await page.screenshot({ path: path.join(OUT, `${id}-notes.png`) })
        if (at.submit) break
      }
      const hidden = facts.tabbed.filter((at) => !at.inside || at.covered).map((at) => at.what)
      if (!facts.refusalInsideWindow || !facts.saveInsideWindow) throw new Error('the refusal or the save button is outside the window')
      if (!facts.tabbed.some((at) => at.tag === 'TEXTAREA')) throw new Error('Tab did not reach the notes field')
      if (hidden.length) throw new Error(`reached by Tab but outside the window or covered: ${hidden.join(', ')}`)
      noSidewaysScroll(facts)
    },
  }

  for (const size of SIZES) {
    await step(`W-${size.key}-room`, 4, async (facts) => {
      needPage()
      // The opening size is read as the app opened it, untouched.
      facts.window = psJson('window.ps1', size === OPENING ? [] : ['-Width', String(size.width), '-Height', String(size.height)])
      const page = await go('/dashboard', null)
      await record(page, `W-${size.key}-room`, facts)
      const { outerWidth, outerHeight } = facts.window
      // A few pixels are the invisible resize border; more means the screen or the app cut it.
      if (Math.abs(outerWidth - size.width) > 16 || Math.abs(outerHeight - size.height) > 16) {
        throw new Error(`the window is ${outerWidth}x${outerHeight}, not ${size.width}x${size.height}`)
      }
      noSidewaysScroll(facts)
    })
    for (const [part] of PARTS) {
      const id = stepId(size, part)
      await step(id, 3, async (facts) => {
        needPage()
        facts.window = psJson('window.ps1')
        await parts[part](id, facts)
        return 'see picture'
      })
    }
  }

  /* ---------- a start file that does not load ---------- */

  // The request is cut from outside, through the DevTools protocol, with the service worker
  // bypassed so that it cannot answer from its cache. Nothing of the installed app is changed.
  let fault = null
  await step('S1-start-failure', 5, async (facts) => {
    const page = needPage()
    facts.window = psJson('window.ps1', ['-Width', String(OPENING.width), '-Height', String(OPENING.height)])
    await go('/dashboard', null)
    const entry = await page.evaluate(() => document.querySelector('script[type="module"][src]')?.getAttribute('src'))
    if (!entry) throw new NotProven('the page has no module entry script')
    facts.cutFile = entry
    const session = await page.context().newCDPSession(page)
    await session.send('Network.enable')
    await session.send('Network.setBypassServiceWorker', { bypass: true })
    let aborted = 0
    const matches = (url) => url.pathname === new URL(entry, ctx.origin()).pathname
    const handler = (route) => {
      aborted += 1
      return route.abort()
    }
    await page.route(matches, handler)
    fault = {
      restore: async () => {
        await page.unroute(matches, handler)
        await session.send('Network.setBypassServiceWorker', { bypass: false })
      },
    }
    await page.reload()
    const message = page.getByRole('alert').filter({ hasText: 'O Finora não conseguiu abrir' })
    const shown = await message.waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false)
    facts.requestsCut = aborted
    facts.text = await page.locator('body').innerText()
    facts.picture = 'S1-start-failure.png'
    await page.screenshot({ path: path.join(OUT, facts.picture) })
    tryShot('S1-start-failure-desktop', facts)
    if (!aborted) throw new NotProven('no request for the start file was cut, so nothing was tested')
    if (!shown) throw new Error('the message "O Finora não conseguiu abrir" did not show')
    return 'see picture'
  })

  await step('S2-start-back', 5, async (facts) => {
    const page = needPage()
    if (!fault) throw new NotProven('no file was cut (see S1-start-failure)')
    const button = page.getByRole('button', { name: 'Recarregar o aplicativo' })
    const offered = await button.isVisible()
    await fault.restore()
    if (!offered) throw new NotProven('there was no button to press (see S1-start-failure)')
    await button.click()
    await ctx.homeHeading(page).waitFor({ state: 'visible', timeout: 60_000 })
    facts.picture = 'S2-start-back.png'
    await page.screenshot({ path: path.join(OUT, facts.picture) })
    if (results(ctx, 'S1-start-failure') !== 'see picture') {
      throw new NotProven('the app opens, but the failure before it was not proven (see S1-start-failure)')
    }
  })

  try {
    await ctx.closeOpenApp({})
  } catch (error) {
    console.log(`CLOSE FAILED ${error.message}`)
  }
  ctx.keepLogs()
  fs.writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify(ctx.summary(), null, 2))
}

const results = (ctx, id) => ctx.summary().find((line) => line.step === id)?.status
