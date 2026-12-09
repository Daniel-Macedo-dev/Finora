import { useState, type FormEvent } from 'react'
import { Link, Navigate, useLocation } from 'react-router-dom'
import { AlertCircle, Info } from 'lucide-react'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { ApiError } from '../../lib/api'
import AuthShell from './AuthShell'
import PasswordInput from './PasswordInput'
import { useCurrentUser, useLogin } from './api'

interface LocationState {
  from?: string
  sessionExpired?: boolean
}

interface FieldErrors {
  email?: string
  password?: string
}

export default function LoginPage() {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [errors, setErrors] = useState<FieldErrors>({})

  const location = useLocation()
  const state = (location.state ?? {}) as LocationState
  const currentUser = useCurrentUser()
  const login = useLogin()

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
    const next: FieldErrors = {}
    if (!email.trim()) {
      next.email = 'Informe seu e-mail.'
    }
    if (!password) {
      next.password = 'Informe sua senha.'
    }
    setErrors(next)
    if (next.email || next.password) {
      login.reset()
      return
    }
    login.mutate({ email: email.trim(), password })
  }

  const serverError =
    login.error instanceof ApiError && login.error.status === 401
      ? 'E-mail ou senha inválidos.'
      : login.error
        ? errorMessage(login.error)
        : null

  return (
    <AuthShell title="Entrar no Finora" subtitle="Acesse suas contas, cartões e metas.">
        {state.sessionExpired && (
          <div className="auth-info" role="status">
            <Info size={18} aria-hidden="true" />
            <span>Sua sessão expirou. Entre novamente para continuar.</span>
          </div>
        )}

        <form className="auth-form" onSubmit={handleSubmit} noValidate>
          <FormField label="E-mail" error={errors.email}>
            <input
              className="input"
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => {
                setEmail(event.target.value)
                setErrors((current) => ({ ...current, email: undefined }))
                clearServerError()
              }}
            />
          </FormField>
          <FormField label="Senha" error={errors.password}>
            <PasswordInput
              autoComplete="current-password"
              value={password}
              onChange={(value) => {
                setPassword(value)
                setErrors((current) => ({ ...current, password: undefined }))
                clearServerError()
              }}
            />
          </FormField>

          {serverError && (
            <div className="auth-error" role="alert">
              <AlertCircle size={18} aria-hidden="true" />
              <span>{serverError}</span>
            </div>
          )}

          <button type="submit" className="btn btn-primary" disabled={login.isPending}>
            {login.isPending ? 'Entrando…' : 'Entrar'}
          </button>
        </form>

        <p className="auth-switch">
          Ainda não tem conta? <Link to="/register">Criar conta</Link>
        </p>
    </AuthShell>
  )
}
