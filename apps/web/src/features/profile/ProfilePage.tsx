import { useState, type FormEvent } from 'react'
import { AlertCircle, Check } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import FormField from '../../components/FormField'
import { errorMessage } from '../../components/states'
import { formatDate } from '../../lib/format'
import { ApiError } from '../../lib/api'
import { useChangePassword, useCurrentUser, useUpdateProfile } from '../auth/api'
import './profile.css'

export default function ProfilePage() {
  const currentUser = useCurrentUser()
  const updateProfile = useUpdateProfile()
  const changePassword = useChangePassword()

  const [displayName, setDisplayName] = useState<string | null>(null)
  const [nameSaved, setNameSaved] = useState(false)

  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmNewPassword, setConfirmNewPassword] = useState('')
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [passwordSaved, setPasswordSaved] = useState(false)

  const user = currentUser.data
  if (!user) {
    return null // RequireAuth guarantees presence; hydration handled upstream.
  }

  const nameValue = displayName ?? user.displayName

  function handleNameSubmit(event: FormEvent) {
    event.preventDefault()
    setNameSaved(false)
    if (!nameValue.trim()) {
      return
    }
    updateProfile.mutate(
      { displayName: nameValue.trim() },
      { onSuccess: () => setNameSaved(true) },
    )
  }

  function handlePasswordSubmit(event: FormEvent) {
    event.preventDefault()
    setPasswordSaved(false)
    if (newPassword.length < 8 || newPassword.length > 72) {
      setPasswordError('A nova senha deve ter entre 8 e 72 caracteres.')
      return
    }
    if (confirmNewPassword !== newPassword) {
      setPasswordError('A confirmação não coincide com a nova senha.')
      return
    }
    setPasswordError(null)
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

  const passwordServerError = changePassword.error
    ? changePassword.error instanceof ApiError &&
      changePassword.error.code === 'CURRENT_PASSWORD_INVALID'
      ? 'Senha atual incorreta.'
      : errorMessage(changePassword.error)
    : null

  const initial = Array.from(user.displayName.trim())[0]?.toLocaleUpperCase('pt-BR') ?? '?'
  const showNameSaved = nameSaved && !updateProfile.error
  const showPasswordSaved = passwordSaved && !passwordError && !changePassword.error

  return (
    <>
      <PageHeader
        title="Perfil"
        description="Sua identidade no Finora e a segurança da conta."
      />

      <div className="profile-body">
        <section className="profile-hero enter" aria-label="Identidade">
          <span className="profile-avatar" aria-hidden="true">
            {initial}
          </span>
          <div className="profile-identity">
            <p className="t-headline profile-name">{user.displayName}</p>
            <p className="profile-email">{user.email}</p>
            <p className="profile-since">
              Conta criada em {formatDate(user.createdAt.slice(0, 10))}
            </p>
          </div>
        </section>

        <section className="profile-section">
          <div className="profile-section-head">
            <h2>Nome de exibição</h2>
            <p className="profile-note">É como o Finora se dirige a você dentro do app.</p>
          </div>
          <form onSubmit={handleNameSubmit} noValidate className="form-grid profile-form">
            <FormField label="Nome de exibição">
              <input
                className="input"
                maxLength={100}
                autoComplete="name"
                value={nameValue}
                onChange={(event) => setDisplayName(event.target.value)}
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
            <FormField label="Senha atual">
              <input
                className="input"
                type="password"
                autoComplete="current-password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
              />
            </FormField>
            <FormField label="Nova senha" hint="Entre 8 e 72 caracteres.">
              <input
                className="input"
                type="password"
                autoComplete="new-password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
              />
            </FormField>
            <FormField label="Confirmar nova senha">
              <input
                className="input"
                type="password"
                autoComplete="new-password"
                value={confirmNewPassword}
                onChange={(event) => setConfirmNewPassword(event.target.value)}
              />
            </FormField>
            {(passwordError || passwordServerError) && (
              <div role="alert" className="profile-error">
                <AlertCircle size={18} aria-hidden="true" />
                <span>{passwordError ?? passwordServerError}</span>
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
