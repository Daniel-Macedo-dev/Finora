import { useEffect, useRef, useState, type FormEvent } from 'react'
import { AlertCircle, AlertTriangle, ShieldCheck } from 'lucide-react'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { ApiError } from '../../lib/api'
import { useGenerateRecoveryCode } from '../auth/api'
import { useHoldCodeStep } from '../auth/codeStepHold'
import { serverFieldErrors } from '../auth/fieldErrors'
import PasswordInput from '../auth/PasswordInput'
import RecoveryCodeStep from '../auth/RecoveryCodeStep'

/**
 * The record's leaf for the recovery code: whether there is one, and the way to
 * create or replace it. Creating it takes the current password, asked for only
 * once the person has said they want a code.
 */
export default function RecoveryCodeSection({ hasCode }: { hasCode: boolean }) {
  const [asking, setAsking] = useState(false)
  const [password, setPassword] = useState('')
  const [blankError, setBlankError] = useState<string | undefined>()
  const [code, setCode] = useState<string | null>(null)

  const triggerRef = useRef<HTMLButtonElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  /** Set when the form or the code closes by the person's own choice. */
  const returnFocus = useRef(false)

  const generate = useGenerateRecoveryCode((next) => {
    setCode(next)
    setAsking(false)
    setPassword('')
  })

  // Open from the moment it is asked for: the old code may already be gone.
  useHoldCodeStep(generate.isPending || code !== null)

  useEffect(() => {
    if (asking) {
      formRef.current?.querySelector('input')?.focus()
    } else if (!code && returnFocus.current) {
      returnFocus.current = false
      triggerRef.current?.focus()
    }
  }, [asking, code])

  function cancel() {
    returnFocus.current = true
    setAsking(false)
    setPassword('')
    setBlankError(undefined)
    generate.reset()
  }

  function conclude() {
    returnFocus.current = true
    setCode(null)
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    // The button stays focusable while sending, so the refusal is made here.
    if (generate.isPending) return
    if (!password.trim()) {
      setBlankError('Informe a senha atual.')
      generate.reset()
      return
    }
    setBlankError(undefined)
    generate.mutate({ currentPassword: password })
  }

  const passwordRejected =
    generate.error instanceof ApiError && generate.error.code === 'CURRENT_PASSWORD_INVALID'
  const rejected = serverFieldErrors(generate.error, ['currentPassword'])
  const passwordError =
    blankError ?? (passwordRejected ? 'Senha atual incorreta.' : rejected?.currentPassword)
  const sectionError =
    generate.error && !passwordRejected && !rejected ? errorMessage(generate.error) : null

  return (
    <section className="profile-section" aria-labelledby="profile-recovery-title">
      <div className="profile-section-head">
        <h2 id="profile-recovery-title">Código de recuperação</h2>
        <p className="profile-note">É com ele que você cria uma nova senha se esquecer a atual.</p>
      </div>

      {code ? (
        <div className="profile-recovery-step">
          <h3>Guarde seu código de recuperação</h3>
          <RecoveryCodeStep code={code} actionLabel="Concluir" onContinue={conclude} />
        </div>
      ) : (
        <>
          <dl className="profile-recovery-status">
            <dt>Situação</dt>
            <dd data-active={hasCode}>
              {hasCode ? (
                <ShieldCheck size={18} aria-hidden="true" />
              ) : (
                <AlertTriangle size={18} aria-hidden="true" />
              )}
              <span>
                {hasCode
                  ? 'Você tem um código de recuperação ativo.'
                  : 'Você não tem um código de recuperação. Se esquecer a senha, perderá o acesso a esta conta.'}
              </span>
            </dd>
          </dl>

          {asking ? (
            <form ref={formRef} onSubmit={handleSubmit} noValidate className="profile-form">
              <FormField
                label="Senha atual para gerar o código"
                error={passwordError}
                hint={hasCode && !passwordError ? 'O código anterior deixa de valer.' : undefined}
              >
                <PasswordInput
                  autoComplete="current-password"
                  subject="senha para gerar o código"
                  value={password}
                  readOnly={generate.isPending}
                  onChange={(value) => {
                    setPassword(value)
                    setBlankError(undefined)
                    if (generate.error) {
                      generate.reset()
                    }
                  }}
                />
              </FormField>
              {sectionError && (
                <div role="alert" className="profile-error">
                  <AlertCircle size={18} aria-hidden="true" />
                  <span>{sectionError}</span>
                </div>
              )}
              <div className="profile-actions">
                <button
                  type="submit"
                  className="btn btn-secondary"
                  aria-disabled={generate.isPending || undefined}
                >
                  {generate.isPending ? 'Gerando…' : 'Confirmar'}
                </button>
                <button
                  type="button"
                  className="btn btn-ghost profile-cancel"
                  disabled={generate.isPending}
                  onClick={cancel}
                >
                  Cancelar
                </button>
              </div>
            </form>
          ) : (
            <div className="profile-actions">
              <button
                ref={triggerRef}
                type="button"
                className="btn btn-secondary"
                onClick={() => setAsking(true)}
              >
                {hasCode ? 'Gerar novo código' : 'Gerar código'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  )
}
