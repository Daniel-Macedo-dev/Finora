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

  it('keeps the same mark for an id and its negative twin, and wraps past twelve', () => {
    expect(dotColor(-3)).toBe(dotColor(3))
    expect(dotColor(13)).toBe(dotColor(1))
  })
})
