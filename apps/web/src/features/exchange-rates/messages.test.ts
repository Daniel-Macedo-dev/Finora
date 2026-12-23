import { describe, expect, it } from 'vitest'
import { ApiError, NetworkError } from '../../lib/api'
import {
  DUPLICATE_REASON_LABELS,
  describeImportFailure,
  describeRateFailure,
  importInvalidMessage,
} from './messages'

function problem(status: number, code?: string, detail = 'Detalhe do servidor.'): ApiError {
  return new ApiError(status, 'Título', detail, code)
}

describe('describeRateFailure', () => {
  it.each([
    ['EXCHANGE_RATE_SAME_CURRENCY', 'to', /diferente/],
    ['EXCHANGE_RATE_INVALID', 'rate', /maior que zero/],
    ['EXCHANGE_RATE_FUTURE_DATE', 'rateDate', /futura/],
    ['EXCHANGE_RATE_DUPLICATE', 'rateDate', /já tem uma cotação/],
  ] as const)('puts %s next to the %s field', (code, field, message) => {
    const failure = describeRateFailure(problem(422, code))
    expect(failure.field).toBe(field)
    expect(failure.message).toMatch(message)
  })

  it('has no single field for an unsupported currency', () => {
    const failure = describeRateFailure(problem(422, 'CURRENCY_UNSUPPORTED'))
    expect(failure.field).toBe('form')
    expect(failure.message).toMatch(/moeda/i)
  })

  it('calls a version conflict outdated and offers a reload', () => {
    const failure = describeRateFailure(problem(409, 'EXCHANGE_RATE_VERSION_CONFLICT'))
    expect(failure.field).toBe('form')
    expect(failure.reload).toBe(true)
    expect(failure.message).toMatch(/desatualizada/)
  })

  it('treats a missing rate as gone and offers a reload', () => {
    const failure = describeRateFailure(problem(404))
    expect(failure.reload).toBe(true)
    expect(failure.message).toMatch(/não existe mais/)
  })

  it('falls back to what the server said, then to a generic sentence', () => {
    expect(describeRateFailure(problem(500, undefined, 'Falha no servidor.')).message).toBe(
      'Falha no servidor.',
    )
    expect(describeRateFailure(new NetworkError()).message).toMatch(/O Finora não respondeu\. Tente de novo/)
    expect(describeRateFailure('boom').message).toMatch(/inesperado/)
  })
})

describe('describeImportFailure', () => {
  it('explains a file that breaks the contract', () => {
    expect(describeImportFailure(problem(422, 'EXCHANGE_RATE_IMPORT_INVALID'))).toMatch(
      /date,from,to,rate/,
    )
  })

  it('explains a file over the limit, from the code and from the servlet 413', () => {
    expect(describeImportFailure(problem(422, 'EXCHANGE_RATE_FILE_TOO_LARGE'))).toMatch(/2 MB/)
    expect(describeImportFailure(problem(413))).toMatch(/2 MB/)
  })

  it('falls back to the server sentence', () => {
    expect(describeImportFailure(problem(500, undefined, 'Falha no servidor.'))).toBe(
      'Falha no servidor.',
    )
  })

  it('names the layout of the format that was sent', () => {
    const refusal = problem(422, 'EXCHANGE_RATE_IMPORT_INVALID')
    expect(describeImportFailure(refusal, 'internal')).toMatch(/date,from,to,rate/)
    expect(describeImportFailure(refusal, 'ptax')).toMatch(/PTAX.*oito colunas/)
    expect(describeImportFailure(refusal, 'ptax')).not.toMatch(/date,from,to,rate/)
    expect(describeImportFailure(refusal, 'ecb')).toMatch(/Banco Central Europeu.*Date/)
  })
})

describe('importInvalidMessage', () => {
  it.each([
    ['ROW_FIELD_COUNT_INVALID', /4 colunas/],
    ['DATE_INVALID', /AAAA-MM-DD/],
    ['CURRENCY_UNSUPPORTED', /moeda/i],
    ['EXCHANGE_RATE_SAME_CURRENCY', /iguais/],
    ['EXCHANGE_RATE_INVALID', /taxa/i],
    ['EXCHANGE_RATE_FUTURE_DATE', /posterior a hoje/],
  ])('translates %s', (code, message) => {
    expect(importInvalidMessage(code)).toMatch(message)
  })

  it('names a code it does not know instead of hiding the row', () => {
    expect(importInvalidMessage('SOMETHING_NEW')).toContain('SOMETHING_NEW')
    expect(importInvalidMessage('SOMETHING_NEW', 'ptax')).toContain('SOMETHING_NEW')
  })

  it.each([
    ['ptax', 'ROW_FIELD_COUNT_INVALID', /8 colunas/],
    ['ptax', 'DATE_INVALID', /DD\/MM\/AAAA/],
    ['ptax', 'EXCHANGE_RATE_INVALID', /vírgula/],
    ['ecb', 'ROW_FIELD_COUNT_INVALID', /colunas do cabeçalho/],
  ] as const)('speaks the layout of %s for %s', (format, code, message) => {
    expect(importInvalidMessage(code, format)).toMatch(message)
  })

  it('keeps the generic sentence where the format adds nothing', () => {
    expect(importInvalidMessage('DATE_INVALID', 'ecb')).toMatch(/AAAA-MM-DD/)
    expect(importInvalidMessage('EXCHANGE_RATE_FUTURE_DATE', 'ptax')).toMatch(/posterior a hoje/)
  })
})

describe('DUPLICATE_REASON_LABELS', () => {
  it('tells a repeat inside the file from a collision with the ledger', () => {
    expect(DUPLICATE_REASON_LABELS.DUPLICATE_IN_FILE).toMatch(/arquivo/)
    expect(DUPLICATE_REASON_LABELS.DUPLICATE_IN_DATABASE).toMatch(/já existe/i)
  })
})
