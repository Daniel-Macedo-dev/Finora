import { describe, expect, it } from 'vitest'
import { brToIso, contributionMonths, isoToBr, maskDate, untilTargetDate } from './goal-dates'

describe('untilTargetDate', () => {
  const today = '2026-12-09'

  it('conta meses inteiros de calendário até a data alvo', () => {
    expect(untilTargetDate('2027-03-09', today)).toBe('faltam 3 meses')
    expect(untilTargetDate('2029-06-15', today)).toBe('faltam 30 meses')
  })

  it('não conta o mês corrente quando o dia alvo ainda não chegou', () => {
    expect(untilTargetDate('2027-01-08', today)).toBe('faltam 30 dias')
  })

  it('usa o singular para um único mês', () => {
    // 61 days: one complete month, and already past the near range.
    expect(untilTargetDate('2026-08-31', '2026-07-01')).toBe('falta 1 mês')
  })

  it('até 60 dias fala em dias, mesmo com um mês inteiro pela frente', () => {
    expect(untilTargetDate('2027-01-09', today)).toBe('faltam 31 dias')
    expect(untilTargetDate('2027-02-07', today)).toBe('faltam 60 dias')
    expect(untilTargetDate('2027-02-20', '2026-12-26')).toBe('faltam 56 dias')
  })

  it('cai para dias quando falta menos de um mês', () => {
    expect(untilTargetDate('2026-12-10', today)).toBe('falta 1 dia')
    expect(untilTargetDate('2026-12-25', today)).toBe('faltam 16 dias')
    expect(untilTargetDate(today, today)).toBe('vence hoje')
  })

  it('diz que o prazo encerrou quando a data já passou, sem julgar a meta', () => {
    expect(untilTargetDate('2026-11-15', today)).toBe('prazo encerrado')
  })

  it('atravessa a virada do ano', () => {
    expect(untilTargetDate('2027-02-09', today)).toBe('faltam 2 meses')
  })
})

describe('contributionMonths: o divisor que a API usa no aporte mensal', () => {
  it.each([
    ['no mesmo mês', '2026-12-09', '2026-12-30', 1],
    ['no mês seguinte', '2026-12-09', '2027-01-31', 1],
    ['um dia antes do dia de hoje', '2026-12-09', '2027-03-08', 3],
    ['um dia depois do dia de hoje', '2026-12-09', '2027-03-10', 3],
    ['do fim de um mês ao começo de outro', '2027-01-31', '2027-03-01', 2],
    ['na virada do ano', '2026-12-31', '2027-01-01', 1],
    ['atravessando a virada do ano', '2026-11-30', '2027-02-01', 3],
  ])('%s: de %s a %s são %i', (_case, from, target, months) => {
    expect(contributionMonths(target, from)).toBe(months)
  })
})

describe('máscara de data', () => {
  it('monta dd/mm/aaaa enquanto a pessoa digita', () => {
    expect(maskDate('1')).toBe('1')
    expect(maskDate('150')).toBe('15/0')
    expect(maskDate('1506')).toBe('15/06')
    expect(maskDate('15062')).toBe('15/06/2')
    expect(maskDate('15062029')).toBe('15/06/2029')
  })

  it('ignora o que não é dígito e o que passa de oito dígitos', () => {
    expect(maskDate('15/06/2029 99')).toBe('15/06/2029')
    expect(maskDate('ab1c5')).toBe('15')
  })

  it('deixa apagar a barra sem travar: o texto sem ela volta a ser formatado', () => {
    expect(maskDate('15/0')).toBe('15/0')
    expect(maskDate('15/')).toBe('15')
  })
})

describe('conversão entre dd/mm/aaaa e ISO', () => {
  it('converte nos dois sentidos sem passar por fuso horário', () => {
    expect(brToIso('15/06/2029')).toBe('2029-06-15')
    expect(isoToBr('2029-06-15')).toBe('15/06/2029')
    expect(isoToBr(null)).toBe('')
  })

  it('aceita 29 de fevereiro só em ano bissexto', () => {
    expect(brToIso('29/02/2028')).toBe('2028-02-29')
    expect(brToIso('29/02/2027')).toBeNull()
  })

  it('recusa data que não existe no calendário ou texto incompleto', () => {
    expect(brToIso('31/04/2027')).toBeNull()
    expect(brToIso('00/05/2027')).toBeNull()
    expect(brToIso('10/13/2027')).toBeNull()
    expect(brToIso('15/06/29')).toBeNull()
    expect(brToIso('')).toBeNull()
  })
})
