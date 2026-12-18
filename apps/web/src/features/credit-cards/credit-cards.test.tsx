import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { amount } from '../../test/money'
import { previewInstallments } from './allocation'
import CardUtilization from './CardUtilization'
import InstallmentPreview from './InstallmentPreview'
import InvoiceStatusBadge from './InvoiceStatusBadge'

describe('previewInstallments', () => {
  it('splits cents deterministically with the remainder on the last installments', () => {
    expect(previewInstallments(100, 3, 'BRL')).toEqual([33.33, 33.33, 33.34])
    expect(previewInstallments(100.01, 3, 'BRL')).toEqual([33.33, 33.34, 33.34])
  })

  it('sums exactly to the total for many shapes', () => {
    for (const [total, count] of [
      [1200, 12],
      [999.99, 7],
      [0.05, 5],
      [123456.78, 48],
    ] as const) {
      const parts = previewInstallments(total, count, 'BRL')!
      expect(parts).toHaveLength(count)
      const cents = parts.reduce((sum, part) => sum + Math.round(part * 100), 0)
      expect(cents).toBe(Math.round(total * 100))
    }
  })

  it('rejects impossible splits', () => {
    expect(previewInstallments(0, 1, 'BRL')).toBeNull()
    expect(previewInstallments(0.01, 2, 'BRL')).toBeNull()
    expect(previewInstallments(10, 0, 'BRL')).toBeNull()
  })

  it('keeps the cent split for two-decimal currencies', () => {
    expect(previewInstallments(100, 3, 'BRL')).toEqual([33.33, 33.33, 33.34])
    expect(previewInstallments(100, 3, 'USD')).toEqual([33.33, 33.33, 33.34])
    expect(previewInstallments(0.01, 2, 'BRL')).toBeNull()
  })

  it('splits JPY in whole yen with the remainder on the last installments', () => {
    expect(previewInstallments(1000, 3, 'JPY')).toEqual([333, 333, 334])
    expect(previewInstallments(1001, 3, 'JPY')).toEqual([333, 334, 334])
    expect(previewInstallments(100, 100, 'JPY')).toEqual(Array(100).fill(1))
  })

  it('rejects a JPY total below one yen per installment', () => {
    expect(previewInstallments(99, 100, 'JPY')).toBeNull()
    expect(previewInstallments(0, 1, 'JPY')).toBeNull()
  })
})

describe('InstallmentPreview', () => {
  it('shows the uniform split as a single line', () => {
    render(<InstallmentPreview total={1200} count={12} currency="BRL" />)
    expect(screen.getByText(/12× de/)).toBeInTheDocument()
    expect(screen.getByText('R$ 100,00')).toBeInTheDocument()
  })

  it('lists uneven installments individually', () => {
    render(<InstallmentPreview total={100} count={3} currency="BRL" />)
    expect(screen.getAllByText('R$ 33,33')).toHaveLength(2)
    expect(screen.getByText('R$ 33,34')).toBeInTheDocument()
  })

  it('lists JPY installments in whole yen', () => {
    render(<InstallmentPreview total={1000} count={3} currency="JPY" />)
    expect(screen.getAllByText(/333(?![\d,.])/)).toHaveLength(2)
    expect(screen.getByText(/334(?![\d,.])/)).toBeInTheDocument()
    expect(screen.queryByText(/333[,.]/)).not.toBeInTheDocument()
  })

  it('renders nothing without a valid amount', () => {
    const { container } = render(<InstallmentPreview total={null} count={3} currency="BRL" />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('InvoiceStatusBadge', () => {
  it('labels every status in pt-BR, never color alone', () => {
    render(<InvoiceStatusBadge status="OVERDUE" />)
    expect(screen.getByText('Vencida')).toBeInTheDocument()
  })

  it('marks a paid invoice as positive', () => {
    render(<InvoiceStatusBadge status="PAID" />)
    expect(screen.getByText('Paga')).toHaveClass('badge-positive')
  })
})

describe('CardUtilization', () => {
  it('exposes utilization through the progressbar role', () => {
    render(
      <CardUtilization
        currency="BRL"
        limit={{
          currency: 'BRL',
          creditLimit: 1000,
          usedLimit: 850,
          availableLimit: 150,
          utilizationPercent: 85,
        }}
      />,
    )
    const meter = screen.getByRole('progressbar', { name: 'Utilização do limite' })
    expect(meter).toHaveAttribute('aria-valuenow', '85')
    expect(screen.getByText(amount(/^R\$\s150,00$/))).toBeInTheDocument()
  })
})
