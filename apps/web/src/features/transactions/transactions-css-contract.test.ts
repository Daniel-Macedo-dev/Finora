/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Vitest hands back an empty string for `.css?raw`, so the source is read from disk.
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'transactions.css'), 'utf8')

/**
 * jsdom does not lay anything out, so the layout rules that keep two tap
 * targets apart cannot be observed here; the real check is the browser capture
 * (rects of interactive elements, which must not intersect). What this file
 * pins is the stylesheet's contract, so a later edit cannot quietly bring back
 * the three things that broke it:
 *   - a negative block margin on a tap target (it shrinks the line box but not
 *     the hit area, so a wrapped line lands on top of the previous one);
 *   - summary columns that are too narrow for a six-digit amount;
 *   - an actions track narrower than the "Ver conversão" button.
 */

interface Rule {
  media: string | null
  selector: string
  body: string
}

function parse(source: string): Rule[] {
  const text = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules: Rule[] = []
  const walk = (chunk: string, media: string | null) => {
    let index = 0
    while (index < chunk.length) {
      const open = chunk.indexOf('{', index)
      if (open < 0) break
      const head = chunk.slice(index, open).trim()
      let depth = 1
      let cursor = open + 1
      while (depth > 0 && cursor < chunk.length) {
        if (chunk[cursor] === '{') depth++
        else if (chunk[cursor] === '}') depth--
        cursor++
      }
      const body = chunk.slice(open + 1, cursor - 1)
      if (head.startsWith('@media')) walk(body, head)
      else rules.push({ media, selector: head, body })
      index = cursor
    }
  }
  walk(text, null)
  return rules
}

const rules = parse(css)
const TABLET_UP = '@media (min-width: 640px)'
const NEGATIVE_MARGIN = /margin(-block)?(-top|-bottom|-start|-end)?\s*:[^;]*(\/\s*-|:\s*-|\(\s*-)/

describe('contrato da folha de estilo de transações', () => {
  it('lê regras de verdade (a análise não está vazia)', () => {
    expect(rules.length).toBeGreaterThan(30)
    expect(rules.some((rule) => rule.selector.includes('.tx-menu-button'))).toBe(true)
    expect(rules.some((rule) => rule.selector.includes('.tx-row'))).toBe(true)
  })

  it('nenhum alvo de toque da linha usa margem negativa, que encolhe a caixa mas não a área de toque', () => {
    const offenders = rules.filter(
      (rule) =>
        /\.tx-menu|\.tx-payment-link|\.tx-segment-option|\.btn/.test(rule.selector) &&
        NEGATIVE_MARGIN.test(rule.body),
    )
    expect(offenders.map((rule) => rule.selector)).toEqual([])
  })

  it('o botão do menu da linha tem 24 px, canto 8 px, em qualquer largura', () => {
    const button = rules.filter((rule) => /\.btn\.tx-menu-button$/.test(rule.selector))
    const base = button.find((rule) => rule.media === null)
    for (const property of ['width', 'height', 'min-width', 'min-height']) {
      expect(base?.body).toMatch(new RegExp(`(^|[;\\s])${property}\\s*:\\s*1\\.5rem`))
    }
    expect(base?.body).toMatch(/border-radius\s*:\s*0\.5rem/)
    // No width gives it another size.
    expect(button.filter((rule) => rule.media !== null && /width|height/.test(rule.body))).toEqual([])
  })

  it('o atalho de crédito legado tem a altura do selo, sem esticar a linha', () => {
    const link = rules.filter((rule) => /\.tx-payment-link$/.test(rule.selector))
    expect(link.length).toBeGreaterThan(0)
    expect(link.filter((rule) => /min-height/.test(rule.body))).toEqual([])
    expect(link.filter((rule) => NEGATIVE_MARGIN.test(rule.body))).toEqual([])
    const badge = rules.find((rule) => rule.media === null && /\.tx-payment \.badge$/.test(rule.selector))
    expect(badge?.body).toMatch(/min-height\s*:\s*1\.25rem/)
  })

  it('a folha da lista não corta o anel de foco das linhas: sem overflow hidden', () => {
    const surfaces = rules.filter((rule) => /\.tx-panel$|\.tx-list$|\.tx-row$/.test(rule.selector))
    expect(surfaces.length).toBeGreaterThanOrEqual(3)
    for (const rule of surfaces) {
      expect(rule.body).not.toMatch(/overflow(-x|-y)?\s*:\s*(hidden|clip|auto|scroll)/)
    }
  })

  it('o menu da linha cabe "Ver conversão" (cerca de 139 px) em toda largura', () => {
    const menuCss = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), '../../components/ActionMenu.css'),
      'utf8',
    )
    const list = parse(menuCss).filter((rule) => /\.action-menu$/.test(rule.selector))
    expect(list.length).toBeGreaterThan(0)
    const widths = list.flatMap((rule) =>
      // `min(12.5rem, …)`: the floor is the rem value; the other term only caps it to the screen.
      [...rule.body.matchAll(/min-width\s*:\s*(?:min\(\s*)?([\d.]+)rem/g)].map((match) => parseFloat(match[1]) * 16),
    )
    expect(widths.length).toBeGreaterThan(0)
    for (const width of widths) expect(width).toBeGreaterThanOrEqual(144)
  })

  it('as colunas da linha reservam o valor e o botão do menu em toda largura', () => {
    const grids = rules.filter(
      (rule) => /\.tx-row$/.test(rule.selector) && /grid-template-columns/.test(rule.body),
    )
    expect(grids.length).toBeGreaterThanOrEqual(3)
    for (const rule of grids) {
      // The amount is never given a flexible track that can squeeze it to nothing.
      expect(rule.body).toMatch(/\bauto\b|minmax\(7\.5rem, auto\)/)
      expect(rule.body).toMatch(/\b1\.5rem\b/)
    }
  })

  it('o resumo do mês quebra em vez de apertar as colunas, e nunca esconde rótulos', () => {
    const phone = rules.filter(
      (rule) => rule.media === null && rule.selector.includes('.tx-summary-row'),
    )
    expect(phone.length).toBeGreaterThan(0)
    for (const rule of phone) {
      expect(rule.body).not.toMatch(/repeat\(\s*3/)
      expect(rule.body).toMatch(/flex-wrap\s*:\s*wrap/)
      expect(rule.body).toMatch(/column-gap/)
    }
    const stat = rules.find((rule) => rule.media === null && /\.tx-stat$/.test(rule.selector))
    expect(stat?.body).toMatch(/min-width\s*:\s*max-content/)
    const value = rules.find((rule) => rule.media === null && /\.tx-stat dd$/.test(rule.selector))
    expect(value?.body).toMatch(/white-space\s*:\s*nowrap/)
    expect(rules.some((rule) => rule.selector.includes('[data-repeat]'))).toBe(false)
  })

  it('de 640 px para cima o resumo continua quebrando: sem trilhos fixos e com a estatística inteira', () => {
    // Fixed tracks (3 x 14rem) were narrower than "Resultado R$ 12.345.678,90"
    // at ~901 and ~1024 px and let the total spill into the next column.
    const wide = rules.filter((rule) => rule.media === TABLET_UP && /\.tx-summary-row|\.tx-stat/.test(rule.selector))
    expect(wide.length).toBeGreaterThan(0)
    for (const rule of wide) {
      expect(rule.body).not.toMatch(/repeat\(\s*3/)
      expect(rule.body).not.toMatch(/grid-template-columns/)
      expect(rule.body).not.toMatch(/display\s*:\s*grid/)
      expect(rule.body).not.toMatch(/min-width\s*:\s*0\b/)
    }
    const row = rules.filter((rule) => rule.media === TABLET_UP && /\.tx-summary-row$/.test(rule.selector))
    for (const rule of row) expect(rule.body).not.toMatch(/flex-wrap\s*:\s*nowrap/)
    const stat = wide.find((rule) => /\.tx-stat$/.test(rule.selector))
    expect(stat?.body).toMatch(/min-width\s*:\s*max-content/)
    // The base rule (flex, wrap, column-gap) still applies on top of it.
    const base = rules.find((rule) => rule.media === null && /\.tx-summary-row$/.test(rule.selector))
    expect(base?.body).toMatch(/display\s*:\s*flex/)
    expect(base?.body).toMatch(/flex-wrap\s*:\s*wrap/)
  })
})

/** The sheet's rules with the ones inside container queries opened up. */
const allRules = rules.flatMap((rule) =>
  rule.selector.startsWith('@container') ? parse(rule.body) : [rule],
)

/** Splits a selector list at its top-level commas (not the ones inside `:is()`). */
const selectorsOf = (list: string) => list.split(/,(?![^(]*\))/).map((one) => one.trim())

const baseRule = (selector: string) =>
  rules
    .filter((rule) => rule.media === null && selectorsOf(rule.selector).includes(selector))
    .map((rule) => rule.body)
    .join('\n')

describe('contrato dos tamanhos e cores do kit nesta página', () => {
  // AppShell imports the form dialog, so this sheet is on every route.
  it('nenhum seletor alcança outra rota', () => {
    const leaking = allRules
      .filter((rule) => !rule.selector.startsWith('@') && !/^(from|to)$/.test(rule.selector))
      .flatMap((rule) => selectorsOf(rule.selector))
      .filter((selector) => !/\.tx-|\.ledger-empty/.test(selector))
    expect(leaking).toEqual([])
  })

  it('botões e campos da página e dos seus diálogos têm 32 px, lados de 10 px e canto 10 px', () => {
    for (const selector of ['.tx-toolbar .btn', '.tx-dialog .btn', '.tx-pagination .btn']) {
      expect(baseRule(selector)).toMatch(/min-height\s*:\s*2rem/)
      expect(baseRule(selector)).toMatch(/padding\s*:\s*var\(--space-xs\) 0\.625rem/)
      expect(baseRule(selector)).toMatch(/border-radius\s*:\s*var\(--radius-md\)/)
    }
    for (const selector of ['.tx-toolbar .input', '.tx-dialog .input', '.tx-dialog .select']) {
      expect(baseRule(selector)).toMatch(/min-height\s*:\s*2rem/)
      expect(baseRule(selector)).toMatch(/padding-inline\s*:\s*0\.625rem/)
    }
    expect(baseRule('.tx-row')).toMatch(/padding\s*:\s*0\.5rem/)
  })

  it('os botões secundários têm a borda suave', () => {
    for (const selector of ['.tx-toolbar .btn-secondary', '.tx-dialog .btn-secondary']) {
      expect(baseRule(selector)).toMatch(/border-color\s*:\s*var\(--border\)\s*;/)
    }
  })

  it('o botão destrutivo dos diálogos é tingido, não cheio', () => {
    const danger = baseRule('.dialog.tx-dialog .btn-danger')
    expect(danger).toMatch(/background\s*:\s*var\(--negative-soft\)/)
    expect(danger).toMatch(/(^|[;\s])color\s*:\s*var\(--negative\)/)
  })

  it('a confirmação tem 384 px e o formulário 672 px, em duas colunas', () => {
    const wide = (selector: string) =>
      rules
        .filter((rule) => rule.media === TABLET_UP && rule.selector === selector)
        .map((rule) => rule.body)
        .join('\n')
    expect(wide('.dialog.tx-dialog')).toMatch(/width\s*:\s*min\(24rem,/)
    expect(wide('.dialog.tx-dialog[open]:has(.tx-form)')).toMatch(/width\s*:\s*min\(42rem,/)
    // 672 px less the sheet's edge is under 42rem: the two columns start at 40rem.
    const columns = rules.find((rule) => rule.selector === '@container tx-form (min-width: 40rem)')
    expect(columns?.body).toMatch(/grid-template-columns\s*:\s*minmax\(0, 14fr\)/)
  })
})

describe('contrato da janela do aplicativo (a partir de 768 px)', () => {
  const windowRule = (selector: string) =>
    rules
      .filter((rule) => rule.media === '@media (min-width: 768px)' && rule.selector === selector)
      .map((rule) => rule.body)
      .join('\n')

  it('os lançamentos e a coluna do mês ficam lado a lado, com 224 px para a coluna', () => {
    expect(baseRule('.tx-panel')).toMatch(/--tx-column\s*:\s*14rem/)
    expect(windowRule('.tx-panel')).toMatch(/grid-template-columns\s*:\s*minmax\(0, 1fr\) var\(--tx-column\)/)
    expect(windowRule('.tx-ledger')).toMatch(/grid-column\s*:\s*1/)
    expect(windowRule('.tx-panel-head')).toMatch(/grid-column\s*:\s*2/)
    // Loading, error and "no match" leave the column its width.
    expect(windowRule('.tx-alone')).toMatch(/margin-right\s*:[^;]*var\(--tx-column\)/)
  })

  it('a barra e a coluna ficam sob o cabeçalho do app enquanto a lista rola', () => {
    expect(windowRule('.tx-toolbar')).toMatch(/position\s*:\s*sticky/)
    expect(windowRule('.tx-toolbar')).toMatch(/top\s*:\s*var\(--topbar-height\)/)
    expect(windowRule('.tx-toolbar')).toMatch(/flex-wrap\s*:\s*nowrap/)
    expect(windowRule('.tx-panel-head')).toMatch(/position\s*:\s*sticky/)
    expect(windowRule('.tx-panel-head')).toMatch(/top\s*:[^;]*var\(--topbar-height\)[^;]*var\(--tx-toolbar-height\)/)
  })

  it('a coluna só rola sozinha quando não cabe, sem quebrar em uma segunda coluna', () => {
    const column = windowRule('.tx-panel-head')
    expect(column).toMatch(/max-height\s*:\s*calc\(100dvh/)
    expect(column).toMatch(/overflow-y\s*:\s*auto/)
    expect(column).toMatch(/flex-wrap\s*:\s*nowrap/)
  })

  it('o dia fica preso sob a barra, por cima das linhas que passam', () => {
    const day = windowRule('.tx-day')
    expect(day).toMatch(/position\s*:\s*sticky/)
    expect(day).toMatch(/top\s*:[^;]*var\(--topbar-height\)[^;]*var\(--tx-toolbar-height\)/)
    expect(day).toMatch(/z-index\s*:\s*1/)
  })

  it('o dia solta quando resta menos de uma linha e tem borda suave embaixo', () => {
    expect(windowRule('.tx-day')).toMatch(/margin-bottom\s*:\s*var\(--row-height\)/)
    expect(windowRule('.tx-day + .tx-list')).toMatch(
      /margin-top\s*:\s*calc\(-1 \* var\(--row-height\)\)/,
    )
    expect(windowRule('.tx-day::after')).toMatch(/linear-gradient\(var\(--border\), transparent\)/)
  })

  it('o menu da linha vem depois do valor, numa faixa de largura fixa', () => {
    const row = windowRule('.tx-row')
    expect(row).toMatch(/grid-template-areas\s*:\s*'dot main cat pay amount menu'/)
    expect(row).toMatch(/minmax\(8\.5rem, auto\) 1\.5rem/)
  })

  it('a conta quebra em linhas sem ser cortada, e a forma de pagamento não quebra', () => {
    const payment = rules.filter((rule) => /\.tx-payment-text|\.tx-account/.test(rule.selector))
    expect(payment.length).toBeGreaterThan(0)
    for (const rule of payment) {
      expect(rule.body).not.toMatch(/white-space\s*:\s*(nowrap|pre\b)|text-overflow|overflow(-x|-y)?\s*:|line-clamp/)
    }
    expect(payment.some((rule) => /overflow-wrap\s*:\s*anywhere/.test(rule.body))).toBe(true)
    const method = rules.find((rule) => rule.media === null && rule.selector === '.tx-method')
    expect(method?.body).toMatch(/white-space\s*:\s*nowrap/)
  })

  it('uma régua separa uma moeda da seguinte no resumo', () => {
    const between = rules.filter((rule) => rule.selector === '.tx-summary-row + .tx-summary-row')
    expect(between.some((rule) => /border-top\s*:\s*1px solid var\(--border\)/.test(rule.body))).toBe(true)
    // Nothing later takes the rule away again.
    expect(between.filter((rule) => /border-top\s*:\s*0/.test(rule.body))).toEqual([])
  })

  it('o foco que volta para a lista não fica atrás da barra nem do dia presos', () => {
    expect(windowRule('.tx-ledger :is(h2, a, button)')).toMatch(
      /scroll-margin-top\s*:\s*calc\(var\(--tx-toolbar-height\) \+ var\(--space-xl\)\)/,
    )
  })
})
