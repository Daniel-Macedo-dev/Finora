import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import Money from './Money'
import MonthPicker from './MonthPicker'
import FormField from './FormField'
import { EmptyState, ErrorState, LoadingCards } from './states'
import { ApiError, NetworkError } from '../lib/api'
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

  it.each([
    [
      'no answer',
      new NetworkError(),
      'O Finora não respondeu. Tente de novo em alguns segundos.',
      null,
    ],
    ['a refusal by the API', new ApiError(422, 'Erro', 'Mês inválido.'), 'Mês inválido.', 'Tente novamente.'],
    ['an unknown error', new Error('boom'), 'Ocorreu um erro inesperado.', 'Tente novamente.'],
  ])('says %s on the kit alert: title, message, hint and one button', (_kind, error, message, hint) => {
    render(<ErrorState error={error} onRetry={() => undefined} />)

    const alert = screen.getByRole('alert')
    expect(alert).toHaveAttribute('data-slot', 'alert')
    expect(alert).toHaveClass('state-box', 'state-error', 'text-destructive')
    expect(within(alert).getByRole('heading', { level: 2 })).toHaveTextContent('Não foi possível carregar os dados')
    expect(alert.querySelector('[data-slot="alert-description"]')).toHaveTextContent(message)
    expect(alert.querySelector('.state-hint')?.textContent ?? null).toBe(hint)
    expect(alert.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(within(alert).getAllByRole('button')).toHaveLength(1)
    expect(within(alert).getByRole('button', { name: 'Tentar novamente' })).toHaveAttribute('data-slot', 'button')
  })

  it('has no button when there is nothing to try again', () => {
    render(<ErrorState error={new Error('boom')} />)

    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('EmptyState', () => {
  it('is the kit empty state: a live title, and no drawing', () => {
    render(<EmptyState title="Nada ainda" />)

    const state = screen.getByRole('status')
    expect(state).toHaveClass('state-box', 'state-empty')
    expect(state.querySelector('svg')).toBeNull()
    expect(screen.getByRole('heading', { level: 2, name: 'Nada ainda' })).toHaveClass('text-sm', 'font-medium')
    expect(state.querySelector('[data-slot="empty-description"]')).toBeNull()
    expect(state.querySelector('.state-action')).toBeNull()
  })

  // Page sheets set these on the empty state; a utility would beat them.
  it('leaves padding, edge, corner and surface to the sheet', () => {
    render(<EmptyState title="Nada ainda" />)

    const owned = [...screen.getByRole('status').classList].filter((name) =>
      /^(p[xytblr]?-|border|rounded|bg-)/.test(name),
    )
    expect(owned).toEqual([])
  })

  it('keeps old content in the action outside the kit reset', () => {
    render(
      <EmptyState
        title="Nada ainda"
        description="Comece por aqui."
        action={
          <button type="button" className="btn btn-primary">
            Criar
          </button>
        }
      />,
    )

    const state = screen.getByRole('status')
    expect(state).toHaveAttribute('data-kit', 'self')
    expect(screen.getByText('Comece por aqui.')).toHaveAttribute('data-kit', 'self')
    // Pages find the action from the title: the two share the state as parent.
    expect(screen.getByRole('heading', { name: 'Nada ainda' }).parentElement).toBe(state)
    const button = screen.getByRole('button', { name: 'Criar' })
    expect(button.closest('[data-kit]')).toBe(state)
    expect(button.closest('.state-action')).not.toBeNull()
  })
})

describe('LoadingCards', () => {
  const skeletons = () => [...screen.getByRole('status').querySelectorAll('[data-slot="skeleton"]')]

  // Three of each by default: one block, or three lines, per item.
  it.each([
    ['cards', 3],
    ['rows', 9],
    ['stat', 9],
    ['table', 10],
  ] as const)('draws the %s shape with the kit skeleton and says it is loading', (variant, blocks) => {
    render(<LoadingCards variant={variant} />)

    const state = screen.getByRole('status')
    expect(state).toHaveClass(`loading-${variant}`)
    expect(state).toHaveAttribute('aria-live', 'polite')
    expect(state).toHaveTextContent('Carregando…')
    expect(skeletons()).toHaveLength(blocks)
    for (const block of skeletons()) expect(block).toHaveClass('skeleton')
  })

  // 40px and the 1px rule under it: the height of a kit list row.
  it('shapes a loading row as a kit row', () => {
    // Two rows: the last one gives up its rule, so the first is the one to read.
    render(<LoadingCards variant="rows" count={2} />)

    const row = screen.getByRole('status').querySelector('.loading-row')
    expect(row).toHaveClass('min-h-10', 'border-b', 'p-2')
    // The one 24px line that, with the padding and the rule, makes the 41px.
    expect(row?.querySelector('.loading-row-text')).toHaveClass('h-6')
  })

  it('keeps the height a page asks of a block', () => {
    render(<LoadingCards count={1} height={56} />)

    expect(skeletons()[0]).toHaveStyle({ height: '56px' })
  })
})
