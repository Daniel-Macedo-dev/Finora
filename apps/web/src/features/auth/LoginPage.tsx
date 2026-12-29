import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { AlertCircle, Info } from 'lucide-react'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { Alert, AlertTitle } from '../../components/ui/alert'
import { Button } from '../../components/ui/button'
import { ApiError } from '../../lib/api'
import { desktopBridge } from '../../lib/desktop'
import AuthShell from './AuthShell'
import PasswordInput from './PasswordInput'
import { BUSY } from '../../components/buttonClasses'
import { serverFieldErrors } from './fieldErrors'
import { useCurrentUser, useLogin } from './api'

interface LocationState {
  from?: string
  sessionExpired?: boolean
}

interface FieldErrors {
  username?: string
  password?: string
}

export default function LoginPage() {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})

  const location = useLocation()
  const state = (location.state ?? {}) as LocationState
  const currentUser = useCurrentUser()
  const login = useLogin()
  const bridge = desktopBridge()

  // Already authenticated (e.g. direct visit to /login): go straight in.
  if (currentUser.data) {
    return <Navigate to={safeReturnPath(state.from)} replace />
  }

  function safeReturnPath(from: string | undefined): string {
    return from && from.startsWith('/') && !from.startsWith('//') ? from : '/dashboard'
  }

  /** Editing a field retires the previous attempt's server message. */
  function clearServerError() {
    if (login.error) {
      login.reset()
    }
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    // The button stays focusable while sending, so the refusal is made here.
    if (login.isPending) return
    const next: FieldErrors = {}
    if (!username.trim()) {
      next.username = 'Informe seu usuário.'
    }
    if (!password) {
      next.password = 'Informe sua senha.'
    }
    setErrors(next)
    if (next.username || next.password) {
      login.reset()
      return
    }
    login.mutate({ username: username.trim(), password })
  }

  const rejected = serverFieldErrors(login.error, ['username', 'password'])
  const serverError =
    login.error instanceof ApiError && login.error.status === 401
      ? 'Usuário ou senha inválidos.'
      : login.error && !rejected
        ? errorMessage(login.error)
        : null

  return (
    <AuthShell title="Entrar no Finora" subtitle="Acesse suas contas, cartões e metas.">
        {state.sessionExpired && (
          <Alert role="status" className="text-(--info)" data-kit="">
            <Info aria-hidden="true" />
            <AlertTitle>Sua sessão expirou. Entre novamente para continuar.</AlertTitle>
          </Alert>
        )}

        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          <FormField label="Usuário" error={errors.username ?? rejected?.username}>
            {/* No maxLength: an older account's username can be as long as an e-mail. */}
            <input
              className="input"
              type="text"
              autoComplete="username"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              value={username}
              // Locked while sending: an answer only ever speaks of what was sent.
              readOnly={login.isPending}
              onChange={(event) => {
                setUsername(event.target.value)
                setErrors((current) => ({ ...current, username: undefined }))
                clearServerError()
              }}
            />
          </FormField>
          <FormField label="Senha" error={errors.password ?? rejected?.password}>
            <PasswordInput
              autoComplete="current-password"
              value={password}
              readOnly={login.isPending}
              onChange={(value) => {
                setPassword(value)
                setErrors((current) => ({ ...current, password: undefined }))
                clearServerError()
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
            aria-disabled={login.isPending || undefined}
            data-kit=""
          >
            {login.isPending ? 'Entrando…' : 'Entrar'}
          </Button>
        </form>

        <div className="auth-links">
          <p className="auth-switch">
            <Link to="/forgot-password">Esqueci minha senha</Link>
          </p>
          <p className="auth-switch">
            Ainda não tem conta? <Link to="/register">Criar conta</Link>
          </p>
          {bridge && (
            <p className="auth-switch">
              {/* A button that reads as a link: it opens the app's own dialog and goes nowhere. */}
              <button type="button" onClick={() => bridge.requestRestore()}>
                Restaurar cópia de segurança
              </button>
            </p>
          )}
        </div>
    </AuthShell>
  )
}
