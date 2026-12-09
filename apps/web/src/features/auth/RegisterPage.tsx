import { useState, type FormEvent } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { AlertCircle } from 'lucide-react'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { ApiError } from '../../lib/api'
import AuthShell from './AuthShell'
import PasswordInput from './PasswordInput'
import { useCurrentUser, useRegister } from './api'

interface FieldErrors {
  displayName?: string
  email?: string
  password?: string
  confirmPassword?: string
}

interface EmailInputProps {
  value: string
  onChange: (value: string) => void
  /** The server says this e-mail already has an account. */
  duplicate: boolean
  /** Injected by FormField. */
  id?: string
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

/**
 * E-mail control for the register form. Besides the plain input it owns the
 * "already registered" message, which needs a real link to /login and so
 * cannot be the plain-text error of `FormField`: the message sits right under
 * the field, and the input points at it with aria-invalid / aria-describedby.
 */
function EmailInput({
  value,
  onChange,
  duplicate,
  id,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
}: EmailInputProps) {
  const duplicateId = id ? `${id}-duplicate` : undefined
  const describedBy = [duplicate ? duplicateId : null, ariaDescribedBy].filter(Boolean).join(' ')
  return (
    <>
      <input
        id={id}
        className="input"
        type="email"
        autoComplete="email"
        maxLength={255}
        value={value}
        aria-invalid={ariaInvalid || duplicate ? true : undefined}
        aria-describedby={describedBy || undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {duplicate && (
        <span id={duplicateId} className="field-error" role="alert">
          Este e-mail já possui uma conta. Tente <Link to="/login">entrar</Link>.
        </span>
      )}
    </>
  )
}

export default function RegisterPage() {
  const [displayName, setDisplayName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})

  const currentUser = useCurrentUser()
  const register = useRegister()

  if (currentUser.data) {
    return <Navigate to="/dashboard" replace />
  }

  /** Editing any field clears its own error and the previous server message. */
  function clearError(field: keyof FieldErrors) {
    setErrors((current) => ({ ...current, [field]: undefined }))
    if (register.error) {
      register.reset()
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    const next: FieldErrors = {}
    if (!displayName.trim()) {
      next.displayName = 'Informe seu nome.'
    }
    if (!email.trim() || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim())) {
      next.email = 'Informe um e-mail válido.'
    }
    if (password.length < 8 || password.length > 72) {
      next.password = 'A senha deve ter entre 8 e 72 caracteres.'
    }
    if (confirmPassword !== password) {
      next.confirmPassword = 'As senhas não coincidem.'
    }
    setErrors(next)
    if (Object.keys(next).length > 0) {
      // A server message from the previous attempt must not sit beside the
      // field messages of this one.
      register.reset()
      return
    }
    register.mutate({ displayName: displayName.trim(), email: email.trim(), password })
  }

  const duplicateEmail =
    register.error instanceof ApiError && register.error.code === 'EMAIL_ALREADY_REGISTERED'
  const serverError = register.error && !duplicateEmail ? errorMessage(register.error) : null

  return (
    <AuthShell
      title="Criar conta"
      subtitle="Comece a organizar suas finanças e planejar compras com segurança."
      compact
    >
        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          <FormField label="Nome" error={errors.displayName}>
            <input
              className="input"
              autoComplete="name"
              maxLength={100}
              value={displayName}
              onChange={(event) => {
                setDisplayName(event.target.value)
                clearError('displayName')
              }}
            />
          </FormField>
          <FormField label="E-mail" error={errors.email}>
            <EmailInput
              value={email}
              duplicate={duplicateEmail && !errors.email}
              onChange={(value) => {
                setEmail(value)
                clearError('email')
              }}
            />
          </FormField>
          {/* The hint gives way to the error: FormField would still list the
              hint's id in aria-describedby while not rendering it. */}
          <FormField
            label="Senha"
            error={errors.password}
            hint={errors.password ? undefined : 'Entre 8 e 72 caracteres.'}
          >
            <PasswordInput
              autoComplete="new-password"
              value={password}
              onChange={(value) => {
                setPassword(value)
                clearError('password')
              }}
            />
          </FormField>
          <FormField label="Confirmar senha" error={errors.confirmPassword}>
            <PasswordInput
              autoComplete="new-password"
              subject="confirmação da senha"
              value={confirmPassword}
              onChange={(value) => {
                setConfirmPassword(value)
                clearError('confirmPassword')
              }}
            />
          </FormField>

          {serverError && (
            <div className="auth-error" role="alert">
              <AlertCircle size={18} aria-hidden="true" />
              <span>{serverError}</span>
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={register.isPending}>
            {register.isPending ? 'Criando conta…' : 'Criar conta'}
          </button>
        </form>

        <p className="auth-switch">
          Já tem conta? <Link to="/login">Entrar</Link>
        </p>
    </AuthShell>
  )
}
