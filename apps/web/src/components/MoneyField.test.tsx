import { createRef, useState, type ComponentProps } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../lib/money'
import FormField from './FormField'
import MoneyField from './MoneyField'

type FieldProps = ComponentProps<typeof MoneyField>

function Harness({
  currency = 'BRL',
  initial = '',
  onChange,
  ...props
}: Partial<Omit<FieldProps, 'value' | 'onChange'>> & {
  initial?: string
  onChange?: FieldProps['onChange']
}) {
  const [value, setValue] = useState(initial)
  return (
    <FormField label="Valor">
      <MoneyField
        {...props}
        currency={currency as CurrencyCode}
        value={value}
        onChange={(text) => {
          setValue(text)
          onChange?.(text)
        }}
      />
    </FormField>
  )
}

const field = () => screen.getByLabelText<HTMLInputElement>('Valor')
/** What is written in the field's box, ahead of the typed text. */
const addon = () => field().parentElement!.querySelector('[data-slot="input-group-addon"]')!

describe('MoneyField', () => {
  it('mostra o símbolo da moeda e guarda o texto digitado, nunca um número', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<Harness onChange={onChange} />)

    expect(addon()).toHaveTextContent('R$')
    expect(addon()).toHaveAttribute('aria-hidden', 'true')
    expect(field()).toHaveAttribute('inputmode', 'decimal')
    expect(field()).toHaveAttribute('placeholder', '0,00')
    expect(field()).toHaveAttribute('autocomplete', 'off')
    expect(field().closest('[data-kit]')).toContainElement(addon() as HTMLElement)

    await user.type(field(), '1.234,5')
    expect(field()).toHaveValue('1.234,5')
    expect(onChange).toHaveBeenLastCalledWith('1.234,5')
  })

  it('sem centavos: teclado numérico e "0"', () => {
    render(<Harness currency="JPY" />)

    expect(addon()).toHaveTextContent('JP¥')
    expect(field()).toHaveAttribute('inputmode', 'numeric')
    expect(field()).toHaveAttribute('placeholder', '0')
  })

  it.each([
    ['plus', '+'],
    ['minus', '−'],
  ] as const)('o sinal %s aparece com o primeiro dígito, não antes', async (sign, mark) => {
    const user = userEvent.setup()
    render(<Harness sign={sign} />)

    expect(addon()).not.toHaveTextContent(mark)
    await user.type(field(), '5')
    expect(addon().textContent).toBe(`${mark}R$`)
    expect(field()).toHaveValue('5')
  })

  it('sem sinal pedido, não desenha nenhum', () => {
    render(<Harness initial="5,00" />)

    expect(addon().textContent).toBe('R$')
  })

  it('leva id, obrigatório, desligado, nome, estado de erro e ref ao campo', () => {
    const ref = createRef<HTMLInputElement>()
    render(
      <MoneyField
        id="quanto"
        currency="BRL"
        value=""
        onChange={() => {}}
        aria-label="Valor"
        aria-invalid
        aria-describedby="motivo"
        required
        disabled
        inputRef={ref}
      />,
    )

    expect(field()).toHaveAttribute('id', 'quanto')
    expect(field()).toBeRequired()
    expect(field()).toBeDisabled()
    expect(field()).toHaveAttribute('aria-invalid', 'true')
    expect(field()).toHaveAttribute('aria-describedby', 'motivo')
    expect(ref.current).toBe(field())
  })

  it('cabe no FormField: o rótulo nomeia o campo e o erro o descreve', () => {
    render(
      <FormField label="Valor alvo" error="Informe um valor alvo maior que zero.">
        <MoneyField currency="BRL" value="" onChange={() => {}} />
      </FormField>,
    )

    const input = screen.getByLabelText('Valor alvo')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Informe um valor alvo maior que zero.')
  })
})
