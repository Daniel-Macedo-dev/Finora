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
import { useCurrentUser, useRecover } from './api'

interface FieldErrors {
  username?: string
  recoveryCode?: string
  newPassword?: string
  confirmNewPassword?: string
}

function recoveryErrorMessage(error: unknown): string {
  if (!(error instanceof ApiError)) {
    // No answer came back: the password may or may not have changed.
    return 'Não foi possível confirmar a redefinição. Tente entrar com a nova senha.'
  }
  return error.status === 401 ? 'Usuário ou código de recuperação inválidos.' : errorMessage(error)
}

export default function ForgotPasswordPage() {
  const [username, setUsername] = useState('')
  const [recoveryCode, setRecoveryCode] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmNewPassword, setConfirmNewPassword] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})
  const [newCode, setNewCode] = useState<string | null>(null)

  const navigate = useNavigate()
  const currentUser = useCurrentUser()
  const recover = useRecover((code) => {
    setNewCode(code)
    // The form is done with: nothing secret typed into it is kept.
    setRecoveryCode('')
    setNewPassword('')
    setConfirmNewPassword('')
  })

  // The answer brings a code shown only once, and only this page receives it.
  const wayOut = useRef<HTMLParagraphElement>(null)
  useStayWhileHeld(recover.isPending, wayOut)

  if (currentUser.data && !newCode && !recover.isPending) {
    return <Navigate to="/dashboard" replace />
  }

  if (newCode) {
    return (
      <AuthShell
        title="Guarde seu código de recuperação"
        subtitle="Sua senha foi redefinida. O código anterior deixou de valer."
        compact
      >
        <RecoveryCodeStep
          code={newCode}
          actionLabel="Entrar"
          onContinue={() => navigate('/login', { replace: true })}
        />
      </AuthShell>
    )
  }

  /** Editing a field clears its own error and the previous server message. */
  function clearError(field: keyof FieldErrors) {
    setErrors((current) => ({ ...current, [field]: undefined }))
    if (recover.error) {
      recover.reset()
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    // The button stays focusable while sending, so the refusal is made here.
    if (recover.isPending) return
    const next: FieldErrors = {}
    if (!username.trim()) {
      next.username = 'Informe seu usuário.'
    }
    if (!recoveryCode.trim()) {
      next.recoveryCode = 'Informe o código de recuperação.'
    }
    const bytesError = passwordBytesError(newPassword)
    if (newPassword.length < 8 || newPassword.length > 72) {
      next.newPassword = 'A nova senha deve ter entre 8 e 72 caracteres.'
    } else if (bytesError) {
      next.newPassword = bytesError
    } else if (confirmNewPassword !== newPassword) {
      next.confirmNewPassword = 'A confirmação não coincide com a nova senha.'
    }
    setErrors(next)
    if (Object.keys(next).length > 0) {
      recover.reset()
      return
    }
    // The code goes as typed: the API normalizes it and limits its raw length.
    recover.mutate({ username: username.trim(), recoveryCode, newPassword })
  }

  const rejected = serverFieldErrors(recover.error, ['username', 'recoveryCode', 'newPassword'])
  const serverError = recover.error && !rejected ? recoveryErrorMessage(recover.error) : null
  const newPasswordError = errors.newPassword ?? rejected?.newPassword

  return (
    <AuthShell
      title="Esqueci minha senha"
      subtitle="Use seu código de recuperação para criar uma nova senha."
      compact
    >
        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          <FormField label="Usuário" error={errors.username ?? rejected?.username}>
            <input
              className="input"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={username}
              // Locked while sending: an answer only ever speaks of what was sent.
              readOnly={recover.isPending}
              onChange={(event) => {
                setUsername(event.target.value)
                clearError('username')
              }}
            />
          </FormField>
          <FormField
            label="Código de recuperação"
            error={errors.recoveryCode ?? rejected?.recoveryCode}
          >
            {/* No maxLength: a pasted code with separators must not be cut. */}
            <input
              className="input"
              type="text"
              autoComplete="off"
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              value={recoveryCode}
              readOnly={recover.isPending}
              onChange={(event) => {
                setRecoveryCode(event.target.value)
                clearError('recoveryCode')
              }}
            />
          </FormField>
          <FormField
            label="Nova senha"
            error={newPasswordError}
            hint={newPasswordError ? undefined : 'Entre 8 e 72 caracteres.'}
          >
            <PasswordInput
              autoComplete="new-password"
              subject="nova senha"
              value={newPassword}
              readOnly={recover.isPending}
              onChange={(value) => {
                setNewPassword(value)
                clearError('newPassword')
              }}
            />
          </FormField>
          <FormField label="Confirmar nova senha" error={errors.confirmNewPassword}>
            <PasswordInput
              autoComplete="new-password"
              subject="confirmação da nova senha"
              value={confirmNewPassword}
              readOnly={recover.isPending}
              onChange={(value) => {
                setConfirmNewPassword(value)
                clearError('confirmNewPassword')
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
            aria-disabled={recover.isPending || undefined}
            data-kit=""
          >
            {recover.isPending ? 'Redefinindo…' : 'Redefinir senha'}
          </Button>
        </form>

        <p className="auth-note">
          Sem o código de recuperação não é possível criar uma nova senha. O Finora funciona só neste
          computador e ninguém consegue recuperar a conta por você.
        </p>

        <p ref={wayOut} className="auth-switch">
          <Link to="/login" aria-disabled={recover.isPending || undefined}>
            Voltar para entrar
          </Link>
        </p>
    </AuthShell>
  )
}
