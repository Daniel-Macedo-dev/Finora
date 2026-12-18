import { useId, useState } from 'react'
import {
  DATE_TEXT_ERRORS,
  DATE_TEXT_PLACEHOLDERS,
  formatDateText,
  parseDateText,
  type DateTextKind,
} from './date-text'

interface DateTextInputProps {
  kind: DateTextKind
  /** ISO value (`yyyy-MM-dd` or `yyyy-MM`), or '' for an empty field. */
  value: string
  /** The ISO value of what was typed; '' while the field is empty or not yet a real date. */
  onChange: (iso: string) => void
  id?: string
  className?: string
  required?: boolean
  'aria-label'?: string
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

/**
 * A date or month field that always reads and writes pt-BR, whatever the
 * browser's own locale is. A text typed that is not a real date reports ''
 * (no value) and, once the person leaves the field, says how to write it.
 */
export default function DateTextInput({
  kind,
  value,
  onChange,
  className = 'input',
  'aria-invalid': ariaInvalid,
  'aria-describedby': describedBy,
  ...rest
}: DateTextInputProps) {
  const errorId = useId()
  // `null` means the field shows the formatted `value`; a string is what is
  // being typed, which may not be a real date yet.
  const [draft, setDraft] = useState<string | null>(null)
  const [committed, setCommitted] = useState(false)

  const text = draft ?? formatDateText(kind, value)
  const unreadable = draft !== null && draft.trim() !== '' && parseDateText(kind, draft) === null
  const showError = unreadable && committed
  const described = [showError ? errorId : null, describedBy].filter(Boolean).join(' ')

  return (
    <>
      <input
        {...rest}
        className={className}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        maxLength={10}
        placeholder={DATE_TEXT_PLACEHOLDERS[kind]}
        value={text}
        aria-invalid={showError || ariaInvalid ? true : undefined}
        aria-describedby={described || undefined}
        onChange={(event) => {
          const raw = event.target.value
          setDraft(raw)
          setCommitted(false)
          onChange(raw.trim() === '' ? '' : (parseDateText(kind, raw) ?? ''))
        }}
        onBlur={() => {
          if (draft === null) {
            return
          }
          if (unreadable) {
            setCommitted(true)
          } else {
            setDraft(null)
          }
        }}
      />
      {showError && (
        <span id={errorId} className="field-error" role="alert">
          {DATE_TEXT_ERRORS[kind]}
        </span>
      )}
    </>
  )
}
