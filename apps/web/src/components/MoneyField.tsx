import type { Ref } from 'react'
import { currencyFractionDigits, formatMoneyParts, isBlankAmount, type CurrencyCode } from '../lib/money'
import { InputGroup, InputGroupAddon, InputGroupInput, InputGroupText } from './ui/input-group'

interface MoneyFieldProps {
  currency: CurrencyCode
  /** What is typed, never a number: the form reads it with `readMoneyInput`. */
  value: string
  onChange: (text: string) => void
  /** Money coming in or going out, drawn ahead of the symbol. */
  sign?: 'plus' | 'minus'
  id?: string
  required?: boolean
  disabled?: boolean
  inputRef?: Ref<HTMLInputElement>
  'aria-label'?: string
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

/** An amount typed with the currency's symbol inside the field. */
export default function MoneyField({ currency, value, onChange, sign, inputRef, ...input }: MoneyFieldProps) {
  const wholeUnits = currencyFractionDigits(currency) === 0
  // The symbol is formatting only: what Intl prints in front of an amount.
  const symbol = formatMoneyParts(0, currency)?.symbol ?? currency

  return (
    <InputGroup data-kit="">
      {/* The sign appears with the first digit, not before: an empty field has
          no sign to show. */}
      <InputGroupAddon aria-hidden="true">
        <InputGroupText className="gap-1 tabular-nums">
          {sign && !isBlankAmount(value) && (
            <span className={sign === 'plus' ? 'text-success' : 'text-foreground'}>
              {sign === 'plus' ? '+' : '−'}
            </span>
          )}
          <span>{symbol}</span>
        </InputGroupText>
      </InputGroupAddon>
      <InputGroupInput
        {...input}
        ref={inputRef}
        className="tabular-nums"
        inputMode={wholeUnits ? 'numeric' : 'decimal'}
        autoComplete="off"
        placeholder={wholeUnits ? '0' : '0,00'}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </InputGroup>
  )
}
