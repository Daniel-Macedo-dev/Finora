import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Money from './Money'
import MonthPicker from './MonthPicker'
import FormField from './FormField'
import { ErrorState } from './states'
import { ApiError } from '../lib/api'
import { money } from '../test/money'

describe('Money', () => {
  it('shows formatted currency with sign coloring', () => {
    render(<Money value={-150.5} currency="BRL" signed />)
    const element = screen.getByText(money('-R$ 150,50'))
    expect(element).toHaveAttribute('data-tone', 'negative')
    expect(element).toHaveAttribute('data-currency', 'BRL')
  })

  it('splits an amount into sign, symbol, integer and cents without changing what it prints', () => {
    const { container } = render(<Money value={-1234.5} currency="BRL" signed />)
    expect(container.querySelector('.money-sign')).toHaveTextContent('-')
    expect(container.querySelector('.money-sym')).toHaveTextContent('R$')
    expect(container.querySelector('.money-int')).toHaveTextContent('1.234')
    expect(container.querySelector('.money-dec')).toHaveTextContent(',50')
    expect(screen.getByText(money('-R$ 1.234,50'))).toBeInTheDocument()
  })

  it('writes an explicit plus before a positive amount and tints it as positive', () => {
    render(<Money value={20} currency="BRL" signed plus />)
    const element = screen.getByText(money('+R$ 20,00'))
    expect(element).toHaveAttribute('data-tone', 'positive')
  })

  it('renders a dash for unavailable values', () => {
    render(<Money value={null} currency="BRL" />)
    expect(screen.getByText('—')).toBeInTheDocument()
  })

  it('renders a USD amount with its own symbol, never as reais', () => {
    const { container } = render(<Money value={1234.5} currency="USD" />)
    const text = container.textContent ?? ''
    expect(text).toMatch(/US\$|\$/)
    expect(text).not.toContain('R$')
    expect(text).toContain('1.234,50')
  })

  it('renders a JPY amount without decimal places', () => {
    const { container } = render(<Money value={1500} currency="JPY" />)
    const text = container.textContent ?? ''
    expect(text).toContain('1.500')
    expect(text).not.toContain(',00')
  })
})

describe('MonthPicker', () => {
  it('navigates to the previous and next month', async () => {
    const user = userEvent.setup()
    const onChange = vi.fn()
    render(<MonthPicker month="2026-07" onChange={onChange} />)

    await user.click(screen.getByRole('button', { name: 'Mês anterior' }))
    expect(onChange).toHaveBeenCalledWith('2026-06')

    await user.click(screen.getByRole('button', { name: 'Próximo mês' }))
    expect(onChange).toHaveBeenCalledWith('2026-08')
  })

  it('shows the readable month label', () => {
    render(<MonthPicker month="2026-07" onChange={() => {}} />)
    expect(screen.getByText('Julho de 2026')).toBeInTheDocument()
  })
})

describe('FormField', () => {
  it('associates label and error message with the control', () => {
    render(
      <FormField label="Valor" error="Informe um valor maior que zero.">
        <input className="input" />
      </FormField>,
    )
    const input = screen.getByLabelText('Valor')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    const error = screen.getByRole('alert')
    expect(error).toHaveTextContent('Informe um valor maior que zero.')
    expect(input.getAttribute('aria-describedby')).toBe(error.id)
  })
})

describe('ErrorState', () => {
  it('shows the API error message and retries', async () => {
    const user = userEvent.setup()
    const onRetry = vi.fn()
    render(
      <ErrorState
        error={new ApiError(500, 'Erro', 'Falha temporária no servidor.')}
        onRetry={onRetry}
      />,
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Falha temporária no servidor.')
    await user.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })
})
