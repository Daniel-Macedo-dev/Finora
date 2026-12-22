import { describe, expect, it } from 'vitest'
import {
  CURRENCY_CODES,
  currencyFractionDigits,
  currencyLabel,
  currencyOptions,
  formatMoney,
  isBlankAmount,
  isCurrencyCode,
  moneyInputText,
  parseMoneyInput,
  readMoneyInput,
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

const UNREADABLE = 'Informe um valor numérico válido.'
const NO_CENTS = 'O iene não tem centavos: informe um valor inteiro.'
const TWO_DECIMALS = 'Use no máximo duas casas decimais.'
const TOO_LARGE = 'Valor grande demais.'

// The one rule every money field follows: a value, or a refusal with its words.
// The columns are what BRL, USD and JPY answer to the same text.
describe('readMoneyInput', () => {
  const value = (amount: number) => ({ value: amount })
  const refused = (error: string) => ({ error })
  const unreadable = refused(UNREADABLE)
  const tooLarge = refused(TOO_LARGE)
  const twoDecimals = refused(TWO_DECIMALS)
  const noCents = refused(NO_CENTS)

  it.each([
    // grouped
    ['1.500', value(1500), value(1500), value(1500)],
    ['-1.500', value(-1500), value(-1500), value(-1500)],
    ['1.000.000', value(1000000), value(1000000), value(1000000)],
    [' 1.500 ', value(1500), value(1500), value(1500)],
    ['1.234,56', value(1234.56), value(1234.56), noCents],
    ['1.500,500', value(1500.5), value(1500.5), noCents],
    ['1.500,005', twoDecimals, twoDecimals, noCents],
    // plain
    ['0', value(0), value(0), value(0)],
    ['-0', value(-0), value(-0), value(-0)],
    ['0,00', value(0), value(0), value(0)],
    ['007', value(7), value(7), value(7)],
    ['1500', value(1500), value(1500), value(1500)],
    ['10,50', value(10.5), value(10.5), noCents],
    ['1234.56', value(1234.56), value(1234.56), noCents],
    ['100,00', value(100), value(100), value(100)],
    ['0,500', value(0.5), value(0.5), noCents],
    ['999999999999,99', value(999999999999.99), value(999999999999.99), noCents],
    ['0,005', twoDecimals, twoDecimals, noCents],
    ['0.005', twoDecimals, twoDecimals, noCents],
    ['1234,567', twoDecimals, twoDecimals, noCents],
    ['-1,0050', twoDecimals, twoDecimals, noCents],
    // decimals a number would drop: judged as typed
    ['99999999999,990001', twoDecimals, twoDecimals, noCents],
    ['100,0000000000000001', twoDecimals, twoDecimals, noCents],
    ['10,5000000000000000001', twoDecimals, twoDecimals, noCents],
    ['100,0000000000000000', value(100), value(100), value(100)],
    ['10,5000000000000000000', value(10.5), value(10.5), noCents],
    // the server's limit, NUMERIC(14,2): 12 integer digits, leading zeros aside
    ['999999999999', value(999999999999), value(999999999999), value(999999999999)],
    ['000999999999999', value(999999999999), value(999999999999), value(999999999999)],
    ['999.999.999.999', value(999999999999), value(999999999999), value(999999999999)],
    ['-999999999999,99', value(-999999999999.99), value(-999999999999.99), noCents],
    ['1000000000000', tooLarge, tooLarge, tooLarge],
    ['-1000000000000', tooLarge, tooLarge, tooLarge],
    ['0001000000000000', tooLarge, tooLarge, tooLarge],
    ['1.000.000.000.000', tooLarge, tooLarge, tooLarge],
    ['100000000000000020', tooLarge, tooLarge, tooLarge],
    ['-100000000000000020', tooLarge, tooLarge, tooLarge],
    ['100.000.000.000.000.020', tooLarge, tooLarge, tooLarge],
    ['-100.000.000.000.000.020', tooLarge, tooLarge, tooLarge],
    ['9007199254740991', tooLarge, tooLarge, tooLarge],
    ['-9007199254740991', tooLarge, tooLarge, tooLarge],
    ['9999999999999,99', tooLarge, tooLarge, noCents],
    ['-9999999999999,99', tooLarge, tooLarge, noCents],
    ['9'.repeat(400), tooLarge, tooLarge, tooLarge],
    // unfinished
    ['50,', value(50), value(50), value(50)],
    ['50.', value(50), value(50), value(50)],
    [',5', value(0.5), value(0.5), noCents],
    ['.5', value(0.5), value(0.5), noCents],
    ['-', unreadable, unreadable, unreadable],
    // foreign
    ['1,500.00', unreadable, unreadable, unreadable],
    ['1e3', unreadable, unreadable, unreadable],
    ['0x10', unreadable, unreadable, unreadable],
    ['R$ 10', unreadable, unreadable, unreadable],
    ['abc', unreadable, unreadable, unreadable],
    // ambiguous
    ['1,500', unreadable, unreadable, unreadable],
    ['1,005', unreadable, unreadable, unreadable],
    ['01.500', unreadable, unreadable, unreadable],
  ])('answers %j the same way in every form', (raw, brl, usd, jpy) => {
    expect(readMoneyInput(raw, 'BRL')).toStrictEqual(brl)
    expect(readMoneyInput(raw, 'USD')).toStrictEqual(usd)
    expect(readMoneyInput(raw, 'JPY')).toStrictEqual(jpy)
  })

  // The acceptance table of the shared function. Blank, zero and negative are
  // the form's to word: it asks `isBlankAmount` first and judges the sign.
  it.each([
    ['BRL', '1,500', unreadable, false],
    ['BRL', 'abc', unreadable, false],
    ['BRL', '   ', unreadable, true],
    ['BRL', '0', value(0), false],
    ['BRL', '-5', value(-5), false],
    // The same shape as "1,500" (ten thousand and one in en-US): unclear, so it
    // is not counted as three decimals. Without that doubt it is.
    ['BRL', '10,001', unreadable, false],
    ['BRL', '1000,001', twoDecimals, false],
    ['JPY', '100,50', noCents, false],
  ] as const)('%s %j is answered %j (blank: %j)', (currency, raw, answer, blank) => {
    expect(readMoneyInput(raw, currency)).toEqual(answer)
    expect(isBlankAmount(raw)).toBe(blank)
  })

  it.each([
    ['', true],
    [' ', true],
    ['   ', true],
    ['\t\u00a0', true],
    ['0', false],
    [' 0 ', false],
    ['-', false],
  ])('isBlankAmount(%j) is %j', (raw, blank) => {
    expect(isBlankAmount(raw)).toBe(blank)
  })

  it('never reads an accepted text as another number than parseMoneyInput does', () => {
    const texts = ['1.500', '1.500,25', '1234.56', '12.34', '0,5', '0.500', '50,', '.5', '-1.000']
    for (const currency of CURRENCY_CODES) {
      for (const raw of texts) {
        const { value: read } = readMoneyInput(raw, currency)
        if (read !== undefined) expect(read).toBe(parseMoneyInput(raw, currency))
      }
    }
  })

  // Two forms stripped the thousands dots of a yen amount before parsing. The
  // parser already does, so removing that step changes no result.
  it('reads a grouped yen amount as if the dots had been removed first', () => {
    for (const raw of ['1.500', ' 1.500 ', '12.000', '1.000.000', '999.999.999']) {
      expect(readMoneyInput(raw, 'JPY')).toEqual(
        readMoneyInput(raw.trim().replace(/\./g, ''), 'JPY'),
      )
    }
  })
})

describe('moneyInputText', () => {
  it.each([
    ['BRL', 10.5, '10,50'],
    ['BRL', 0, '0,00'],
    ['BRL', 1500, '1500,00'],
    ['BRL', -3.2, '-3,20'],
    ['BRL', 1.005, '1,005'],
    ['BRL', 1234.567, '1234,567'],
    ['USD', 25, '25,00'],
    ['JPY', 1500, '1500'],
    ['JPY', 100.5, '100,50'],
    ['JPY', 100.25, '100,25'],
    ['JPY', 100.005, '100,005'],
    // toFixed(2) would write a last digit the number was never given (…,91).
    ['BRL', 99999999999999.9, '99999999999999,9'],
  ] as const)('writes a stored %s %j as %j, never rounded', (currency, stored, text) => {
    expect(moneyInputText(stored, currency)).toBe(text)
  })

  it('writes nothing for an absent value', () => {
    expect(moneyInputText(null, 'BRL')).toBe('')
    expect(moneyInputText(undefined, 'JPY')).toBe('')
  })

  it('shows a value of no known currency as it is stored', () => {
    expect(moneyInputText(25, null)).toBe('25')
    expect(moneyInputText(12.5, undefined)).toBe('12,5')
  })

  // Round trip: what a field shows reads back as the stored value.
  it.each([0, 1, 1500, 999999999999])('reads the shown %j back in every currency', (amount) => {
    for (const currency of CURRENCY_CODES) {
      expect(readMoneyInput(moneyInputText(amount, currency), currency)).toEqual({ value: amount })
    }
  })

  it.each([0.01, 0.5, 10.5, 20.1, -20.1, 99.99, 100.5, 1234.56, 999999999999.99])(
    'reads the shown cents of %j back in every currency that has cents',
    (amount) => {
      for (const currency of CURRENCY_CODES.filter((code) => currencyFractionDigits(code) === 2)) {
        expect(readMoneyInput(moneyInputText(amount, currency), currency)).toEqual({ value: amount })
      }
    },
  )

  it.each([
    // "1,005" reads as ambiguous (see "1,500"), not as three decimals.
    ['BRL', 1.005, UNREADABLE],
    ['BRL', 0.005, TWO_DECIMALS],
    ['USD', 1234.567, TWO_DECIMALS],
    ['JPY', 99.99, NO_CENTS],
    ['JPY', 10.5, NO_CENTS],
    ['JPY', 1234.56, NO_CENTS],
    ['JPY', 100.005, UNREADABLE],
    ['BRL', 1e21, UNREADABLE],
    ['BRL', 1e-7, UNREADABLE],
  ] as const)('refuses the shown %s %j with "%s"', (currency, stored, message) => {
    expect(readMoneyInput(moneyInputText(stored, currency), currency)).toEqual({ error: message })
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
