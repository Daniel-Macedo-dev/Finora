import { describe, expect, it } from 'vitest'
import { displayToIso, isoToDisplay, maskDateInput } from './dateInput'

describe('data em dd/mm/aaaa', () => {
  it('mostra a data ISO como dia, mês e ano', () => {
    expect(isoToDisplay('2026-12-09')).toBe('09/12/2026')
    expect(isoToDisplay('')).toBe('')
    expect(isoToDisplay('09/12/2026')).toBe('')
  })

  it('põe as barras enquanto o usuário digita e ignora o que não é número', () => {
    expect(maskDateInput('0')).toBe('0')
    expect(maskDateInput('091')).toBe('09/1')
    expect(maskDateInput('09122026')).toBe('09/12/2026')
    expect(maskDateInput('09/12/2026')).toBe('09/12/2026')
    expect(maskDateInput('09-12-2026 xx')).toBe('09/12/2026')
    expect(maskDateInput('091220269999')).toBe('09/12/2026')
  })

  it('converte para ISO só uma data completa e real', () => {
    expect(displayToIso('09/12/2026')).toBe('2026-12-09')
    expect(displayToIso('29/02/2028')).toBe('2028-02-29')
    expect(displayToIso('29/02/2027')).toBeNull()
    expect(displayToIso('31/04/2026')).toBeNull()
    expect(displayToIso('00/12/2026')).toBeNull()
    expect(displayToIso('09/13/2026')).toBeNull()
    expect(displayToIso('09/12/26')).toBeNull()
    expect(displayToIso('')).toBeNull()
  })
})
