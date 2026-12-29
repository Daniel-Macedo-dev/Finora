import { useId, type ReactElement, cloneElement } from 'react'
import { cn } from 'cn'
import { FieldDescription, FieldError, FieldLabel } from './ui/field'
import { inputClasses } from './ui/input'
import { nativeSelectClasses } from './ui/native-select'
import { textareaClasses } from './ui/textarea'

/** The kit's look for a native control, under its tag, with the kit's own slot. */
const KIT_CONTROLS: Record<string, { slot: string; classes: string }> = {
  input: { slot: 'input', classes: inputClasses },
  select: { slot: 'native-select', classes: nativeSelectClasses },
  textarea: { slot: 'textarea', classes: textareaClasses },
}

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
 * utilities would win over them. The reset reaches this element alone.
 *
 * A native control whose only class is its own (`<input className="input">`,
 * and so for `select` and `textarea`) also gets the classes of the kit control.
 * With any other class, or as a component, it keeps the look the page gives it.
 */
export default function FormField({ label, error, hint, children }: FormFieldProps) {
  const id = useId()
  const errorId = `${id}-error`
  const hintId = `${id}-hint`
  const describedBy =
    [error ? errorId : null, hint ? hintId : null].filter(Boolean).join(' ') || undefined

  const tag = typeof children.type === 'string' ? children.type : undefined
  const kit = tag && children.props.className === tag ? KIT_CONTROLS[tag] : undefined

  const control = cloneElement(children, {
    id,
    'aria-invalid': error ? true : undefined,
    'aria-describedby': describedBy,
    ...(kit && { className: cn(tag, kit.classes), 'data-slot': kit.slot }),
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
