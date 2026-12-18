import { describe, expect, it } from 'vitest'
import { dateHint } from './date-hint'

describe('dateHint', () => {
  it('spells out a day above 12 so no field order can misread it', () => {
    expect(dateHint('2031-03-17')).toBe('Dia escolhido: 17 de março de 2031')
  })

  it('spells out an ambiguous day the same way', () => {
    expect(dateHint('2031-03-05')).toBe('Dia escolhido: 5 de março de 2031')
  })

  it('asks for a day when the field is empty and never names an order', () => {
    expect(dateHint('')).toBe('Escolha o dia')
    expect(dateHint('')).not.toMatch(/dd|mm|aaaa/i)
    expect(dateHint('2031-03-17')).not.toMatch(/dd|mm|aaaa/i)
  })
})
