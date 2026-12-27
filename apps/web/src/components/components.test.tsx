import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Money from './Money'
import MonthPicker from './MonthPicker'
import FormField from './FormField'
import { ErrorState } from './states'
import { ApiError } from '../lib/api'
import { formatMonth } from '../lib/format'
import { formatMoney } from '../lib/money'
import { currentMonth } from '../lib/month'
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

  it('wraps the sign and the currency symbol in one prefix span', () => {
    const { container } = render(<Money value={-14.9} currency="BRL" />)
    const prefix = container.querySelector('.money-prefix')!
    expect(prefix).toContainElement(container.querySelector('.money-sign') as HTMLElement)
    expect(prefix).toContainElement(container.querySelector('.money-sym') as HTMLElement)
    expect(prefix.textContent).toBe('-R$\u00a0')
    // The integer and the cents stay outside the prefix.
    expect(prefix).not.toContainElement(container.querySelector('.money-int') as HTMLElement)
    expect(prefix).not.toContainElement(container.querySelector('.money-dec') as HTMLElement)
  })

  // The tiers change the typography only: the printed text is the same string.
  describe.each([
    ['inline', undefined],
    ['display', 'hero'],
  ] as const)('in the %s tier', (tier, variant) => {
    it.each([
      ['a negative BRL amount', -1234.5, 'BRL', '-R$ 1.234,50'],
      ['a positive EUR amount', 10, 'EUR', '€ 10,00'],
      ['a zero JPY amount', 0, 'JPY', 'JP¥ 0'],
    ] as const)('prints %s exactly as formatMoney does', (_name, value, currency, printed) => {
      const { container } = render(<Money value={value} currency={currency} variant={variant} />)
      const amount = container.querySelector('[data-money]')!
      expect(amount).toHaveAttribute('data-tier', tier)
      expect(amount.textContent).toBe(formatMoney(value, currency))
      expect(amount.textContent?.replace(/\s+/g, ' ')).toBe(printed)
      // Tabular figures and the one-line rule come from the .money class.
      expect(amount).toHaveClass('money')
    })
  })

  it('shows a dash for a forced tone with no value, and still carries the tone', () => {
    const { container } = render(<Money value={null} currency="BRL" tone="negative" />)
    const amount = container.querySelector('[data-money]')!
    expect(amount).toHaveTextContent('—')
    expect(amount).toHaveAttribute('data-tone', 'negative')
    expect(amount.querySelector('.money-prefix')).toBeNull()
  })

  it('prints a plus before a positive amount inside the prefix', () => {
    const { container } = render(<Money value={20} currency="BRL" plus />)
    expect(container.querySelector('.money-prefix')!.textContent).toBe('+R$\u00a0')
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

  it('keeps the focus on the month name after "Mês atual" leaves, never on an arrow', async () => {
    const user = userEvent.setup()
    function Stateful() {
      const [month, setMonth] = useState('2020-01')
      return <MonthPicker month={month} onChange={setMonth} />
    }
    render(<Stateful />)

    screen.getByRole('button', { name: 'Mês atual' }).focus()
    await user.keyboard('{Enter}')

    expect(screen.queryByRole('button', { name: 'Mês atual' })).not.toBeInTheDocument()
    const word = formatMonth(currentMonth())
    const name = screen.getByText(word.charAt(0).toUpperCase() + word.slice(1))
    expect(name).toHaveFocus()
    // Focusable by script only: Tab goes from one arrow to the other.
    expect(name).toHaveAttribute('tabindex', '-1')
    screen.getByRole('button', { name: 'Mês anterior' }).focus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Próximo mês' })).toHaveFocus()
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
