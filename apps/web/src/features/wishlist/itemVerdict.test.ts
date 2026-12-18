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

describe('targetState', () => {
  it('says nothing for an item without a target', () => {
    expect(targetState(summary({ targetPrice: null, targetReached: null }), 'BRL')).toBeNull()
    expect(targetState(undefined, 'BRL')).toBeNull()
  })

  it('says the target was reached', () => {
    expect(targetState(summary({ targetPrice: 900, targetReached: true }), 'BRL')).toEqual({
      reached: true,
      text: 'Preço alvo atingido.',
    })
  })

  it('says how much is missing, in the currency of the item', () => {
    const state = targetState(summary({ targetPrice: 900, targetReached: false, distanceToTarget: 170 }), 'USD')
    expect(state?.reached).toBe(false)
    expect(state?.text.replace(/\s/g, ' ')).toBe('Faltam US$ 170,00 para o preço alvo.')
  })

  it('does not invent a distance the server did not send', () => {
    expect(targetState(summary({ targetPrice: 900, targetReached: false, distanceToTarget: null }), 'BRL')?.text)
      .toBe('Preço alvo ainda não atingido.')
  })
})
