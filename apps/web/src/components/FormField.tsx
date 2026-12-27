import { useId, type ReactElement, cloneElement } from 'react'
import { FieldDescription, FieldError, FieldLabel } from './ui/field'

interface FormFieldProps {
  label: string
  error?: string
  hint?: string
  children: ReactElement<Record<string, unknown>>
}

/**
 * Wires label, hint and validation message to the wrapped control with the
 * correct id / aria-describedby / aria-invalid associations.
 *
 * The root is not the kit's `Field`: the page sheets lay fields out through
 * `.field` (the profile puts the label in a column of its own), and the kit's
 * utilities would win over them. The reset reaches this element alone, so the
 * control keeps the look the page gives it.
 */
export default function FormField({ label, error, hint, children }: FormFieldProps) {
  const id = useId()
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  const describedBy =
    [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined

  const control = cloneElement(children, {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
  })

  return (
    <div className="field" data-kit="self">
      <FieldLabel htmlFor={id} className="text-foreground">
        {label}
      </FieldLabel>
      {control}
      {hint && !error && (
        <FieldDescription id={hintId} className="field-hint">
          {hint}
        </FieldDescription>
      )}
      {error && (
        <FieldError id={errorId} className="field-error">
          {error}
        </FieldError>
      )}
    </div>
  )
}
