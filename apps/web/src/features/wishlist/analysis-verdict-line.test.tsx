/// <reference types="node" />
// The app tsconfig only loads vite/client, so the Node typings are asked for here.
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppliedRate } from '../../lib/money'
import AnalysisPanel from './AnalysisPanel'
import type { AvailablePurchaseAnalysis, OptionAnalysis } from './types'

/**
 * The verdict of the purchase analysis is one line with the figure first, the
 * exchange-rate sentence only exists for an item that was converted (and sits in
 * the quotations block), and the assumptions are as wide as the options table.
 */

afterEach(cleanup)

const OPTION: OptionAnalysis = {
  optionId: 1, merchant: 'Loja Miami', kind: 'CASH', currency: 'USD', nominalCost: 1000,
  presentValue: 1000, upfrontCost: 1000, monthlyBurden: null, installmentCount: null,
  nominalCostBase: 5432.1, upfrontCostBase: 5432.1, cashAfterPurchase: 14567.9, card: null,
  safe: true, issues: [],
}

const RATE: AppliedRate = {
  from: 'USD', to: 'BRL', direction: 'DIRECT', rate: '5.4321', rateDate: '2026-12-09', ageDays: 0,
  stale: false, actionableBlocked: false, source: 'MANUAL',
}

const ANALYSIS: AvailablePurchaseAnalysis = {
  availability: 'AVAILABLE', itemId: 7, itemName: 'Câmera', baseCurrency: 'BRL', itemCurrency: 'USD',
  assumptions: {
    availableCash: 20000, minimumCashBuffer: 1000, monthlyOpportunityRate: 0,
    maxInstallmentCommitmentRatio: 0.3, avgMonthlyIncome: 8000, avgMonthlyExpense: 5000,
    avgMonthlySurplus: 3000, monthlyCommitments: 500, cardOutstandingTotal: 0,
    nextMonthCardInstallments: 0, historyMonthsUsed: 3,
  },
  options: [OPTION],
  recommendation: {
    type: 'BUY_CASH', recommendedOptionId: 1, reasonCodes: ['LOWEST_PRESENT_VALUE'],
    explanation: 'Comprar à vista em Loja Miami é a opção mais barata.', warnings: [],
    requiredAdditionalCash: null, estimatedMonthsToAfford: null,
  },
  appliedRates: [RATE],
}

const BRL_ANALYSIS: AvailablePurchaseAnalysis = {
  ...ANALYSIS,
  itemCurrency: 'BRL',
  options: [{ ...OPTION, currency: 'BRL', nominalCost: 5432.1 }],
  appliedRates: [],
}

const renderPanel = (analysis: AvailablePurchaseAnalysis) =>
  render(<MemoryRouter><AnalysisPanel analysis={analysis} /></MemoryRouter>)

describe('the verdict line', () => {
  it('leads with the cost of the recommended option, then the badge and the explanation', () => {
    renderPanel(ANALYSIS)
    const verdict = screen.getByRole('region', { name: 'Recomendação' })
    const figure = within(verdict).getByText('US$ 1.000,00')
    const badge = within(verdict).getByText('Comprar à vista')
    const explanation = within(verdict).getByText(/é a opção mais barata/)
    // The figure is the option's nominal cost and says so; the server chose it by present value.
    expect(verdict).toHaveTextContent(/US\$ 1\.000,00\s+de custo nominal em Loja Miami/)
    expect(figure.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(badge.compareDocumentPosition(explanation) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('leads with the cash that is missing when the advice is to wait', () => {
    renderPanel({
      ...ANALYSIS,
      options: [{ ...OPTION, safe: false }],
      recommendation: {
        type: 'WAIT', recommendedOptionId: null, reasonCodes: ['NO_SAFE_OPTION'],
        explanation: 'Nenhuma opção é segura agora.', warnings: [], requiredAdditionalCash: 2500,
        estimatedMonthsToAfford: 3,
      },
    })
    const verdict = screen.getByRole('region', { name: 'Recomendação' })
    expect(verdict).toHaveTextContent(/Faltam aproximadamente\s+R\$ 2\.500,00/)
    expect(within(verdict).getAllByText('R$ 2.500,00')).toHaveLength(1)
    expect(within(verdict).getByText('3 meses')).toBeInTheDocument()
    const figure = within(verdict).getByText('R$ 2.500,00')
    const badge = within(verdict).getByText('Aguardar')
    expect(figure.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

describe('the exchange-rate sentence', () => {
  it('moves into the quotations block for a converted item', () => {
    renderPanel(ANALYSIS)
    const rates = screen.getByRole('region', { name: 'Cotações aplicadas' })
    expect(within(rates).getByText(/Valores das opções em/)).toBeInTheDocument()
    expect(screen.getAllByText(/Valores das opções em/)).toHaveLength(1)
    expect(within(screen.getByRole('region', { name: 'Comparação de opções' })).queryByText(/Valores das opções em/))
      .not.toBeInTheDocument()
  })

  it('stays above the table when a converted item cites no quotation', () => {
    renderPanel({ ...ANALYSIS, appliedRates: [] })
    expect(screen.queryByRole('region', { name: 'Cotações aplicadas' })).not.toBeInTheDocument()
    expect(
      within(screen.getByRole('region', { name: 'Comparação de opções' })).getByText(/Valores das opções em/),
    ).toBeInTheDocument()
  })

  it('does not exist for an item in the base currency', () => {
    renderPanel(BRL_ANALYSIS)
    expect(screen.queryByText(/Valores das opções em/)).not.toBeInTheDocument()
    expect(screen.queryByText(/na moeda base/)).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Cotações aplicadas' })).not.toBeInTheDocument()
  })
})

describe('the assumptions and the options table share a width', () => {
  const source = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'AnalysisPanel.css'), 'utf8')
  const rule = (selector: string) =>
    [...source.matchAll(/([^{}]+)\{([^{}]*)\}/g)].find((match) => match[1].trim() === selector)?.[2] ?? ''

  it('caps neither at a measure of its own', () => {
    expect(rule('.analysis-assumptions')).not.toMatch(/max-width/)
    expect(rule('.analysis-table')).not.toMatch(/max-width/)
  })

  it('bleeds the rows by the table padding, so the rules start and end on the same lines', () => {
    const bleed = /margin-inline:\s*calc\(var\(--space-sm\)\s*\*\s*-1\)/
    expect(rule('.analysis-assumptions > div')).toMatch(bleed)
    expect(rule('.analysis-row')).toMatch(bleed)
  })
})
