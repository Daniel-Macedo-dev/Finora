import { describe, expect, it } from 'vitest'
import { dateTextToIso, isoToDateText, maskDateText, type DateTextKind } from './dateText'

/**
 * One table for the date rule of the three forms. It holds the inputs of the
 * three test files the rule replaces (transactions/dateInput, goals/goal-dates
 * and the legacy-credit date text) plus the forms the rule names.
 */

/** As typed, or pasted -> what stays in the field. */
const TYPING: Array<[DateTextKind, string, string]> = [
  // Only digits: the slashes are laid again.
  ['date', '', ''],
  ['date', '0', '0'],
  ['date', '1', '1'],
  ['date', '091', '09/1'],
  ['date', '150', '15/0'],
  ['date', '1506', '15/06'],
  ['date', '15062', '15/06/2'],
  ['date', '15062029', '15/06/2029'],
  ['date', '09122026', '09/12/2026'],
  ['date', '09/12/2026', '09/12/2026'],
  ['date', '15/0', '15/0'],
  ['date', '15/06', '15/06'],
  ['date', '15/', '15'],
  ['date', 'ab1c5', '15'],
  ['date', '15/06/2029 99', '15/06/2029'],
  ['date', '091220269999', '09/12/2026'],
  ['date', ' 09/12/2026 ', '09/12/2026'],
  ['date', '\t09/12/2026\n', '09/12/2026'],
  ['month', '', ''],
  ['month', '1', '1'],
  ['month', '10', '10'],
  ['month', '102', '10/2'],
  ['month', '102025', '10/2025'],
  ['month', '10/2025', '10/2025'],
  ['month', '10/202', '10/202'],
  ['month', '10/', '10'],
  ['month', '1020259999', '10/2025'],
  // A dash or a dot, or a slash right after a one-digit day or month: left as typed.
  ['date', '09-12-2026', '09-12-2026'],
  ['date', '09.12.2026', '09.12.2026'],
  ['date', ' 2025-03-05 ', '2025-03-05'],
  ['date', '09-12-2026 xx', '09-12-2026 xx'],
  ['date', '5/', '5/'],
  ['date', '5/3', '5/3'],
  ['date', '5/3/2025', '5/3/2025'],
  ['date', '5/06/2029', '5/06/2029'],
  ['date', '15/6/', '15/6/'],
  ['date', '15/6/2029', '15/6/2029'],
  ['month', '5/', '5/'],
  ['month', '5/2025', '5/2025'],
  ['month', '2025-10', '2025-10'],
  ['month', '10.2025', '10.2025'],
]

/** Text -> ISO, or null when it is not a real day or month. */
const READING: Array<[DateTextKind, string, string | null]> = [
  ['date', '05/03/2025', '2025-03-05'],
  ['date', '5/3/2025', '2025-03-05'],
  ['date', '05-03-2025', '2025-03-05'],
  ['date', '05.03.2025', '2025-03-05'],
  ['date', '5/06/2029', '2029-06-05'],
  ['date', '2025-03-05', '2025-03-05'],
  ['date', '2025-3-5', '2025-03-05'],
  ['date', '15/03/2025', '2025-03-15'],
  ['date', '09/12/2026', '2026-12-09'],
  ['date', ' 09/12/2026 ', '2026-12-09'],
  ['date', '15/06/2029', '2029-06-15'],
  ['date', '29/02/2028', '2028-02-29'],
  ['date', '29/02/2027', null],
  ['date', '31/04/2026', null],
  ['date', '31/04/2027', null],
  ['date', '31/02/2025', null],
  ['date', '00/12/2026', null],
  ['date', '00/05/2027', null],
  ['date', '09/13/2026', null],
  ['date', '10/13/2027', null],
  ['date', '09/12/26', null],
  ['date', '15/06/29', null],
  ['date', '15/03/25', null],
  ['date', '01/01/1899', null],
  ['date', '31/12/1899', null],
  ['date', '1899-12-31', null],
  ['date', '01/01/1900', '1900-01-01'],
  ['date', '01/01/0001', null],
  ['date', '15/06', null],
  ['date', '15', null],
  ['date', '09-12-2026 xx', null],
  ['date', 'ontem', null],
  ['date', '', null],
  ['month', '10/2025', '2025-10'],
  ['month', '5/2025', '2025-05'],
  ['month', '10-2025', '2025-10'],
  ['month', '10.2025', '2025-10'],
  ['month', '2025-10', '2025-10'],
  ['month', ' 10/2025 ', '2025-10'],
  ['month', '13/2025', null],
  ['month', '0/2025', null],
  ['month', '10/1899', null],
  ['month', '10/202', null],
  ['month', '', null],
]

describe('a regra da data digitada', () => {
  it.each(TYPING)('%s: digitar %j deixa %j no campo', (kind, typed, shown) => {
    expect(maskDateText(typed, kind)).toBe(shown)
  })

  it.each(READING)('%s: %j é lido como %j', (kind, text, iso) => {
    expect(dateTextToIso(text, kind)).toBe(iso)
  })

  it('escreve um valor ISO do jeito pt-BR, e nada para o que não é ISO', () => {
    expect(isoToDateText('2026-12-09')).toBe('09/12/2026')
    expect(isoToDateText('2029-06-15')).toBe('15/06/2029')
    expect(isoToDateText('2025-10', 'month')).toBe('10/2025')
    expect(isoToDateText('')).toBe('')
    expect(isoToDateText('', 'month')).toBe('')
    expect(isoToDateText('09/12/2026')).toBe('')
    expect(isoToDateText('2026-12-09', 'month')).toBe('')
  })

  it('lê uma data ISO colada, mas não a mesma digitada tecla por tecla', () => {
    // Pasted, the dashes are there from the start and the text stays.
    expect(dateTextToIso(maskDateText('2025-03-05'))).toBe('2025-03-05')
    // Typed, the slashes are laid before the first dash arrives.
    let field = ''
    for (const key of '2025-03-05') field = maskDateText(field + key)
    expect(dateTextToIso(field)).toBeNull()
  })

  it('sem o tipo, lê e mascara como data', () => {
    expect(maskDateText('09122026')).toBe('09/12/2026')
    expect(dateTextToIso('10/2025')).toBeNull()
  })
})
