import { useState, type FormEvent } from 'react'
import { AlertCircle, Check } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { formatDate } from '../../lib/format'
import { ApiError } from '../../lib/api'
import { useChangePassword, useCurrentUser, useUpdateProfile } from '../auth/api'
import PasswordInput from '../auth/PasswordInput'
import './profile.css'

interface PasswordErrors {
  currentPassword?: string
  newPassword?: string
  confirmNewPassword?: string
}

/** First letter of the first and last words: "ana exemplo" becomes "AE". */
function monogram(displayName: string): string {
  const words = displayName.trim().split(/\s+/).filter(Boolean)
  const letters = [words[0], words.length > 1 ? words[words.length - 1] : undefined]
    .map((word) => (word ? Array.from(word)[0] : ''))
    .join('')
  return letters.toLocaleUpperCase('pt-BR') || '?'
}

export default function ProfilePage() {
  const currentUser = useCurrentUser()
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

  const user = currentUser.data
  if (!user) {
    return null // RequireAuth guarantees presence; hydration handled upstream.
  }

  const nameValue = displayName ?? user.displayName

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
    if (newPassword.length < 8 || newPassword.length > 72) {
      next.newPassword = 'A nova senha deve ter entre 8 e 72 caracteres.'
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

  // The wrong current password belongs under "Senha atual"; any other server
  // failure has no field and stays a form-level message.
  const currentPasswordRejected =
    changePassword.error instanceof ApiError &&
    changePassword.error.code === 'CURRENT_PASSWORD_INVALID'
  const currentPasswordError =
    passwordErrors.currentPassword ?? (currentPasswordRejected ? 'Senha atual incorreta.' : undefined)
  const passwordServerError =
    changePassword.error && !currentPasswordRejected ? errorMessage(changePassword.error) : null

  const showNameSaved = nameSaved && !updateProfile.error
  const hasPasswordError = Object.values(passwordErrors).some(Boolean)
  const showPasswordSaved = passwordSaved && !hasPasswordError && !changePassword.error

  return (
    <>
      <PageHeader
        title="Perfil"
        description="Sua identidade no Finora e a segurança da conta."
      />

      <div className="profile-body">
        <section className="profile-hero enter" aria-label="Identidade">
          <span className="profile-avatar" aria-hidden="true">
            {monogram(user.displayName)}
          </span>
          <div className="profile-identity">
            <p className="t-headline profile-name">{user.displayName}</p>
            <dl className="profile-facts">
              <div className="profile-fact">
                <dt>E-mail</dt>
                <dd>{user.email}</dd>
              </div>
              <div className="profile-fact">
                <dt>Membro desde</dt>
                <dd>{formatDate(user.createdAt.slice(0, 10))}</dd>
              </div>
            </dl>
          </div>
        </section>

        <section className="profile-section">
          <div className="profile-section-head">
            <h2>Nome de exibição</h2>
            <p className="profile-note">É como o Finora se dirige a você dentro do app.</p>
          </div>
          <form onSubmit={handleNameSubmit} noValidate className="form-grid profile-form">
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
              <button type="submit" className="btn btn-primary" disabled={updateProfile.isPending}>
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

        <section className="profile-section">
          <div className="profile-section-head">
            <h2>Alterar senha</h2>
            <p className="profile-note">
              Ao alterar a senha, suas outras sessões ativas são encerradas — apenas esta
              permanece conectada.
            </p>
          </div>
          <form onSubmit={handlePasswordSubmit} noValidate className="form-grid profile-form">
            <FormField label="Senha atual" error={currentPasswordError}>
              <PasswordInput
                autoComplete="current-password"
                subject="senha atual"
                value={currentPassword}
                onChange={(value) => {
                  setCurrentPassword(value)
                  clearPasswordError('currentPassword')
                }}
              />
            </FormField>
            {/* The hint gives way to the error (no dangling aria-describedby). */}
            <FormField
              label="Nova senha"
              error={passwordErrors.newPassword}
              hint={passwordErrors.newPassword ? undefined : 'Entre 8 e 72 caracteres.'}
            >
              <PasswordInput
                autoComplete="new-password"
                subject="nova senha"
                value={newPassword}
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
      </div>
    </>
  )
}
