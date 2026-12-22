import { describe, expect, it } from 'vitest'
import { formatDate, formatMonth, formatPercent, parsePercentInput } from './format'

describe('formatDate', () => {
  it('formats ISO dates as dd/mm/yyyy', () => {
    expect(formatDate('2026-07-05')).toBe('05/07/2026')
  })

  it('is not shifted by the local timezone', () => {
    expect(formatDate('2026-01-01')).toBe('01/01/2026')
    expect(formatDate('2026-12-31')).toBe('31/12/2026')
  })

  it('handles missing or invalid values', () => {
    expect(formatDate(null)).toBe('—')
    expect(formatDate('not-a-date')).toBe('—')
  })
})

describe('formatMonth', () => {
  it('formats month keys with the full month name', () => {
    expect(formatMonth('2026-07')).toBe('julho de 2026')
  })

  it('rejects malformed keys', () => {
    expect(formatMonth('2026-7')).toBe('—')
    expect(formatMonth(null)).toBe('—')
  })
})

describe('formatPercent', () => {
  it('formats percentages with pt-BR separators', () => {
    expect(formatPercent(87.5)).toBe('87,5%')
    expect(formatPercent(100)).toBe('100%')
  })

  it('handles missing values', () => {
    expect(formatPercent(null)).toBe('—')
  })
})

describe('parsePercentInput', () => {
  it('refuses two separators: a percentage has no thousands grouping', () => {
    expect(parsePercentInput('1.234,56')).toBeNull()
    expect(parsePercentInput('89,90')).toBe(89.9)
  })

  it('parses plain decimal values', () => {
    expect(parsePercentInput('1234.56')).toBe(1234.56)
    expect(parsePercentInput('100')).toBe(100)
  })

  it('returns null for invalid input', () => {
    expect(parsePercentInput('')).toBeNull()
    expect(parsePercentInput('abc')).toBeNull()
  })

  it.each([
    ['1,5', 1.5],
    ['1.5', 1.5],
    ['1.500', 1.5],
    ['1,500', 1.5],
    ['  0,5 ', 0.5],
    ['5,', 5],
    ['5.', 5],
    [',5', 0.5],
    ['.5', 0.5],
    ['-1,5', -1.5],
  ])('reads %j as %j', (raw, expected) => {
    expect(parsePercentInput(raw)).toBe(expected)
  })

  it.each([
    '1,500.00',
    '1,234.56',
    '1,234,567',
    '1,234,567.89',
    '1.50,00',
    '12.34,5',
    '1.2.3',
    '0.500.000',
    '1e3',
    '1e-7',
    '0x10',
    'Infinity',
    'NaN',
    '+5',
    'R$ 10',
    '10%',
    '1 500,00',
    '--5',
    '-',
    ',',
    '.',
  ])('refuses %j', (raw) => {
    expect(parsePercentInput(raw)).toBeNull()
  })

  // The API stores the rate as numeric(7,6) from 0 to 0.2, and the settings
  // page prints it as String(rate * 100) with a comma, floating tail included.
  it.each([0, 0.000001, 0.0007, 0.01, 0.07, 0.14, 0.2])(
    'accepts what the settings page prints for a stored rate of %j',
    (rate) => {
      const printed = String(rate * 100).replace('.', ',')
      expect(parsePercentInput(printed)).toBe(rate * 100)
    },
  )

  it('accepts the printed form of every rate the API can store', () => {
    const refused: string[] = []
    for (let millionths = 0; millionths <= 200_000; millionths += 1) {
      const percent = (millionths / 1_000_000) * 100
      const printed = String(percent).replace('.', ',')
      if (parsePercentInput(printed) !== percent) refused.push(printed)
    }
    expect(refused).toEqual([])
  })
})
