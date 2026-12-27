import { useId, useState } from 'react'
import DateField from '../../components/DateField'
import { dateTextToIso, type DateTextKind } from '../../lib/dateText'

const DATE_TEXT_ERRORS: Record<DateTextKind, string> = {
  date: 'Use dd/mm/aaaa.',
  month: 'Use mm/aaaa.',
}

interface DateTextInputProps {
  kind: DateTextKind
  /** ISO value (`yyyy-MM-dd` or `yyyy-MM`), or '' for an empty field. */
  value: string
  /** The ISO value of what was typed; '' while the field is empty or not yet a real date. */
  onChange: (iso: string) => void
  id?: string
  required?: boolean
  'aria-label'?: string
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

/**
 * The shared date field with the moment this area says how to write a date:
 * once the person leaves a text that is not one.
 */
export default function DateTextInput({
  value,
  onChange,
  'aria-invalid': ariaInvalid,
  'aria-describedby': describedBy,
  ...rest
}: DateTextInputProps) {
  const errorId = useId()
  const [typed, setTyped] = useState('')
  const [committed, setCommitted] = useState(false)
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    setSeen(value)
    // A value that did not come from what is written replaces it.
    if ((dateTextToIso(typed, rest.kind) ?? '') !== value) setTyped('')
  }

  const showError = committed && typed.trim() !== '' && dateTextToIso(typed, rest.kind) === null
  const described = [showError ? errorId : null, describedBy].filter(Boolean).join(' ')

  return (
    <>
      <DateField
        {...rest}
        value={value}
        aria-invalid={showError || ariaInvalid ? true : undefined}
        aria-describedby={described || undefined}
        onChange={(iso, text) => {
          setTyped(text)
          setCommitted(false)
          onChange(iso)
        }}
        onBlur={() => setCommitted(true)}
      />
      {showError && (
        <span id={errorId} className="field-error" role="alert">
          {DATE_TEXT_ERRORS[rest.kind]}
        </span>
      )}
    </>
  )
}
