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
    expect(rules.some((rule) => rule.selector.includes('.tx-actions'))).toBe(true)
  })

  it('nenhum alvo de toque usa margem negativa fora da faixa em que ele tem a coluna só para si', () => {
    const offenders = rules.filter(
      (rule) =>
        /\.tx-actions|\.tx-payment-link|\.btn/.test(rule.selector) &&
        NEGATIVE_MARGIN.test(rule.body) &&
        // Allowed only when the row is guarded to hold no other target: no
        // legacy-credit link and no text button next to the icon buttons...
        !rule.selector.includes(':not(:has(.tx-payment-link') &&
        // ...or for the link itself, from 640 px up (checked in its own test).
        !(/\.tx-payment-link$/.test(rule.selector) && rule.media === TABLET_UP),
    )
    expect(offenders.map((rule) => rule.selector)).toEqual([])
  })

  it('a margem negativa dos botões só vale na linha de telefone sem selo e sem botão de texto', () => {
    const negative = rules.filter(
      (rule) => rule.selector.includes('.tx-actions') && NEGATIVE_MARGIN.test(rule.body),
    )
    expect(negative.length).toBeGreaterThan(0)
    for (const rule of negative) {
      expect(rule.media).toMatch(/max-width/)
      expect(rule.selector).toContain(':not(:has(.tx-payment-link, .tx-actions > a))')
    }
    // The rows it spares get a row gap, so a wrapped line never lands on line 2.
    expect(
      rules.some(
        (rule) =>
          rule.selector.includes(':has(.tx-payment-link, .tx-actions > a)') &&
          !rule.selector.includes(':not(') &&
          /row-gap\s*:/.test(rule.body),
      ),
    ).toBe(true)
  })

  it('o selo de crédito legado só leva margem negativa a partir de 640 px, nunca no telefone', () => {
    const link = rules.filter((rule) => /\.tx-payment-link$/.test(rule.selector))
    expect(link.length).toBeGreaterThan(0)
    expect(link.some((rule) => /min-height\s*:\s*var\(--target-min\)/.test(rule.body))).toBe(true)
    const negative = link.filter((rule) => NEGATIVE_MARGIN.test(rule.body))
    // Restored on tablet and up, so a legacy-credit row is as tall as the others.
    expect(negative.length).toBeGreaterThan(0)
    for (const rule of negative) {
      expect(rule.media).toBe(TABLET_UP)
      expect(rule.body).toMatch(
        /margin-block\s*:\s*calc\(\(var\(--target-min\)\s*-\s*var\(--space-lg\)\)\s*\/\s*-2\)/,
      )
    }
    // Phone (no media) and any max-width rule stay free of it.
    expect(
      link.filter((rule) => rule.media !== TABLET_UP && NEGATIVE_MARGIN.test(rule.body)),
    ).toEqual([])
  })

  it('a folha da lista não corta o anel de foco das linhas: sem overflow hidden', () => {
    const ledger = rules.filter((rule) => /\.table-wrap\.sticky\.tx-ledger$/.test(rule.selector))
    expect(ledger.length).toBeGreaterThan(0)
    for (const rule of ledger) {
      expect(rule.body).not.toMatch(/overflow(-x|-y)?\s*:\s*(hidden|clip|auto|scroll)/)
    }
  })

  it('a última coluna da linha cabe "Ver conversão" (cerca de 139 px) em toda largura', () => {
    const declarations = rules
      .flatMap((rule) => [...rule.body.matchAll(/--tx-cols\s*:\s*([^;]+);/g)])
      .map((match) => match[1].trim().split(/\s+(?![^()]*\))/))
    expect(declarations.length).toBeGreaterThan(0)
    for (const tracks of declarations) {
      const last = tracks[tracks.length - 1]
      expect(last).toMatch(/^[\d.]+rem$/)
      expect(parseFloat(last) * 16).toBeGreaterThanOrEqual(144)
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
