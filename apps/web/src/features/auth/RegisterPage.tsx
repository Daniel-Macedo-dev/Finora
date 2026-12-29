import { useRef, useState, type FormEvent } from 'react'
import { Link, Navigate, useNavigate } from 'react-router-dom'
import { AlertCircle } from 'lucide-react'
import FormField from '../../components/FormField'
import { useStayWhileHeld } from '../../components/dialogBusy'
import { errorMessage } from '../../components/states'
import { Alert, AlertTitle } from '../../components/ui/alert'
import { Button } from '../../components/ui/button'
import { ApiError } from '../../lib/api'
import AuthShell from './AuthShell'
import PasswordInput from './PasswordInput'
import RecoveryCodeStep from './RecoveryCodeStep'
import { BUSY } from '../../components/buttonClasses'
import { serverFieldErrors } from './fieldErrors'
import { passwordBytesError } from './passwordBytes'
import { useCurrentUser, useRegister } from './api'

interface FieldErrors {
  displayName?: string
  username?: string
  password?: string
  confirmPassword?: string
}

/** The sign-up rule, checked on what the account will be called: trimmed, lower case. */
const USERNAME_RULE = /^[a-z0-9._-]{3,32}$/
const USERNAME_ERROR =
  'O usuário deve ter de 3 a 32 caracteres: letras sem acento, números, ponto, hífen ou sublinhado.'
const USERNAME_HINT =
  'De 3 a 32 caracteres: letras sem acento, números, ponto, hífen ou sublinhado.'

interface UsernameInputProps {
  value: string
  onChange: (value: string) => void
  readOnly: boolean
  /** The server says this username already has an account. */
  duplicate: boolean
  /** Injected by FormField. */
  id?: string
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

/**
 * Username control for the register form. Besides the plain input it owns the
 * "already exists" message, which needs a real link to /login and so cannot be
 * the plain-text error of `FormField`: the message sits right under the field,
 * and the input points at it with aria-invalid / aria-describedby.
 */
function UsernameInput({
  value,
  onChange,
  readOnly,
  duplicate,
  id,
  'aria-invalid': ariaInvalid,
  'aria-describedby': ariaDescribedBy,
}: UsernameInputProps) {
  const duplicateId = id ? `${id}-duplicate` : undefined
  const describedBy = [duplicate ? duplicateId : null, ariaDescribedBy].filter(Boolean).join(' ')
  return (
    <>
      {/* No maxLength: what is typed is never cut, the rule is checked on submit. */}
      <input
        id={id}
        className="input"
        type="text"
        autoComplete="username"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        value={value}
        readOnly={readOnly}
        aria-invalid={ariaInvalid || duplicate ? true : undefined}
        aria-describedby={describedBy || undefined}
        onChange={(event) => onChange(event.target.value)}
      />
      {duplicate && (
        <span id={duplicateId} className="field-error" role="alert">
          Este usuário já existe. Tente <Link to="/login">entrar</Link>.
        </span>
      )}
    </>
  )
}

export default function RegisterPage() {
  const [displayName, setDisplayName] = useState('')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [recoveryCode, setRecoveryCode] = useState<string | null>(null)

  const navigate = useNavigate()
  const currentUser = useCurrentUser()
  const register = useRegister((code) => {
    setRecoveryCode(code)
    // The form is done with: its passwords are not kept.
    setPassword('')
    setConfirmPassword('')
  })

  // The answer brings a code shown only once, and only this page receives it.
  const wayOut = useRef<HTMLParagraphElement>(null)
  useStayWhileHeld(register.isPending, wayOut)

  // Signing up opens the session, but the person leaves this page only after
  // keeping the code.
  if (currentUser.data && !recoveryCode && !register.isPending) {
    return <Navigate to="/dashboard" replace />
  }

  if (recoveryCode) {
    return (
      <AuthShell title="Guarde seu código de recuperação" subtitle="Sua conta foi criada." compact>
        <RecoveryCodeStep
          code={recoveryCode}
          actionLabel="Continuar para a visão geral"
          onContinue={() => navigate('/dashboard', { replace: true })}
        />
      </AuthShell>
    )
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
    // The button stays focusable while sending, so the refusal is made here.
    if (register.isPending) return
    const next: FieldErrors = {}
    if (!displayName.trim()) {
      next.displayName = 'Informe seu nome.'
    }
    if (!USERNAME_RULE.test(username.trim().toLowerCase())) {
      next.username = USERNAME_ERROR
    }
    const passwordRefusal =
      password.length < 8 || password.length > 72
        ? 'A senha deve ter entre 8 e 72 caracteres.'
        : passwordBytesError(password)
    if (passwordRefusal) {
      next.password = passwordRefusal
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
    register.mutate({ displayName: displayName.trim(), username: username.trim(), password })
  }

  const duplicateUsername =
    register.error instanceof ApiError && register.error.code === 'USERNAME_ALREADY_TAKEN'
  const rejected = serverFieldErrors(register.error, ['displayName', 'username', 'password'])
  const serverError =
    register.error && !duplicateUsername && !rejected ? errorMessage(register.error) : null
  const usernameError = errors.username ?? rejected?.username
  const passwordError = errors.password ?? rejected?.password

  return (
    <AuthShell
      title="Criar conta"
      subtitle="Comece a organizar suas finanças e planejar compras com segurança."
      compact
    >
        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          <FormField label="Nome" error={errors.displayName ?? rejected?.displayName}>
            <input
              className="input"
              autoComplete="name"
              maxLength={100}
              value={displayName}
              // Locked while sending: an answer only ever speaks of what was sent.
              readOnly={register.isPending}
              onChange={(event) => {
                setDisplayName(event.target.value)
                clearError('displayName')
              }}
            />
          </FormField>
          {/* The hint gives way to the error: FormField would still list the
              hint's id in aria-describedby while not rendering it. */}
          <FormField
            label="Usuário"
            error={usernameError}
            hint={usernameError || duplicateUsername ? undefined : USERNAME_HINT}
          >
            <UsernameInput
              value={username}
              readOnly={register.isPending}
              duplicate={duplicateUsername && !errors.username}
              onChange={(value) => {
                setUsername(value)
                clearError('username')
              }}
            />
          </FormField>
          <FormField
            label="Senha"
            error={passwordError}
            hint={passwordError ? undefined : 'Entre 8 e 72 caracteres.'}
          >
            <PasswordInput
              autoComplete="new-password"
              value={password}
              readOnly={register.isPending}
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
              readOnly={register.isPending}
              onChange={(value) => {
                setConfirmPassword(value)
                clearError('confirmPassword')
              }}
            />
          </FormField>

          {serverError && (
            <Alert variant="destructive" className="animate-in fade-in-0" data-kit="">
              <AlertCircle aria-hidden="true" />
              <AlertTitle>{serverError}</AlertTitle>
            </Alert>
          )}

          <Button
            type="submit"
            className={`mt-1 w-full ${BUSY}`}
            aria-disabled={register.isPending || undefined}
            data-kit=""
          >
            {register.isPending ? 'Criando conta…' : 'Criar conta'}
          </Button>
        </form>

        <p ref={wayOut} className="auth-switch">
          Já tem conta?{' '}
          <Link to="/login" aria-disabled={register.isPending || undefined}>
            Entrar
          </Link>
        </p>
    </AuthShell>
  )
}
