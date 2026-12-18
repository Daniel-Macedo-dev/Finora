import '@testing-library/jest-dom/vitest'
import { cleanup, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
import type { AppliedRate } from '../../lib/money'
import { printed } from '../../test/money'
import AnalysisPanel from './AnalysisPanel'
import type {
  AvailablePurchaseAnalysis,
  OptionAnalysis,
  StaleRatePurchaseAnalysis,
} from './types'

/**
 * A USD item analysed in a BRL base. The option's own figures stay in dollars,
 * what is compared with the owner's cash is in reais, and the panel shows each
 * in its own currency, never one as the other. The quotation behind the
 * conversion is cited with its date and age.
 */

afterEach(cleanup)

/**
 * The base-currency figure under a nominal cost: the amount sits in its own
 * span (it never breaks) and the note after it wraps. Found by the whole line.
 */
function baseFigure(scope: HTMLElement, amount: string) {
  return within(scope).getByText(
    (_content, element) =>
      element?.classList.contains('analysis-base-figure') === true &&
      (element.textContent ?? '').replace(/\s/g, ' ') === `${amount} na moeda base`,
  )
}

/** The stale block links to the exchange-rate screen, so it needs a router. */
function renderPanel(analysis: StaleRatePurchaseAnalysis | AvailablePurchaseAnalysis) {
  return render(
    <MemoryRouter>
      <AnalysisPanel analysis={analysis} />
    </MemoryRouter>,
  )
}

const RATE: AppliedRate = {
  from: 'USD',
  to: 'BRL',
  direction: 'DIRECT',
  rate: '5.4321',
  rateDate: '2026-12-09',
  ageDays: 0,
  stale: false,
  actionableBlocked: false,
  source: 'MANUAL',
}

const CASH_OPTION: OptionAnalysis = {
  optionId: 1,
  merchant: 'Loja Miami',
  kind: 'CASH',
  currency: 'USD',
  nominalCost: 1000,
  presentValue: 1000,
  upfrontCost: 1000,
  monthlyBurden: null,
  installmentCount: null,
  nominalCostBase: 5432.1,
  upfrontCostBase: 5432.1,
  cashAfterPurchase: 14567.9,
  card: null,
  safe: true,
  issues: [],
}

const ASSUMPTIONS = {
  availableCash: 20000,
  minimumCashBuffer: 1000,
  monthlyOpportunityRate: 0,
  maxInstallmentCommitmentRatio: 0.3,
  avgMonthlyIncome: 8000,
  avgMonthlyExpense: 5000,
  avgMonthlySurplus: 3000,
  monthlyCommitments: 500,
  cardOutstandingTotal: 0,
  nextMonthCardInstallments: 0,
  historyMonthsUsed: 3,
}

const CONVERTED: AvailablePurchaseAnalysis = {
  availability: 'AVAILABLE',
  itemId: 7,
  itemName: 'Câmera',
  baseCurrency: 'BRL',
  itemCurrency: 'USD',
  assumptions: ASSUMPTIONS,
  options: [CASH_OPTION],
  recommendation: {
    type: 'BUY_CASH',
    recommendedOptionId: 1,
    reasonCodes: ['LOWEST_PRESENT_VALUE'],
    explanation: 'Comprar à vista em Loja Miami é a opção mais barata.',
    warnings: [],
    requiredAdditionalCash: null,
    estimatedMonthsToAfford: null,
  },
  appliedRates: [RATE],
}

const STALE: StaleRatePurchaseAnalysis = {
  availability: 'RATE_STALE',
  itemId: 7,
  itemName: 'Câmera',
  baseCurrency: 'BRL',
  itemCurrency: 'USD',
  unavailableReasons: [
    {
      code: 'RATE_STALE',
      message:
        'A cotação USD→BRL de 05/11/2026 tem 34 dias, acima do limite de 30 dias. Os valores convertidos continuam visíveis, mas a recomendação fica retida.',
    },
  ],
  assumptions: ASSUMPTIONS,
  options: [CASH_OPTION],
  appliedRates: [
    { ...RATE, rateDate: '2026-11-05', ageDays: 34, stale: true, actionableBlocked: true },
  ],
}

describe('AnalysisPanel — converted analysis', () => {
  it('shows the item-currency amount and the base-currency amount apart', () => {
    render(<AnalysisPanel analysis={CONVERTED} />)
    const table = screen.getByRole('table')
    // Nominal cost and present value are both item-currency figures.
    expect(within(table).getAllByText(printed('US$ 1.000,00'))).toHaveLength(2)
    const figure = baseFigure(table, 'R$ 5.432,10')
    expect(figure).toBeInTheDocument()
    // Only the amount is kept on one line; the note is free to wrap.
    expect(figure.querySelector('.analysis-base-amount')).toHaveTextContent('R$ 5.432,10')
  })

  it('formats the cash after the purchase and the assumptions in the base currency', () => {
    render(<AnalysisPanel analysis={CONVERTED} />)
    expect(screen.getByText(printed('R$ 14.567,90'))).toBeInTheDocument()
    expect(screen.getByText(printed('R$ 20.000,00'))).toBeInTheDocument()
    expect(screen.queryByText(printed('US$ 20.000,00'))).not.toBeInTheDocument()
    expect(screen.queryByText(printed('US$ 14.567,90'))).not.toBeInTheDocument()
  })

  it('says which currency each kind of figure is in', () => {
    render(<AnalysisPanel analysis={CONVERTED} />)
    expect(screen.getByText(/Valores das opções em/)).toHaveTextContent(
      'Valores das opções em USD — Dólar americano; caixa após a compra e conversões em BRL — Real brasileiro.',
    )
  })

  it('cites the applied rate with its date and age, in pt-BR', () => {
    render(<AnalysisPanel analysis={CONVERTED} />)
    const rates = screen.getByRole('region', { name: 'Cotações aplicadas' })
    expect(within(rates).getByText('USD → BRL')).toBeInTheDocument()
    expect(within(rates).getByText('5,4321')).toBeInTheDocument()
    expect(rates).toHaveTextContent('em 09/12/2026')
    expect(rates).toHaveTextContent('usada no próprio dia da cotação')
    expect(within(rates).queryByText('Confira')).not.toBeInTheDocument()
    expect(within(rates).queryByText('Desatualizada')).not.toBeInTheDocument()
  })

  it.each([
    ['5.4321000000', '5,4321'],
    ['0.1850000000', '0,185'],
    ['6.0000000000', '6,00'],
    ['0.0067000000', '0,0067'],
  ])('shows the ten-decimal rate %s as %s', (sent, shown) => {
    render(
      <AnalysisPanel
        analysis={{ ...CONVERTED, appliedRates: [{ ...RATE, rate: sent }] }}
      />,
    )
    expect(
      within(screen.getByRole('region', { name: 'Cotações aplicadas' })).getByText(shown),
    ).toBeInTheDocument()
  })

  it('never says "de hoje" for a past quotation applied at its own age zero', () => {
    // A history rate's age is counted from the day of the transaction, not from
    // today: a rate dated long ago with age 0 must not read as a fresh quotation.
    render(
      <AnalysisPanel
        analysis={{
          ...CONVERTED,
          appliedRates: [{ ...RATE, rateDate: '2026-09-05', ageDays: 0 }],
        }}
      />,
    )
    const rates = screen.getByRole('region', { name: 'Cotações aplicadas' })
    expect(rates).toHaveTextContent('em 05/09/2026')
    expect(rates).not.toHaveTextContent(/hoje/i)
    expect(rates).toHaveTextContent('usada no próprio dia da cotação')
  })

  it('uses the singular for a one-day-old quotation', () => {
    render(
      <AnalysisPanel
        analysis={{
          ...CONVERTED,
          appliedRates: [{ ...RATE, rateDate: '2026-12-08', ageDays: 1 }],
        }}
      />,
    )
    const rates = screen.getByRole('region', { name: 'Cotações aplicadas' })
    expect(rates).toHaveTextContent('usada 1 dia depois da cotação')
    expect(rates).not.toHaveTextContent('1 dias')
  })

  it('flags a rate that is old enough to double check but not to withhold', () => {
    render(
      <AnalysisPanel
        analysis={{
          ...CONVERTED,
          appliedRates: [{ ...RATE, rateDate: '2026-11-27', ageDays: 12, stale: true }],
        }}
      />,
    )
    const rates = screen.getByRole('region', { name: 'Cotações aplicadas' })
    expect(rates).toHaveTextContent('usada 12 dias depois da cotação')
    expect(within(rates).getByText('Confira')).toBeInTheDocument()
    // Still a verdict: only the withheld state takes it away.
    expect(screen.getByText('Comprar à vista')).toBeInTheDocument()
  })

  it('shows no rate and no currency note when nothing was converted', () => {
    render(
      <AnalysisPanel
        analysis={{
          ...CONVERTED,
          itemCurrency: 'BRL',
          options: [{ ...CASH_OPTION, currency: 'BRL', nominalCost: 5432.1 }],
          appliedRates: [],
        }}
      />,
    )
    expect(screen.queryByRole('region', { name: 'Cotações aplicadas' })).not.toBeInTheDocument()
    expect(screen.queryByText(/na moeda base/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Valores das opções em/)).not.toBeInTheDocument()
  })

  it('formats the missing-cash shortfall of a wait in the base currency', () => {
    render(
      <AnalysisPanel
        analysis={{
          ...CONVERTED,
          options: [{ ...CASH_OPTION, safe: false }],
          recommendation: {
            type: 'WAIT',
            recommendedOptionId: null,
            reasonCodes: ['NO_SAFE_OPTION'],
            explanation: 'Nenhuma opção é segura agora.',
            warnings: [],
            requiredAdditionalCash: 2500,
            estimatedMonthsToAfford: 1,
          },
        }}
      />,
    )
    const verdict = screen.getByRole('region', { name: 'Recomendação' })
    expect(within(verdict).getByText('R$ 2.500,00')).toBeInTheDocument()
    expect(within(verdict).getByText('1 mês')).toBeInTheDocument()
  })

  it('keeps a very long merchant name and a very large amount readable', () => {
    const merchant = 'Loja'.padEnd(120, 'a')
    render(
      <AnalysisPanel
        analysis={{
          ...CONVERTED,
          options: [
            {
              ...CASH_OPTION,
              merchant,
              nominalCost: 1234567890.5,
              nominalCostBase: 6706543210.45,
            },
          ],
        }}
      />,
    )
    expect(screen.getByText(merchant)).toBeInTheDocument()
    // The verdict above the table leads with the same cost, so the table is named.
    expect(
      within(screen.getByRole('table')).getByText(printed('US$ 1.234.567.890,50')),
    ).toBeInTheDocument()
    expect(baseFigure(document.body, 'R$ 6.706.543.210,45')).toBeInTheDocument()
  })
})

describe('AnalysisPanel — stale rate', () => {
  it('withholds the verdict and says why, with the date and the age', () => {
    renderPanel(STALE)
    expect(
      screen.getByRole('heading', { name: /Recomendação indisponível: cotação desatualizada/ }),
    ).toBeInTheDocument()
    const reason = screen.getByRole('status')
    expect(reason).toHaveTextContent('05/11/2026')
    expect(reason).toHaveTextContent('34 dias')
  })

  it.each([['Comprar à vista'], ['Comprar parcelado'], ['Aguardar'], ['Sem opções']])(
    'never shows the %s verdict',
    (label) => {
      renderPanel(STALE)
      expect(screen.queryByText(label)).not.toBeInTheDocument()
    },
  )

  it('shows no recommendation region and no recommended option', () => {
    renderPanel(STALE)
    expect(screen.queryByRole('region', { name: 'Recomendação' })).not.toBeInTheDocument()
    expect(screen.queryByText('Recomendada')).not.toBeInTheDocument()
  })

  it('keeps the converted figures visible, in their own currencies', () => {
    renderPanel(STALE)
    const table = screen.getByRole('table')
    expect(within(table).getAllByText(printed('US$ 1.000,00'))).toHaveLength(2)
    expect(baseFigure(table, 'R$ 5.432,10')).toBeInTheDocument()
    expect(within(table).getByText(printed('R$ 14.567,90'))).toBeInTheDocument()
    expect(screen.getByText(printed('R$ 20.000,00'))).toBeInTheDocument()
  })

  it('marks the withheld rate in the applied-rates list', () => {
    renderPanel(STALE)
    const rates = screen.getByRole('region', { name: 'Cotações aplicadas' })
    expect(rates).toHaveTextContent('em 05/11/2026')
    expect(rates).toHaveTextContent('usada 34 dias depois da cotação')
    expect(within(rates).getByText('Desatualizada')).toBeInTheDocument()
  })

  it('asks to update the rate once, with a link to the exchange-rate screen', () => {
    renderPanel(STALE)
    const block = screen.getByRole('region', { name: 'Recomendação indisponível' })
    const link = within(block).getByRole('link', { name: 'Atualizar o câmbio' })
    expect(link).toHaveAttribute('href', '/exchange-rates')
    // The instruction lives in the link; the reason only states the facts.
    expect(block.textContent?.match(/atualize/gi) ?? []).toHaveLength(0)
    expect(block.textContent?.match(/atualizar o câmbio/gi) ?? []).toHaveLength(1)
  })

  it('is not an application error', () => {
    renderPanel(STALE)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })
})
