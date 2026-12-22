import { describe, expect, it } from 'vitest'
import { localIsoDate, timeAsMember } from './tenure'

/** Local noon, so the calendar day is the same in every time zone. */
function day(year: number, month: number, date: number): Date {
  return new Date(year, month - 1, date, 12)
}

const since = (created: Date, now: Date) => timeAsMember(created.toISOString(), now)

describe('timeAsMember', () => {
  it('diz que começou hoje no dia em que a conta foi criada, a qualquer hora', () => {
    expect(since(new Date(2026, 11, 22, 23, 50), new Date(2026, 11, 22, 23, 55))).toBe('Começou hoje')
  })

  it('não conta um mês antes de o calendário fechar um', () => {
    expect(since(day(2026, 3, 14), day(2026, 3, 15))).toBe('Menos de 1 mês')
    expect(since(day(2026, 3, 14), day(2026, 4, 13))).toBe('Menos de 1 mês')
    expect(since(day(2026, 3, 14), day(2026, 4, 14))).toBe('1 mês')
  })

  it('escreve anos e meses com o singular e o plural certos', () => {
    expect(since(day(2025, 3, 14), day(2026, 12, 22))).toBe('1 ano e 9 meses')
    expect(since(day(2025, 3, 14), day(2026, 4, 14))).toBe('1 ano e 1 mês')
    expect(since(day(2024, 3, 14), day(2026, 3, 14))).toBe('2 anos')
    expect(since(day(2026, 3, 14), day(2026, 5, 20))).toBe('2 meses')
  })

  it('fecha o mês no último dia quando o mês é mais curto', () => {
    expect(since(day(2026, 1, 31), day(2026, 2, 27))).toBe('Menos de 1 mês')
    expect(since(day(2026, 1, 31), day(2026, 2, 28))).toBe('1 mês')
    expect(since(day(2026, 3, 31), day(2026, 4, 30))).toBe('1 mês')
  })

  it('completa o ano de uma conta criada em 29 de fevereiro', () => {
    expect(since(day(2024, 2, 29), day(2025, 2, 27))).toBe('11 meses')
    expect(since(day(2024, 2, 29), day(2025, 2, 28))).toBe('1 ano')
    expect(since(day(2024, 2, 29), day(2028, 2, 29))).toBe('4 anos')
  })

  it('não conta tempo negativo quando o relógio do dispositivo está atrasado', () => {
    expect(since(day(2026, 3, 15), day(2026, 3, 14))).toBe('Começou hoje')
  })

  it('dá a data no calendário local', () => {
    expect(localIsoDate(new Date(2025, 2, 14, 23, 30).toISOString())).toBe('2025-03-14')
  })
})
