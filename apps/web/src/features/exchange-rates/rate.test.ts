import { describe, expect, it } from 'vitest'
import { formatRate, formatRateFixed, parseRateInput } from './rate'

/**
 * The rate is a decimal string with up to ten places. These helpers only move
 * characters around: a JavaScript number would round the very digits the ledger
 * exists to keep.
 */

describe('formatRate', () => {
  it('shows the stored digits with a decimal comma and drops padding zeros', () => {
    expect(formatRate('5.4321000000')).toBe('5,4321')
  })

  it('keeps all ten places when they are significant', () => {
    expect(formatRate('0.0067890123')).toBe('0,0067890123')
    expect(formatRate('9999999999.9999999999')).toBe('9.999.999.999,9999999999')
  })

  it('keeps at least two places so a whole rate still reads as a rate', () => {
    expect(formatRate('5.0000000000')).toBe('5,00')
    expect(formatRate('0.1000000000')).toBe('0,10')
  })

  it('groups thousands without going through a number', () => {
    expect(formatRate('1234567.1000000000')).toBe('1.234.567,10')
  })

  it('does not lose digits a double cannot hold', () => {
    expect(formatRate('1234567890.1234567891')).toBe('1.234.567.890,1234567891')
  })

  it('accepts a rate with no fraction at all', () => {
    expect(formatRate('7')).toBe('7,00')
  })

  it('shows a dash for something that is not a decimal string', () => {
    expect(formatRate('')).toBe('—')
    expect(formatRate('abc')).toBe('—')
  })
})

describe('formatRateFixed', () => {
  it('shows exactly four places for the usual stored rate', () => {
    expect(formatRateFixed('5.4321000000')).toBe('5,4321')
    expect(formatRateFixed('6.1234500000')).toBe('6,12345')
  })

  it('pads with zeros up to four places, so a column of rates lines up', () => {
    expect(formatRateFixed('5.4300000000')).toBe('5,4300')
    expect(formatRateFixed('5.5')).toBe('5,5000')
    expect(formatRateFixed('5.0000000000')).toBe('5,0000')
    expect(formatRateFixed('7')).toBe('7,0000')
    expect(formatRateFixed('0.0356000000')).toBe('0,0356')
  })

  it('never cuts or rounds a stored digit past the fourth place', () => {
    expect(formatRateFixed('0.0067890123')).toBe('0,0067890123')
    expect(formatRateFixed('5.4321999999')).toBe('5,4321999999')
    expect(formatRateFixed('1234567890.1234567891')).toBe('1.234.567.890,1234567891')
  })

  it('groups thousands without going through a number', () => {
    expect(formatRateFixed('1234567.1000000000')).toBe('1.234.567,1000')
  })

  it('shows a dash for something that is not a decimal string', () => {
    expect(formatRateFixed('')).toBe('—')
    expect(formatRateFixed('abc')).toBe('—')
    expect(formatRateFixed('-5.4')).toBe('—')
  })
})

describe('parseRateInput', () => {
  it('turns a decimal comma into the point the API reads', () => {
    expect(parseRateInput('5,4321')).toBe('5.4321')
  })

  it('accepts a decimal point as typed', () => {
    expect(parseRateInput('5.4321')).toBe('5.4321')
  })

  it('reads dots before a comma as thousands grouping', () => {
    expect(parseRateInput('1.234,5')).toBe('1234.5')
  })

  it('trims surrounding spaces', () => {
    expect(parseRateInput('  0,0068 ')).toBe('0.0068')
  })

  it('keeps every typed digit, even more than ten, for the server to refuse', () => {
    expect(parseRateInput('5,43210000009')).toBe('5.43210000009')
  })

  it('refuses what is not a plain positive decimal', () => {
    expect(parseRateInput('')).toBeNull()
    expect(parseRateInput('abc')).toBeNull()
    expect(parseRateInput('5,')).toBeNull()
    expect(parseRateInput(',5')).toBeNull()
    expect(parseRateInput('-5')).toBeNull()
    expect(parseRateInput('1e3')).toBeNull()
    expect(parseRateInput('5,4,3')).toBeNull()
  })

  it.each([
    // A rate normally has many places, so three after a comma are not ambiguous.
    ['5,432', '5.432'],
    ['1,500', '1.500'],
    ['0,500', '0.500'],
    ['1234,5', '1234.5'],
    ['1.234.567,89', '1234567.89'],
    ['1.500', '1.500'],
    ['01.500', '01.500'],
  ])('reads %j as the decimal text %j', (raw, expected) => {
    expect(parseRateInput(raw)).toBe(expected)
  })

  it.each([
    '1,500.00',
    '1,234.56',
    '1,234,567',
    '1,234,567.89',
    '5,4321.0',
    '1.23,4',
    '1.50,00',
    '12.34,5',
    '01.500,5',
    '0.500,5',
    '1.2.3',
    '0.500.000',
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
  ])('refuses %j', (raw) => {
    expect(parseRateInput(raw)).toBeNull()
  })
})
