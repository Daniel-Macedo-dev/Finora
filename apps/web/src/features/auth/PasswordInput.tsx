import { useState } from 'react'
import { Eye, EyeOff } from 'lucide-react'
import './password-input.css'

interface PasswordInputProps {
  value: string
  onChange: (value: string) => void
  autoComplete: 'current-password' | 'new-password'
  /**
   * What the toggle shows or hides, as the end of its accessible name
   * ("Mostrar senha atual"). One distinct name per field on a page. The name
   * stays constant (APG toggle button); only aria-pressed reports the state.
   */
  subject?: string
  /** While the form is being sent: the value stays, and so does the focus. */
  readOnly?: boolean
  /** Injected by FormField: id, aria-invalid and aria-describedby. */
  id?: string
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

/**
 * Password control with its own show/hide toggle (aria-pressed, 46px target
 * inside the 48px field). Meant to be the single child of `FormField`, which
 * injects the id and aria props; shared by the auth pages and the profile.
 */
export default function PasswordInput({
  value,
  onChange,
  autoComplete,
  subject = 'senha',
  readOnly,
  id,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
}: PasswordInputProps) {
  const [visible, setVisible] = useState(false)

  return (
    <div className="password-field">
      <input
        id={id}
        className="input"
        type={visible ? 'text' : 'password'}
        autoComplete={autoComplete}
        value={value}
        readOnly={readOnly}
        aria-invalid={ariaInvalid}
        aria-describedby={ariaDescribedBy}
        onChange={(event) => onChange(event.target.value)}
      />
      <button
        type="button"
        className="btn btn-ghost btn-icon password-toggle"
        onClick={() => setVisible((current) => !current)}
        aria-label={`Mostrar ${subject}`}
        aria-pressed={visible}
      >
        {visible ? <EyeOff size={20} aria-hidden="true" /> : <Eye size={20} aria-hidden="true" />}
      </button>
    </div>
  )
}
