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
