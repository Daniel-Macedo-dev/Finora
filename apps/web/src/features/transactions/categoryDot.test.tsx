/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import CategoryBars from '../dashboard/CategoryBars'
import { dotColor, dotColorByName } from './categoryDot'

const categories = [
  { id: 7, name: 'Alimentação' },
  { id: 3, name: 'Transporte' },
]

describe('category colour', () => {
  it('gives one category the same colour on every screen', () => {
    const { container } = render(
      <CategoryBars
        categories={[
          {
            categoryId: 3,
            categoryName: 'Transporte',
            amount: 10,
            currency: 'BRL',
            percentOfTotal: 10,
          },
          {
            categoryId: 7,
            categoryName: 'Alimentação',
            amount: 90,
            currency: 'BRL',
            percentOfTotal: 90,
          },
        ]}
      />,
    )
    const dots = container.querySelectorAll<HTMLElement>('.category-dot')
    expect(dots[0].style.backgroundColor).toBe(dotColor(3))
    expect(dots[1].style.backgroundColor).toBe(dotColor(7))
    expect(dotColorByName('Alimentação', categories)).toBe(dotColor(7))
    expect(dotColorByName('Transporte', categories)).toBe(dotColor(3))
  })

  it('falls back to the neutral mark for an unknown name', () => {
    expect(dotColorByName('Ajuste', categories)).toBe('var(--chart-other)')
    expect(dotColorByName('Ajuste', undefined)).toBe('var(--chart-other)')
  })
})

describe('the category palette', () => {
  const sheet = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'index.css'), 'utf8')
  const lightBlock = /:root\[data-theme='light'\]\s*\{([\s\S]*?)\n\}/.exec(sheet)![1]
  const darkBlock = /:root\[data-theme='dark'\]\s*\{([\s\S]*?)\n\}/.exec(sheet)![1]

  /** The value a `--cat-n` token has in a theme block. */
  function tokenIn(block: string, variable: string): string {
    const name = /^var\((--[a-z0-9-]+)\)$/.exec(variable)![1]
    const match = new RegExp(`${name}:\\s*([^;]+);`).exec(block)
    if (!match) throw new Error(`${name} is not set`)
    return match[1].trim()
  }

  /** Hue in degrees of an `oklch()` or `#rrggbb` colour. */
  function hueOf(value: string): number {
    const oklch = /^oklch\(\s*[\d.]+\s+[\d.]+\s+([\d.]+)/.exec(value)
    if (oklch) return Number(oklch[1])
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(value.slice(i, i + 2), 16) / 255)
    const max = Math.max(r, g, b)
    const delta = max - Math.min(r, g, b)
    if (delta === 0) return -1
    const hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4
    return (hue * 60 + 360) % 360
  }

  /** A colour as OKLab [L, a, b]: `oklch()` is polar OKLab, `#rrggbb` goes through linear sRGB. */
  function oklabOf(value: string): [number, number, number] {
    const oklch = /^oklch\(\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(value)
    if (oklch) {
      const hue = (Number(oklch[3]) * Math.PI) / 180
      return [Number(oklch[1]), Number(oklch[2]) * Math.cos(hue), Number(oklch[2]) * Math.sin(hue)]
    }
    const [r, g, b] = [1, 3, 5].map((i) => {
      const channel = parseInt(value.slice(i, i + 2), 16) / 255
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
    })
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
    const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
    const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
    ]
  }

  // The seeded categories, by id: Moradia, Alimentação, Transporte, Saúde,
  // Educação, Lazer, Compras, Assinaturas, Outros (despesa), Salário, Freelance
  // and Outros (receita).
  const seededIds = Array.from({ length: 12 }, (_, index) => index + 1)

  it('gives each seeded category its own colour', () => {
    const colours = seededIds.map((id) => dotColor(id))
    expect(new Set(colours).size).toBe(12)
    expect(colours).not.toContain('var(--chart-other)')
  })

  it.each([
    ['light', lightBlock],
    ['dark', darkBlock],
  ] as const)('spreads the seeded categories over at least eight hues in the %s theme', (_theme, block) => {
    const values = seededIds.map((id) => tokenIn(block, dotColor(id)))
    expect(new Set(values).size).toBe(12)
    const buckets = new Set(values.map((value) => Math.floor(hueOf(value) / 30)))
    expect(buckets.size).toBeGreaterThanOrEqual(8)
  })

  it.each([
    ['light', lightBlock],
    ['dark', darkBlock],
  ] as const)('separates consecutive ids by at least 90 degrees of hue in the %s theme', (_theme, block) => {
    for (let id = 1; id <= 11; id++) {
      const a = hueOf(tokenIn(block, dotColor(id)))
      const b = hueOf(tokenIn(block, dotColor(id + 1)))
      const gap = Math.abs(a - b)
      expect(Math.min(gap, 360 - gap), `ids ${id} and ${id + 1}`).toBeGreaterThanOrEqual(90)
    }
  })

  // Hues 30 degrees apart are too close on their own, so lightness separates
  // them: no two of the twelve marks, for any pair of ids, are closer than 0.09.
  it.each([
    ['light', lightBlock],
    ['dark', darkBlock],
  ] as const)('keeps every pair of the twelve seeded ids at least 0.09 apart in OKLab in the %s theme', (_theme, block) => {
    const labs = seededIds.map((id) => oklabOf(tokenIn(block, dotColor(id))))
    for (let i = 0; i < labs.length; i++) {
      for (let j = i + 1; j < labs.length; j++) {
        const distance = Math.hypot(labs[i][0] - labs[j][0], labs[i][1] - labs[j][1], labs[i][2] - labs[j][2])
        expect(distance, `ids ${i + 1} and ${j + 1}`).toBeGreaterThanOrEqual(0.09)
      }
    }
  })

  // Housing, food, transport, leisure, shopping and subscriptions (ids 1, 2, 3,
  // 6, 7 and 8) are read side by side, so they never share a family of hue.
  it.each([
    ['light', lightBlock],
    ['dark', darkBlock],
  ] as const)('keeps the categories read side by side at least 55 degrees of hue apart in the %s theme', (_theme, block) => {
    const together = [1, 2, 3, 6, 7, 8]
    // The hue on the OKLCH wheel the tokens are laid out on, in both themes.
    const hue = (id: number) => {
      const [, a, b] = oklabOf(tokenIn(block, dotColor(id)))
      return ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360
    }
    for (const first of together) {
      for (const second of together.filter((id) => id > first)) {
        const gap = Math.abs(hue(first) - hue(second))
        // The dark values are rounded to hex, which moves a hue by a few degrees.
        expect(Math.min(gap, 360 - gap), `ids ${first} and ${second}`).toBeGreaterThanOrEqual(55)
      }
    }
  })

  it('keeps the same mark for an id and its negative twin, and wraps past twelve', () => {
    expect(dotColor(-3)).toBe(dotColor(3))
    expect(dotColor(13)).toBe(dotColor(1))
  })
})
