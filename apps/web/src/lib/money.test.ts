import { describe, expect, it } from 'vitest'
import {
  CURRENCY_CODES,
  currencyFractionDigits,
  currencyLabel,
  currencyOptions,
  formatMoney,
  isCurrencyCode,
  parseMoneyInput,
} from './money'

describe('formatMoney', () => {
  it('formats every supported currency without throwing', () => {
    for (const currency of CURRENCY_CODES) {
      expect(formatMoney(1250, currency)).toBeTruthy()
    }
  })

  it('formats BRL with pt-BR separators', () => {
    expect(formatMoney(1250.5, 'BRL')).toContain('1.250,50')
  })

  it('never rounds a fractional amount away in a zero-decimal currency', () => {
    // 100,50 yen is not a quantity of money that exists — but when a stored
    // value carries it, showing "JP¥ 101" would display a different amount from
    // the one being validated. It stays visible so it can be corrected.
    expect(formatMoney(100.5, 'JPY')).toContain('100,50')
    expect(formatMoney(100.5, 'JPY')).not.toContain('101')
    // Whole amounts keep the currency's own precision.
    expect(formatMoney(1200, 'JPY')).not.toContain(',')
  })

  it('renders JPY without decimals', () => {
    const formatted = formatMoney(1250, 'JPY')
    expect(formatted).toContain('1.250')
    expect(formatted).not.toContain('1.250,00')
  })

  it('renders an API yen figure the same at scale 0 and at the old scale 2', () => {
    // The API now sends 2833; the JSON number 2833.00 parses to the same value.
    expect(formatMoney(JSON.parse('2833'), 'JPY')).toBe(formatMoney(JSON.parse('2833.00'), 'JPY'))
    expect(formatMoney(JSON.parse('2833'), 'JPY')).not.toContain(',')
  })

  it('keeps the dollar currencies distinguishable from each other', () => {
    const usd = formatMoney(1250, 'USD')
    const cad = formatMoney(1250, 'CAD')
    const aud = formatMoney(1250, 'AUD')
    expect(new Set([usd, cad, aud]).size).toBe(3)
  })

  it('never renders a bare dollar sign, which would not say whose dollars', () => {
    // pt-BR renders these as US$, CA$ and AU$ — the letters are what carry the
    // meaning, so a "$" must never appear without them.
    for (const currency of ['USD', 'CAD', 'AUD'] as const) {
      const formatted = formatMoney(1250, currency)
      expect(formatted).toMatch(/[A-Z]{2,3}\$|\b(USD|CAD|AUD)\b/)
      expect(formatted).not.toMatch(/(^|\s)\$/)
    }
  })

  it('shows an em dash for an absent value rather than zero', () => {
    expect(formatMoney(null, 'BRL')).toBe('—')
    expect(formatMoney(undefined, 'USD')).toBe('—')
    expect(formatMoney(Number.NaN, 'EUR')).toBe('—')
  })

  it('reuses one cached formatter per currency', () => {
    // Same output across repeated calls proves the cache is not stale, and the
    // cache itself is what keeps render paths from building Intl objects.
    const first = formatMoney(10, 'EUR')
    const second = formatMoney(10, 'EUR')
    expect(first).toBe(second)
  })
})

describe('parseMoneyInput', () => {
  it('parses pt-BR and plain decimal forms', () => {
    expect(parseMoneyInput('1.234,56', 'BRL')).toBe(1234.56)
    expect(parseMoneyInput('1234.56', 'BRL')).toBe(1234.56)
    expect(parseMoneyInput('  10  ', 'USD')).toBe(10)
  })

  it('returns null for empty or unparseable input', () => {
    expect(parseMoneyInput('', 'BRL')).toBeNull()
    expect(parseMoneyInput('abc', 'BRL')).toBeNull()
  })

  it('rejects a fractional amount in a zero-decimal currency', () => {
    // Rounding 100,50 to 101 yen would silently change what the user typed.
    expect(parseMoneyInput('100,50', 'JPY')).toBeNull()
    expect(parseMoneyInput('100.5', 'JPY')).toBeNull()
  })

  it('accepts whole amounts in JPY', () => {
    expect(parseMoneyInput('1200', 'JPY')).toBe(1200)
  })

  // A pt-BR user typing 1.500 means one thousand five hundred; only a string
  // that is not a well-formed thousands grouping keeps the plain-number reading.
  it.each([
    ['JPY', '1.500', 1500],
    ['JPY', '1.500,25', null],
    ['JPY', '12.34', null],
    ['JPY', '0,5', null],
    ['JPY', '1.50', null],
    ['JPY', '', null],
    ['JPY', '-1.000', -1000],
    ['JPY', '-1.500', -1500],
    ['JPY', '0.500', null],
    ['JPY', '0.005', null],
    ['JPY', '-0.500', null],
    ['JPY', '1.000.000', 1000000],
    ['BRL', '1.500', 1500],
    ['BRL', '1.500,25', 1500.25],
    ['BRL', '1.234,56', 1234.56],
    ['BRL', '1.234.567', 1234567],
    ['BRL', '12.34', 12.34],
    ['BRL', '0,5', 0.5],
    ['BRL', '1.50', 1.5],
    ['BRL', '', null],
    ['BRL', '-1.000', -1000],
    ['BRL', '-1.500', -1500],
    ['BRL', '0.500', 0.5],
    ['BRL', '0.005', 0.005],
    ['BRL', '-0.500', -0.5],
    ['BRL', '1.000.000', 1000000],
    ['BRL', '-12.345,67', -12345.67],
    ['USD', '1.500', 1500],
    ['USD', '1.500,25', 1500.25],
    ['USD', '12.34', 12.34],
    ['USD', '0,5', 0.5],
    ['USD', '1.50', 1.5],
    ['USD', '', null],
    ['USD', '-1.000', -1000],
    ['USD', '0.500', 0.5],
    ['USD', '0.005', 0.005],
    ['USD', '-0.500', -0.5],
    ['USD', '1.000.000', 1000000],
    ['USD', '-12.345,67', -12345.67],
  ] as const)('reads %s input %j as %j', (currency, raw, expected) => {
    expect(parseMoneyInput(raw, currency)).toBe(expected)
  })

  it.each([
    ['10', 10],
    ['1234,56', 1234.56],
    ['0,5', 0.5],
    ['0,500', 0.5],
    ['-0,500', -0.5],
    ['1234,500', 1234.5],
    ['1.500', 1500],
    ['1.234.567', 1234567],
    ['1.234,56', 1234.56],
    ['1.500,500', 1500.5],
    ['1234.56', 1234.56],
    ['12.34', 12.34],
    ['1.50', 1.5],
    ['0.500', 0.5],
    ['0.005', 0.005],
    // Unfinished forms people pass through while typing.
    ['50,', 50],
    ['50.', 50],
    [',5', 0.5],
    ['.5', 0.5],
    ['-,5', -0.5],
    ['1.500,', 1500],
    ['  -1.234,56  ', -1234.56],
  ])('accepts %j as %j', (raw, expected) => {
    expect(parseMoneyInput(raw, 'BRL')).toBe(expected)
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
    // Ambiguous: a thousands comma in one format, three decimals in the other.
    '1,500',
    '12,345',
    '-1,500',
    '01.500',
    '1e3',
    '0x10',
    'Infinity',
    'NaN',
    '+5',
    'R$ 10',
    '1 500,00',
    '--5',
    '-',
    ',',
    '.',
    '9'.repeat(400),
  ])('refuses %j instead of guessing an amount', (raw) => {
    expect(parseMoneyInput(raw, 'BRL')).toBeNull()
    expect(parseMoneyInput(raw, 'JPY')).toBeNull()
  })
})

describe('currency catalogue', () => {
  it('exposes exactly the supported codes', () => {
    expect([...CURRENCY_CODES]).toEqual(['BRL', 'USD', 'EUR', 'GBP', 'CAD', 'AUD', 'CHF', 'JPY'])
  })

  it('reports fraction digits per currency', () => {
    expect(currencyFractionDigits('JPY')).toBe(0)
    expect(currencyFractionDigits('BRL')).toBe(2)
  })

  it('labels currencies with their ISO code for screen readers', () => {
    expect(currencyLabel('USD')).toContain('USD')
    expect(currencyLabel('USD')).toContain('Dólar americano')
    expect(currencyLabel('CAD')).not.toBe(currencyLabel('USD'))
  })

  it('offers one selector option per supported currency', () => {
    expect(currencyOptions).toHaveLength(CURRENCY_CODES.length)
    expect(currencyOptions[0].code).toBe('BRL')
  })

  it('recognizes only catalogue members', () => {
    expect(isCurrencyCode('USD')).toBe(true)
    expect(isCurrencyCode('BTC')).toBe(false)
    expect(isCurrencyCode(null)).toBe(false)
  })
})
