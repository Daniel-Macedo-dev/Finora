import { describe, expect, it } from 'vitest'
import { formatDate, formatMonth, formatPercent, parseMoneyInput } from './format'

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

describe('parseMoneyInput', () => {
  it('parses pt-BR formatted values', () => {
    expect(parseMoneyInput('1.234,56')).toBe(1234.56)
    expect(parseMoneyInput('89,90')).toBe(89.9)
  })

  it('parses plain decimal values', () => {
    expect(parseMoneyInput('1234.56')).toBe(1234.56)
    expect(parseMoneyInput('100')).toBe(100)
  })

  it('returns null for invalid input', () => {
    expect(parseMoneyInput('')).toBeNull()
    expect(parseMoneyInput('abc')).toBeNull()
  })
})
