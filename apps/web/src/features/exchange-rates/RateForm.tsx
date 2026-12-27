import { useEffect, useRef, useState, type FormEvent } from 'react'
import DateField from '../../components/DateField'
import FormActions from '../../components/FormActions'
import FormField from '../../components/FormField'
import Stat from '../../components/Stat'
import { Button } from '../../components/ui/button'
import { FieldError } from '../../components/ui/field'
import { Input } from '../../components/ui/input'
import { NativeSelect, NativeSelectOption } from '../../components/ui/native-select'
import { currencyOptions, isCurrencyCode, type CurrencyCode } from '../../lib/money'
import { formatDate } from '../../lib/format'
import { todayIso } from '../../lib/month'
import { describeRateFailure, type RateField } from './messages'
import { formatRate, pairLabel, parseRateInput } from './rate'
import type { ExchangeRate, ExchangeRateCreateRequest } from './types'

interface RateFormProps {
  /** The rate being edited; null for a new one. */
  editing: ExchangeRate | null
  /** Currencies a NEW rate starts with (the pair the list was filtered to). */
  defaults?: { from?: CurrencyCode; to?: CurrencyCode }
  busy: boolean
  /** What the last attempt to save was refused with, if anything. */
  submitError: unknown
  onSubmit: (values: ExchangeRateCreateRequest) => void
  onCancel: () => void
  /** Closes the form and reloads the list: the way out of "outdated" or "gone". */
  onReload: () => void
}

type Touched = Record<RateField, boolean>

const UNTOUCHED: Touched = { from: false, to: false, rateDate: false, rate: false }
const ALL_TOUCHED: Touched = { from: true, to: true, rateDate: true, rate: true }

/**
 * Create (pair, date, rate) or edit (rate only) one exchange rate.
 *
 * <p>Local checks only say what is missing or unreadable, and only after the
 * person has left the field or tried to save. Every business rule (same
 * currency, future date, duplicate, range) is the API's: its answer is mapped
 * to a pt-BR sentence next to the field it concerns, and clears as soon as that
 * field is edited. The rate stays text from keyboard to request.
 */
export default function RateForm({
  editing,
  defaults,
  busy,
  submitError,
  onSubmit,
  onCancel,
  onReload,
}: RateFormProps) {
  const formRef = useRef<HTMLFormElement>(null)
  const [from, setFrom] = useState<CurrencyCode | ''>(editing?.from ?? defaults?.from ?? '')
  const [to, setTo] = useState<CurrencyCode | ''>(editing?.to ?? defaults?.to ?? '')
  // The ISO day, and what is written: an unreadable text has no day.
  const [date, setDate] = useState({ iso: editing?.rateDate ?? '', text: editing?.rateDate ?? '' })
  const rateDate = date.iso
  const [rateText, setRateText] = useState(editing ? formatRate(editing.rate) : '')
  const [touched, setTouched] = useState<Touched>(UNTOUCHED)
  const [attempt, setAttempt] = useState(0)
  // The refusal the person has already reacted to by editing its field.
  const [dismissedFor, setDismissedFor] = useState<unknown>(null)

  const failure = submitError && dismissedFor !== submitError ? describeRateFailure(submitError) : null

  const parsedRate = parseRateInput(rateText)
  const local: Record<RateField, string | undefined> = {
    from: from ? undefined : 'Escolha a moeda de origem.',
    to: to ? undefined : 'Escolha a moeda de destino.',
    rateDate: rateDate
      ? undefined
      : date.text.trim()
        ? 'Use uma data válida, como 09/12/2026.'
        : 'Informe a data da cotação.',
    rate: !rateText.trim()
      ? 'Informe a taxa.'
      : parsedRate === null
        ? 'Digite a taxa como número com vírgula ou ponto, por exemplo 5,4321.'
        : undefined,
  }
  const fields: RateField[] = editing ? ['rate'] : ['from', 'to', 'rateDate', 'rate']

  function errorFor(field: RateField): string | undefined {
    if (touched[field] && local[field]) {
      return local[field]
    }
    return failure?.field === field ? failure.message : undefined
  }

  /**
   * A refusal clears once the person edits what it was about. The pair and the
   * date are one identity (a duplicate or a same-currency refusal can be fixed
   * through any of the three), the rate stands alone. "Outdated" stays until the
   * list is reloaded: editing the rate does not make the version current.
   */
  function edited(field: RateField) {
    if (!failure || failure.reload) {
      return
    }
    const identity = ['from', 'to', 'rateDate']
    const concerned =
      field === 'rate'
        ? failure.field === 'rate'
        : identity.includes(failure.field) || failure.field === 'form'
    if (concerned) {
      setDismissedFor(submitError)
    }
  }

  function touch(field: RateField) {
    setTouched((current) => ({ ...current, [field]: true }))
  }

  // After a refused save the first field to fix takes the focus, so a keyboard
  // or screen-reader user lands on the problem instead of hunting for it.
  useEffect(() => {
    formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus()
  }, [attempt, submitError])

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (busy) {
      return
    }
    setTouched(ALL_TOUCHED)
    setAttempt((count) => count + 1)
    if (fields.some((field) => local[field]) || parsedRate === null) {
      return
    }
    onSubmit({
      from: (editing?.from ?? from) as CurrencyCode,
      to: (editing?.to ?? to) as CurrencyCode,
      rateDate: editing?.rateDate ?? rateDate,
      rate: parsedRate,
    })
  }

  const rateHint =
    from && to
      ? `1 ${from} vale a taxa em ${to}. Use vírgula ou ponto nos decimais.`
      : 'Quantas unidades da moeda de destino vale 1 unidade da moeda de origem.'

  return (
    <form ref={formRef} onSubmit={handleSubmit} noValidate className="form-grid">
      {editing ? (
        // The kit's summary panel: what cannot change.
        <dl className="grid grid-cols-2 gap-4 rounded-xl border border-border bg-muted/50 p-4">
          <Stat label="Par">{pairLabel(editing.from, editing.to)}</Stat>
          <Stat label="Data">{formatDate(editing.rateDate)}</Stat>
        </dl>
      ) : (
        <>
          <div className="form-columns">
            <FormField label="Moeda de origem" error={errorFor('from')}>
              <NativeSelect
                className="w-full"
                value={from}
                onChange={(event) => {
                  const value = event.target.value
                  setFrom(isCurrencyCode(value) ? value : '')
                  edited('from')
                }}
                onBlur={() => touch('from')}
              >
                <NativeSelectOption value="">Escolha a moeda</NativeSelectOption>
                {currencyOptions.map((option) => (
                  <NativeSelectOption key={option.code} value={option.code}>
                    {option.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </FormField>
            <FormField label="Moeda de destino" error={errorFor('to')}>
              <NativeSelect
                className="w-full"
                value={to}
                onChange={(event) => {
                  const value = event.target.value
                  setTo(isCurrencyCode(value) ? value : '')
                  edited('to')
                }}
                onBlur={() => touch('to')}
              >
                <NativeSelectOption value="">Escolha a moeda</NativeSelectOption>
                {currencyOptions.map((option) => (
                  <NativeSelectOption key={option.code} value={option.code}>
                    {option.label}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </FormField>
          </div>
          <FormField label="Data da cotação" error={errorFor('rateDate')}>
            <DateField
              value={rateDate}
              max={todayIso()}
              onChange={(iso, text) => {
                setDate({ iso, text })
                edited('rateDate')
              }}
              onBlur={() => touch('rateDate')}
            />
          </FormField>
        </>
      )}

      <FormField label="Taxa" hint={rateHint} error={errorFor('rate')}>
        <Input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={rateText}
          onChange={(event) => {
            setRateText(event.target.value)
            edited('rate')
          }}
          onBlur={() => touch('rate')}
        />
      </FormField>

      {failure?.field === 'form' && (
        <div className="flex flex-col items-start gap-2">
          <FieldError>{failure.message}</FieldError>
          {failure.reload && (
            <Button type="button" variant="outline" onClick={onReload}>
              Recarregar cotações
            </Button>
          )}
        </div>
      )}

      <FormActions
        busy={busy}
        submitLabel={editing ? 'Salvar alteração' : 'Registrar cotação'}
        onCancel={onCancel}
      />
    </form>
  )
}
