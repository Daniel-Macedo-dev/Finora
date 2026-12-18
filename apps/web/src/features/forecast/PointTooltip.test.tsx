import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { screen } from '../../test/screen'
import PointTooltip from './PointTooltip'
import type { ChartPoint } from './PointTooltip'

const EVENT: ChartPoint = {
  t: Date.UTC(2026, 7, 1),
  date: '2026-08-01',
  balance: 4500,
  kind: 'event',
  description: 'Salário',
  amount: 3000,
}

describe('PointTooltip', () => {
  it('writes an explicit plus sign before a positive amount, so colour is not the only signal', () => {
    render(<PointTooltip active point={EVENT} currency="BRL" />)
    const amount = screen.getByText('R$ 3.000,00').closest('p')!
    expect(amount).toHaveTextContent(/^\+\s*R\$\s*3\.000,00$/)
  })

  it('keeps the minus sign of an outflow and adds no plus', () => {
    render(<PointTooltip active point={{ ...EVENT, description: 'Aluguel', amount: -2800 }} currency="BRL" />)
    const amount = screen.getByText('-R$ 2.800,00').closest('p')!
    expect(amount).toHaveTextContent(/^-R\$\s*2\.800,00$/)
    expect(amount).not.toHaveTextContent('+')
  })

  it('shows the amount in the currency of its chart', () => {
    render(<PointTooltip active point={EVENT} currency="USD" />)
    expect(screen.getByText('US$ 3.000,00').closest('p')).toHaveTextContent(/^\+\s*US\$/)
  })

  it('has no amount line for the first and last points of the horizon', () => {
    const open: ChartPoint = { t: EVENT.t, date: '2026-07-14', balance: 1500, kind: 'open' }
    render(<PointTooltip active point={open} currency="BRL" />)
    expect(screen.getByText('Início do horizonte')).toBeInTheDocument()
    expect(screen.getByText(/Saldo:/)).toHaveTextContent(/R\$\s*1\.500,00/)
    expect(screen.queryByText(/\+/)).not.toBeInTheDocument()
  })

  it('renders nothing while the pointer is away', () => {
    const { container } = render(<PointTooltip active={false} point={EVENT} currency="BRL" />)
    expect(container).toBeEmptyDOMElement()
  })
})
