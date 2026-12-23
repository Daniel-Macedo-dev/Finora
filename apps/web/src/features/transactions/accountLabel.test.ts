import { describe, expect, it } from 'vitest'
import { accountNameParts } from './accountLabel'

const HOUSE = 'Conta compartilhada das despesas da casa'
const TRIPS = 'Conta compartilhada das despesas da casa e viagens'

/** What is left of a name when every part that may shrink has shrunk away. */
function kept(name: string, names: string[]): string {
  return accountNameParts(name, names)
    .filter((part) => part.keep)
    .map((part) => part.text)
    .join('…')
    .trim()
}

/** Each name keeps something in sight that no other name keeps, and loses no letter. */
function expectTellable(names: string[]) {
  for (const name of names) {
    const parts = accountNameParts(name, names)
    expect(parts.map((part) => part.text).join('')).toBe(name)
  }
  expect(new Set(names.map((name) => kept(name, names))).size).toBe(names.length)
}

describe('o que distingue uma conta na coluna estreita', () => {
  it('mantém o banco quando as contas começam igual', () => {
    const names = ['Conta Corrente Nubank', 'Conta Corrente Itaú', HOUSE]
    expectTellable(names)
    expect(kept('Conta Corrente Nubank', names)).toBe('Nubank')
    expect(kept('Conta Corrente Itaú', names)).toBe('Itaú')
  })

  it('separa um nome do outro que o continua', () => {
    const names = [HOUSE, TRIPS]
    expectTellable(names)
    expect(kept(HOUSE, names)).toBe('casa')
    expect(kept(TRIPS, names)).toBe('viagens')
  })

  it('mantém o código de moeda que é a única diferença, no fim', () => {
    const names = ['BRL', 'USD', 'EUR', 'GBP'].map((code) => `${TRIPS} ${code}`)
    expectTellable(names)
    expect(kept(`${TRIPS} USD`, names)).toBe('USD')
  })

  it('mantém a diferença que está no meio de nomes longos', () => {
    const names = [
      'Conta compartilhada Alfa das despesas da casa',
      'Conta compartilhada Beta das despesas da casa',
    ]
    expectTellable(names)
    expect(kept(names[0], names)).toBe('Alfa')
    expect(kept(names[1], names)).toBe('Beta')
  })

  it('acha a diferença dentro de uma palavra muito longa', () => {
    const names = [
      `Reserva${'a'.repeat(30)}X${'b'.repeat(30)}`,
      `Reserva${'a'.repeat(30)}Y${'b'.repeat(30)}`,
    ]
    expectTellable(names)
    // Only a short piece is held, or it would not fit the column.
    for (const name of names) expect(kept(name, names).length).toBeLessThanOrEqual(8)
  })

  it('distingue as mesmas palavras em outra ordem', () => {
    expectTellable(['Casa Conta', 'Conta Casa'])
  })

  it('uma conta sozinha não precisa segurar nada', () => {
    expect(accountNameParts(HOUSE, [HOUSE])).toEqual([{ text: HOUSE, keep: false }])
  })
})
