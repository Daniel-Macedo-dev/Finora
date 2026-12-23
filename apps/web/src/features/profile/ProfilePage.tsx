import { useState, type FormEvent } from 'react'
import { AlertCircle, Check, ChevronLeft } from 'lucide-react'
import { useOutletContext } from 'react-router-dom'
import type { ShellOutletContext } from '../../components/AppShell'
import PageHeader from '../../components/PageHeader'
import FormField from '../../components/FormField'
import { initialsOf } from './initials'
import { localIsoDate, timeAsMember } from './tenure'
import { errorMessage } from '../../components/states'
import { formatDate } from '../../lib/format'
import { ApiError } from '../../lib/api'
import { useChangePassword, useCurrentUser, useUpdateProfile } from '../auth/api'
import PasswordInput from '../auth/PasswordInput'
import { serverFieldErrors } from '../auth/fieldErrors'
import { passwordBytesError } from '../auth/passwordBytes'
import type { AuthUser } from '../auth/types'
import RecoveryCodeSection from './RecoveryCodeSection'
import './profile.css'

interface PasswordErrors {
  currentPassword?: string
  newPassword?: string
  confirmNewPassword?: string
}

/**
 * The "selo": the initials on the same stone disc as the sidebar chip, inside a
 * thin ink ring and a dial of calibrated ticks. Decorative: the name is printed
 * beside it.
 */
function Seal({ initials }: { initials: string }) {
  return (
    <span className="profile-seal" aria-hidden="true">
      <svg viewBox="0 0 96 96" focusable="false">
        <circle className="profile-seal-dial" cx="48" cy="48" r="44" pathLength="60" />
        <circle className="profile-seal-rim" cx="48" cy="48" r="37" />
        <circle className="profile-seal-disc" cx="48" cy="48" r="33" />
      </svg>
      <span className="profile-seal-initials">{initials}</span>
    </span>
  )
}

export default function ProfilePage() {
  const user = useCurrentUser().data
  if (!user) {
    return null // RequireAuth guarantees presence; hydration handled upstream.
  }
  // Everything typed, pending or shown here belongs to one account: if another
  // one takes over the screen, it starts from nothing.
  return <AccountRecord key={user.id} user={user} />
}

function AccountRecord({ user }: { user: AuthUser }) {
  const shell = useOutletContext<ShellOutletContext | null>()
  const updateProfile = useUpdateProfile()
  const changePassword = useChangePassword()

  const [displayName, setDisplayName] = useState<string | null>(null)
  const [nameSaved, setNameSaved] = useState(false)

  const [nameError, setNameError] = useState<string | undefined>()

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmNewPassword, setConfirmNewPassword] = useState('')
  const [passwordErrors, setPasswordErrors] = useState<PasswordErrors>({})
  const [passwordSaved, setPasswordSaved] = useState(false)

  const nameValue = displayName ?? user.displayName
  const [mailbox, ...domain] = user.username.split('@')

  /**
   * Editing any password field ends the previous attempt: its own field error,
   * the server message (wherever it is shown) and the success line all go.
   */
  function clearPasswordError(field: keyof PasswordErrors) {
    setPasswordErrors((current) => ({ ...current, [field]: undefined }))
    setPasswordSaved(false)
    if (changePassword.error) {
      changePassword.reset()
    }
  }

  function handleNameSubmit(event: FormEvent) {
    event.preventDefault()
    setNameSaved(false)
    if (!nameValue.trim()) {
      setNameError('Informe um nome de exibição.')
      updateProfile.reset()
      return
    }
    setNameError(undefined)
    updateProfile.mutate(
      { displayName: nameValue.trim() },
      { onSuccess: () => setNameSaved(true) },
    )
  }

  function handlePasswordSubmit(event: FormEvent) {
    event.preventDefault()
    setPasswordSaved(false)
    const next: PasswordErrors = {}
    if (!currentPassword) {
      next.currentPassword = 'Informe a senha atual.'
    }
    const bytesError = passwordBytesError(newPassword)
    if (newPassword.length < 8 || newPassword.length > 72) {
      next.newPassword = 'A nova senha deve ter entre 8 e 72 caracteres.'
    } else if (bytesError) {
      next.newPassword = bytesError
    } else if (confirmNewPassword !== newPassword) {
      next.confirmNewPassword = 'A confirmação não coincide com a nova senha.'
    }
    setPasswordErrors(next)
    if (Object.keys(next).length > 0) {
      // The previous attempt's server message must not sit beside these.
      changePassword.reset()
      return
    }
    changePassword.mutate(
      { currentPassword, newPassword },
      {
        onSuccess: () => {
          setPasswordSaved(true)
          setCurrentPassword('')
          setNewPassword('')
          setConfirmNewPassword('')
        },
      },
    )
  }

  // The wrong current password belongs under "Senha atual" and a refused new one
  // under "Nova senha"; any other server failure has no field and stays a
  // form-level message.
  const currentPasswordRejected =
    changePassword.error instanceof ApiError &&
    changePassword.error.code === 'CURRENT_PASSWORD_INVALID'
  const currentPasswordError =
    passwordErrors.currentPassword ?? (currentPasswordRejected ? 'Senha atual incorreta.' : undefined)
  const rejected = serverFieldErrors(changePassword.error, ['newPassword'])
  const newPasswordError = passwordErrors.newPassword ?? rejected?.newPassword
  const passwordServerError =
    changePassword.error && !currentPasswordRejected && !rejected
      ? errorMessage(changePassword.error)
      : null

  const showNameSaved = nameSaved && !updateProfile.error
  const hasPasswordError = Object.values(passwordErrors).some(Boolean)
  const showPasswordSaved = passwordSaved && !hasPasswordError && !changePassword.error

  return (
    <div className="profile-page">
      {shell?.openMore && (
        <button type="button" className="btn btn-ghost profile-back" aria-haspopup="dialog" onClick={shell.openMore}>
          <ChevronLeft size={18} strokeWidth={1.75} aria-hidden="true" />
          Mais
        </button>
      )}
      <PageHeader
        title="Minha conta"
        description="Quem você é no Finora e como sua conta é protegida."
      />

      <div className="profile-record">
      <section className="profile-holder" aria-label="Identidade">
        <Seal initials={initialsOf(user.displayName.trim() || user.username)} />
        <div className="profile-identity">
          <p className="profile-name">{user.displayName}</p>
          {/* A username that is an old address breaks before the "@", not in the
              middle of a word. */}
          <p className="profile-username" title={user.username}>
            <span className="visually-hidden">Usuário: </span>
            {mailbox}
            <wbr />
            {domain.length > 0 && `@${domain.join('@')}`}
          </p>
        </div>
        <dl className="profile-facts">
          <div>
            <dt>Membro desde</dt>
            <dd>{formatDate(localIsoDate(user.createdAt))}</dd>
          </div>
          <div>
            <dt>Tempo no Finora</dt>
            <dd>{timeAsMember(user.createdAt, new Date())}</dd>
          </div>
        </dl>
      </section>

      <div className="profile-leaves">
      <section className="profile-section" aria-labelledby="profile-name-title">
        <div className="profile-section-head">
          <h2 id="profile-name-title">Como chamamos você</h2>
          <p className="profile-note">É como o Finora se dirige a você dentro do app.</p>
        </div>
        <form onSubmit={handleNameSubmit} noValidate className="profile-form profile-name-form">
          <FormField label="Nome de exibição" error={nameError}>
            <input
              className="input"
              maxLength={100}
              autoComplete="name"
              value={nameValue}
              onChange={(event) => {
                setDisplayName(event.target.value)
                setNameError(undefined)
                setNameSaved(false)
                if (updateProfile.error) {
                  updateProfile.reset()
                }
              }}
            />
          </FormField>
          {updateProfile.error != null && (
            <div role="alert" className="profile-error">
              <AlertCircle size={18} aria-hidden="true" />
              <span>{errorMessage(updateProfile.error)}</span>
            </div>
          )}
          <div className="profile-actions">
            {/* Secondary: the page has one primary action, the password change. */}
            <button type="submit" className="btn btn-secondary" disabled={updateProfile.isPending}>
              {updateProfile.isPending ? 'Salvando…' : 'Salvar nome'}
            </button>
            <div role="status" className="profile-status">
              {showNameSaved && (
                <span className="profile-saved">
                  <Check size={18} aria-hidden="true" />
                  <span>Nome atualizado.</span>
                </span>
              )}
            </div>
          </div>
        </form>
      </section>

      <section className="profile-section" aria-labelledby="profile-password-title">
        <div className="profile-section-head">
          <h2 id="profile-password-title">Alterar senha</h2>
          <p className="profile-note">
            Ao alterar a senha, suas outras sessões ativas são encerradas — apenas esta
            permanece conectada.
          </p>
        </div>
        <form onSubmit={handlePasswordSubmit} noValidate className="profile-form">
          <FormField label="Senha atual" error={currentPasswordError}>
            <PasswordInput
              autoComplete="current-password"
              subject="senha atual"
              value={currentPassword}
              // Locked while sending: an answer only ever speaks of what was sent.
              readOnly={changePassword.isPending}
              onChange={(value) => {
                setCurrentPassword(value)
                clearPasswordError('currentPassword')
              }}
            />
          </FormField>
          {/* The hint gives way to the error (no dangling aria-describedby). */}
          <FormField
            label="Nova senha"
            error={newPasswordError}
            hint={newPasswordError ? undefined : 'Entre 8 e 72 caracteres.'}
          >
            <PasswordInput
              autoComplete="new-password"
              subject="nova senha"
              value={newPassword}
              readOnly={changePassword.isPending}
              onChange={(value) => {
                setNewPassword(value)
                clearPasswordError('newPassword')
              }}
            />
          </FormField>
          <FormField label="Confirmar nova senha" error={passwordErrors.confirmNewPassword}>
            <PasswordInput
              autoComplete="new-password"
              subject="confirmação da nova senha"
              value={confirmNewPassword}
              readOnly={changePassword.isPending}
              onChange={(value) => {
                setConfirmNewPassword(value)
                clearPasswordError('confirmNewPassword')
              }}
            />
          </FormField>
          {passwordServerError && (
            <div role="alert" className="profile-error">
              <AlertCircle size={18} aria-hidden="true" />
              <span>{passwordServerError}</span>
            </div>
          )}
          <div className="profile-actions">
            <button type="submit" className="btn btn-primary" disabled={changePassword.isPending}>
              {changePassword.isPending ? 'Alterando…' : 'Alterar senha'}
            </button>
            <div role="status" className="profile-status">
              {showPasswordSaved && (
                <span className="profile-saved">
                  <Check size={18} aria-hidden="true" />
                  <span>Senha alterada com sucesso.</span>
                </span>
              )}
            </div>
          </div>
        </form>
      </section>

      <RecoveryCodeSection hasCode={user.hasRecoveryCode} />
      </div>
      </div>
    </div>
  )
}
