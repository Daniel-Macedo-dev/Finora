import { describe, expect, it } from 'vitest'
import { findBestOption, targetState } from './itemVerdict'
import type { PriceHistorySummary, PurchaseOption } from './types'

function option(overrides: Partial<PurchaseOption>): PurchaseOption {
  return {
    id: 11, merchant: 'Loja A', kind: 'CASH', basePrice: 1000, shipping: 0, fees: 0, nominalCost: 1000,
    installmentCount: null, installmentAmount: null, creditCardId: null, creditCardName: null,
    notes: null, version: 1, ...overrides,
  }
}

function summary(overrides: Partial<PriceHistorySummary>): PriceHistorySummary {
  return {
    observationCount: 1, seriesCount: 1, firstObservedOn: null, lastObservedOn: null,
    bestCurrentOptionCost: 1000, latestObservedBestCost: null, previousComparableCost: null,
    absoluteChange: null, percentageChange: null, historicalMinimum: null, historicalMaximum: null,
    historicalAverage: null, targetPrice: null, distanceToTarget: null,
    distanceToTargetPercentage: null, targetReached: null, latestMerchant: null,
    latestPaymentKind: null, latestSeriesKey: null, daysSinceLatestObservation: null, ...overrides,
  }
}

describe('findBestOption', () => {
  const options = [option({ id: 11, nominalCost: 1200 }), option({ id: 12, merchant: 'Loja B', nominalCost: 1000 })]

  it('finds the option that carries the cost the server calls the best', () => {
    expect(findBestOption(options, summary({ bestCurrentOptionCost: 1000 }))?.merchant).toBe('Loja B')
  })

  it('marks nothing before the summary arrives or when it names no best cost', () => {
    expect(findBestOption(options, undefined)).toBeNull()
    expect(findBestOption(options, summary({ bestCurrentOptionCost: null }))).toBeNull()
  })

  it('marks nothing when no row carries that figure', () => {
    expect(findBestOption(options, summary({ bestCurrentOptionCost: 999 }))).toBeNull()
  })

  it('never marks an option that only exists in the queue', () => {
    expect(findBestOption([option({ id: -3, nominalCost: 1000 })], summary({}))).toBeNull()
  })
})

/** Non-breaking spaces of the currency formatter read as plain spaces. */
const plain = (text: string | undefined) => (text ?? '').replace(/\s/g, ' ')

describe('targetState', () => {
  it('says nothing for an item without a target', () => {
    expect(targetState(summary({ targetPrice: null, targetReached: null }), 'BRL')).toBeNull()
    expect(targetState(undefined, 'BRL')).toBeNull()
  })

  // The server computes the flag and the distance from the LATEST OBSERVED price, so
  // that is the figure the sentence names beside them.
  describe('when there is an observed price', () => {
    const observed = { targetPrice: 900, latestObservedBestCost: 1190, bestCurrentOptionCost: 1300 }

    it('names the observed price beside the distance, never the best option', () => {
      const state = targetState(summary({ ...observed, targetReached: false, distanceToTarget: 290 }), 'BRL')
      expect(state?.reached).toBe(false)
      expect(plain(state?.text)).toBe('Último preço observado R$ 1.190,00 · faltam R$ 290,00 para o alvo.')
      expect(plain(state?.text)).not.toContain('1.300,00')
    })

    it('says the target was reached, still naming the observed price', () => {
      const state = targetState(summary({ ...observed, targetReached: true, distanceToTarget: -10 }), 'BRL')
      expect(state?.reached).toBe(true)
      expect(plain(state?.text)).toBe('Último preço observado R$ 1.190,00. Preço alvo atingido.')
    })

    it('reads in the currency of the item', () => {
      const state = targetState(summary({ ...observed, targetReached: false, distanceToTarget: 290 }), 'USD')
      expect(plain(state?.text)).toBe('Último preço observado US$ 1.190,00 · faltam US$ 290,00 para o alvo.')
    })

    it('does not invent a distance the server did not send', () => {
      const state = targetState(summary({ ...observed, targetReached: false, distanceToTarget: null }), 'BRL')
      expect(plain(state?.text)).toBe('Último preço observado R$ 1.190,00 · preço alvo ainda não atingido.')
    })
  })

  // No observation: the server falls back to the best current option, and PriceSummary
  // says so ("com base na melhor opção atual"). The sentence names the same basis.
  describe('when nothing was observed yet', () => {
    const none = { targetPrice: 900, latestObservedBestCost: null, bestCurrentOptionCost: 1300 }

    it('names the basis in the words of the history summary', () => {
      const state = targetState(summary({ ...none, targetReached: false, distanceToTarget: 400 }), 'BRL')
      expect(plain(state?.text)).toBe('Faltam R$ 400,00 para o alvo · com base na melhor opção atual.')
    })

    it('says the target was reached, with the same basis', () => {
      const state = targetState(summary({ ...none, targetReached: true, distanceToTarget: -10 }), 'BRL')
      expect(state?.reached).toBe(true)
      expect(plain(state?.text)).toBe('Preço alvo atingido · com base na melhor opção atual.')
    })

    it('does not invent a distance the server did not send', () => {
      const state = targetState(summary({ ...none, targetReached: false, distanceToTarget: null }), 'BRL')
      expect(plain(state?.text)).toBe('Preço alvo ainda não atingido · com base na melhor opção atual.')
    })
  })
})
