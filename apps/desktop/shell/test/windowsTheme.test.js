'use strict'

// The shell's own windows look like the app that opens after them: every colour here is read from the
// web app's tokens (apps/web/src/index.css), in the light theme and in the dark one.

const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const fs = require('node:fs')
const Module = require('node:module')
const path = require('node:path')

const webDir = path.resolve(__dirname, '..', '..', '..', 'web')
const readWeb = (...parts) => fs.readFileSync(path.join(webDir, ...parts), 'utf8').replace(/\r\n/g, '\n')

const SCHEMES = ['light', 'dark']

/* ---------- the web app's tokens ---------- */

/** `--name: value` pairs of a block of declarations. */
const declarations = (block) =>
  Object.fromEntries(
    [...block.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]),
  )

/** The declarations of every top-level block with this selector (the ones in media queries are indented). */
function tokenBlock(css, selector) {
  const escaped = selector.replace(/[[\]]/g, '\\$&')
  const blocks = [...css.matchAll(new RegExp(`^${escaped} \\{\\n([\\s\\S]*?)\\n\\}`, 'gm'))]
  assert.ok(blocks.length > 0, `index.css has no ${selector} block`)
  return Object.assign({}, ...blocks.map((m) => declarations(m[1])))
}

/** A token's colour as sRGB hex: what Electron's backgroundColor takes. */
function toHex(value) {
  if (/^#[0-9a-f]{6}$/i.test(value)) return value.toLowerCase()
  const found = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(value)
  assert.ok(found, `not an opaque colour: ${value}`)
  const [L, C, H] = found.slice(1).map(Number)
  const a = C * Math.cos((H * Math.PI) / 180)
  const b = C * Math.sin((H * Math.PI) / 180)
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3
  const linear = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ]
  const channel = (x) => {
    const clipped = Math.min(1, Math.max(0, x))
    const encoded = clipped <= 0.0031308 ? 12.92 * clipped : 1.055 * clipped ** (1 / 2.4) - 0.055
    return Math.round(encoded * 255).toString(16).padStart(2, '0')
  }
  return `#${linear.map(channel).join('')}`
}

function webColours(scheme) {
  const css = readWeb('src', 'index.css')
  const tokens = { ...tokenBlock(css, ':root'), ...tokenBlock(css, `:root[data-theme='${scheme}']`) }
  const colour = (name) => toHex(tokens[name])
  return {
    page: colour('--bg-page'),
    ink: colour('--ink-primary'),
    hint: colour('--ink-muted'),
    arc: colour('--brand-border'),
    track: colour('--border'),
  }
}

/* ---------- the shell's windows ---------- */

/** Loads src/windows.js with a stand-in for Electron and records each window's options and page. */
function loadWindows(t) {
  const created = []
  const nativeTheme = { shouldUseDarkColors: false }
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super()
      this.record = { options, url: '' }
      created.push(this.record)
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: () => {} })
    }
    removeMenu() {}
    close() {}
    isDestroyed() {
      return false
    }
    loadURL(url) {
      this.record.url = url
      return Promise.resolve()
    }
  }
  const electron = { app: { isPackaged: false }, BrowserWindow, shell: {}, nativeTheme }
  const load = Module._load
  t.mock.method(Module, '_load', function (request, ...rest) {
    return request === 'electron' ? electron : load.call(this, request, ...rest)
  })
  delete require.cache[require.resolve('../src/windows')]
  return { windows: require('../src/windows'), created, nativeTheme }
}

/** The loading and error pages, as HTML. */
function pages(t) {
  const { windows, created } = loadWindows(t)
  windows.showLoading()
  windows.showError('falhou')
  const [loading, error] = created.map(({ url }) => decodeURIComponent(url.slice(url.indexOf(',') + 1)))
  return { loading, error }
}

const styleOf = (html) => /<style>([\s\S]*)<\/style>/.exec(html)[1]

/** The page's colour variables as each colour scheme resolves them. */
function pageVariables(css, scheme) {
  const base = /^:root\{([^}]*)\}/.exec(css)
  const dark = /@media \(prefers-color-scheme:dark\)\{:root\{([^}]*)\}\}/.exec(css)
  assert.ok(base && dark, 'the page has colours for light and for dark')
  return { ...declarations(`${base[1]};`), ...(scheme === 'dark' ? declarations(`${dark[1]};`) : {}) }
}

/** What a property of a rule is painted with, in one colour scheme. */
function painted(html, scheme, selector, property) {
  const css = styleOf(html)
  const escaped = selector.replace(/\./g, '\\.')
  const rule = new RegExp(`(?:^|\\})${escaped}\\{([^}]*)\\}`).exec(css)
  assert.ok(rule, `no ${selector} rule`)
  const found = [...rule[1].matchAll(new RegExp(`(?:^|;)${property}:([^;]+)`, 'g'))].at(-1)
  assert.ok(found, `${selector} has no ${property}`)
  const name = /var\((--[\w-]+)\)/.exec(found[1])
  assert.ok(name, `${selector} ${property} is not one of the page's colours: ${found[1]}`)
  return pageVariables(css, scheme)[name[1]]
}

function contrast(a, b) {
  const luminance = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((at) => {
      const x = parseInt(hex.slice(at, at + 2), 16) / 255
      return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl
  }
  const [high, low] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (high + 0.05) / (low + 0.05)
}

/** The colours each page really paints in one scheme. */
function shellColours(t, scheme) {
  const { loading, error } = pages(t)
  return {
    loading: {
      page: painted(loading, scheme, 'body', 'background'),
      ink: painted(loading, scheme, 'body', 'color'),
      arc: painted(loading, scheme, '.spin', 'border-top-color'),
      track: painted(loading, scheme, '.spin', 'border'),
    },
    error: {
      page: painted(error, scheme, 'body', 'background'),
      ink: painted(error, scheme, 'body', 'color'),
      title: painted(error, scheme, 'h1', 'color'),
      hint: painted(error, scheme, '.hint', 'color'),
    },
  }
}

for (const scheme of SCHEMES) {
  test(`the loading and error pages use the web app's ${scheme} tokens`, (t) => {
    const web = webColours(scheme)

    assert.deepEqual(shellColours(t, scheme), {
      loading: { page: web.page, ink: web.ink, arc: web.arc, track: web.track },
      error: { page: web.page, ink: web.ink, title: web.ink, hint: web.hint },
    })
  })

  test(`text and spinner stand out from the ${scheme} background`, (t) => {
    const { loading, error } = shellColours(t, scheme)

    for (const [what, colour] of Object.entries({ text: error.ink, title: error.title, hint: error.hint })) {
      assert.ok(contrast(colour, error.page) >= 4.5, `${what}: ${contrast(colour, error.page).toFixed(2)}:1`)
    }
    assert.ok(contrast(loading.ink, loading.page) >= 4.5)
    assert.ok(contrast(loading.arc, loading.page) >= 3, `arc: ${contrast(loading.arc, loading.page).toFixed(2)}:1`)
  })
}

test('each window opens on the background of the theme the system has at that moment', (t) => {
  const { windows, created, nativeTheme } = loadWindows(t)
  const open = () => {
    created.length = 0
    windows.showLoading()
    windows.showMain({})
    windows.showError('falhou')
    return created.map(({ options }) => options.backgroundColor)
  }

  for (const scheme of ['dark', 'light', 'dark']) {
    nativeTheme.shouldUseDarkColors = scheme === 'dark'
    assert.deepEqual(open(), Array(3).fill(webColours(scheme).page), scheme)
  }
})

test('the spinner turns only for who did not ask for reduced motion', (t) => {
  const css = styleOf(pages(t).loading)
  const motion = /@media \(prefers-reduced-motion:no-preference\)\{\.spin\{animation:[^}]*\}\}/

  assert.match(css, motion)
  assert.doesNotMatch(css.replace(motion, ''), /animation/)
})

test('the pages stay self-contained under the same strict policy', (t) => {
  for (const html of Object.values(pages(t))) {
    assert.ok(html.includes('content="default-src \'none\'; style-src \'unsafe-inline\'"'))
    assert.doesNotMatch(html, /<script|<link|url\(|@import|@font-face/i)
  }
})

test('the installed web app declares the same light background', () => {
  const config = readWeb('vite.config.ts')
  const { page } = webColours('light')

  for (const field of ['theme_color', 'background_color']) {
    assert.equal(new RegExp(`${field}: '([^']*)'`).exec(config)?.[1], page, field)
  }
})
