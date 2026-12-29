import { useId, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { cn } from 'cn'
import { WRAPS } from '../../components/buttonClasses'
import { Badge } from '../../components/ui/badge'
import { Button, buttonVariants } from '../../components/ui/button'
import { FieldLabel } from '../../components/ui/field'
import { Input } from '../../components/ui/input'
import { isDesktopApp } from '../../lib/desktop'
import { useCurrentUser } from '../auth/api'
import { useVault } from '../../offline/VaultProvider'
import VaultDeletionDialog from '../../offline/VaultDeletionDialog'
import { useVaultRemoval } from '../../offline/useVaultRemoval'
import { usePwa } from '../../pwa/PwaProvider'
import { hasLocalCopy } from './hasLocalCopy'
import SettingsDisclosure from './SettingsDisclosure'
import SettingsNotice from './SettingsNotice'

const TONES = {
  positive: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  negative: 'bg-destructive-soft text-destructive',
  info: 'bg-(--info-soft) text-(--info)',
  neutral: 'bg-secondary text-secondary-foreground',
}

/** A short state, in words: the colour only repeats what the text already says. */
function Status({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) {
  return (
    <Badge className={TONES[tone]} data-kit="self">
      {children}
    </Badge>
  )
}

/** One fact: the label in the left column of the grid, its value in the right. */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  )
}

/** Everything about the app and the offline copy except deleting the copy. */
function OfflineStatus() {
  const currentUser = useCurrentUser()
  const vault = useVault()
  const pwa = usePwa()
  const [password, setPassword] = useState('')
  const [confirmation, setConfirmation] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const activationTitleId = useId()

  async function enable(event: FormEvent) {
    event.preventDefault()
    if (!currentUser.data) return
    if (password.length < 12) { setFeedback('Use pelo menos 12 caracteres na senha offline.'); return }
    if (password !== confirmation) { setFeedback('As senhas offline não coincidem.'); return }
    setBusy(true); setFeedback(null)
    try { await vault.enable(currentUser.data, password); setFeedback('Acesso offline ativado neste computador.'); setPassword(''); setConfirmation('') }
    catch (error) { setFeedback(error instanceof Error ? error.message : 'Não foi possível criar a cópia offline.') }
    finally { setBusy(false) }
  }

  async function refresh() {
    if (!currentUser.data || password.length === 0) { setFeedback('Digite a senha offline para atualizar a cópia.'); return }
    setBusy(true); setFeedback(null)
    try {
      const removed = await vault.refresh(currentUser.data, password)
      setFeedback(removed
        ? 'Dados offline atualizados; o que não pôde ser lido de novo foi removido da cópia.'
        : 'Dados offline atualizados.')
      setPassword('')
    }
    catch (error) { setFeedback(error instanceof Error ? error.message : 'Não foi possível atualizar os dados offline.') }
    finally { setBusy(false) }
  }

  const hasVault = hasLocalCopy(vault.state)
  const unlocked = vault.state === 'UNLOCKED_ONLINE' || vault.state === 'UNLOCKED_OFFLINE'
  // The Windows app is already installed, and its offline service is only worth
  // a word when it failed.
  const windowsApp = isDesktopApp()

  return (
    <div className="offline-settings">
      <dl className="offline-facts">
        {!windowsApp && (
          <>
            <Row label="Instalação">
              {pwa.installState === 'installed' ? (
                <Status tone="positive">Instalado</Status>
              ) : pwa.installState === 'accepted' ? (
                'Solicitação aceita; aguardando confirmação'
              ) : pwa.installState === 'available' ? (
                <Status tone="info">Disponível</Status>
              ) : (
                'Use o menu do navegador quando compatível'
              )}
            </Row>
            <Row label="Serviço offline">
              {pwa.registrationError ? (
                <Status tone="negative">Falha no registro</Status>
              ) : pwa.serviceWorkerReady ? (
                <Status tone="positive">Ativo</Status>
              ) : (
                <Status tone="neutral">Aguardando</Status>
              )}
            </Row>
          </>
        )}
        <Row label="Cópia offline">
          {vault.state === 'ABSENT' ? (
            <Status tone="neutral">Desativada</Status>
          ) : vault.state === 'LOCKED' ? (
            <Status tone="warning">Bloqueada</Status>
          ) : vault.state.startsWith('UNLOCKED') ? (
            <Status tone="positive">Desbloqueada</Status>
          ) : vault.state === 'CORRUPTED' ? (
            <Status tone="negative">Indisponível</Status>
          ) : (
            <Status tone="neutral">Verificando</Status>
          )}
        </Row>
        {vault.updatedAt && <Row label="Última atualização">{new Date(vault.updatedAt).toLocaleString('pt-BR')}</Row>}
        {vault.size !== null && <Row label="Tamanho criptografado">{Math.ceil(vault.size / 1024)} KB</Row>}
        {/* Zero would be a lie while the copy is locked: the queue lives inside
            the ciphertext, so "none" and "unreadable" are different answers. */}
        <Row label="Alterações offline pendentes">
          {vault.destructiveRisk === 'UNKNOWN_LOCKED' ? 'Desconhecido (cópia bloqueada)' : vault.destructiveRisk === 'UNKNOWN_CORRUPTED' ? 'Desconhecido (cópia ilegível)' : vault.counts.total}
        </Row>
        <Row label="Última sincronização">
          {vault.lastSyncAt ? new Date(vault.lastSyncAt).toLocaleString('pt-BR') : 'Ainda não sincronizado'}
        </Row>
      </dl>

      {/* Never claim "tudo sincronizado" while a conflict or a failure is
          waiting: that is exactly when the user most needs to look. */}
      {vault.counts.total > 0 && (
        <SettingsNotice tone="info">
          {vault.counts.conflicts + vault.counts.permanent > 0
            ? 'Há alterações offline que precisam da sua decisão.'
            : 'Há alterações offline aguardando envio.'}{' '}
          <Link to="/offline-sync">Abrir central de sincronização</Link>
        </SettingsNotice>
      )}

      {windowsApp && pwa.registrationError && (
        <SettingsNotice tone="warning">O acesso offline não pôde ser preparado.</SettingsNotice>
      )}

      {!windowsApp && pwa.installState === 'available' && (
        <div className="offline-install">
          <Button type="button" className={WRAPS} onClick={() => void pwa.install()}>Instalar Finora</Button>
        </div>
      )}
      {!windowsApp && pwa.installState === 'unsupported' && (
        <p className="settings-note offline-install-note">No iPhone/iPad, use Compartilhar → Adicionar à Tela de Início. Alguns navegadores não oferecem instalação.</p>
      )}

      {/* The controls have a block of their own: the facts above are read, these are used. */}
      <div role="group" aria-labelledby={activationTitleId} className="offline-activation">
        <h3 id={activationTitleId} className="offline-activation-title">
          {hasVault ? 'Cópia offline neste computador' : 'Ativar acesso offline'}
        </h3>

        {/* As wide as the block it sits in. */}
        <SettingsNotice tone="warning" className="settings-notice-warning max-w-none">
          <strong>A senha offline é separada da senha da conta e não pode ser recuperada pelo Finora.</strong> Se perdê-la, exclua e recrie a cópia local. Sair da conta também exclui a cópia.
        </SettingsNotice>

        {!hasVault ? (
          <form onSubmit={(event) => void enable(event)} className="offline-form">
            <div className="offline-form-fields">
              <div className="field" data-kit="">
                <FieldLabel htmlFor="enable-offline-password" className="text-foreground">Senha offline (mínimo de 12 caracteres)</FieldLabel>
                <Input id="enable-offline-password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} />
              </div>
              <div className="field" data-kit="">
                <FieldLabel htmlFor="confirm-offline-password" className="text-foreground">Confirmar senha offline</FieldLabel>
                <Input id="confirm-offline-password" type={showPassword ? 'text' : 'password'} autoComplete="new-password" value={confirmation} onChange={(event) => setConfirmation(event.target.value)} />
              </div>
            </div>
            <div className="offline-actions" data-kit="">
              <Button type="button" variant="outline" className={WRAPS} aria-pressed={showPassword} onClick={() => setShowPassword((value) => !value)}>{showPassword ? 'Ocultar senhas' : 'Mostrar senhas'}</Button>
              <Button type="submit" className={WRAPS} disabled={busy}>Ativar acesso offline neste computador</Button>
            </div>
          </form>
        ) : (
          <div className="offline-form">
            <div className="offline-refresh">
              <div className="field" data-kit="">
                <FieldLabel htmlFor="refresh-offline-password" className="text-foreground">Senha offline para atualizar</FieldLabel>
                <Input id="refresh-offline-password" type={showPassword ? 'text' : 'password'} autoComplete="off" value={password} onChange={(event) => setPassword(event.target.value)} />
              </div>
              {/* A frame of its own, with no box: the button stays the grid's item. */}
              <div className="contents" data-kit="">
                <Button type="button" variant="outline" className={WRAPS} onClick={() => void refresh()} disabled={busy}>Atualizar dados offline</Button>
              </div>
            </div>
            <label className="offline-autosync">
              <input
                type="checkbox"
                checked={vault.autoSync}
                onChange={(event) => void vault.setAutoSync(event.target.checked)}
                disabled={!unlocked}
              />
              Sincronizar automaticamente quando o Finora voltar a responder
            </label>
            <div className="offline-actions" data-kit="">
              <Link to="/offline-sync" className={cn(buttonVariants({ variant: 'outline' }), WRAPS, 'text-center no-underline')}>Abrir central de sincronização</Link>
              {/* Allowed offline: locking discards a key held in memory and touches
                  nothing on the server. Left to the blanket rule this button was
                  disabled with a tooltip saying the action needs a connection —
                  which is false, and contradicted by the shell offering the very
                  same action a few pixels away. */}
              <Button data-offline-allowed="true" type="button" variant="outline" className={WRAPS} onClick={vault.lock}>Bloquear dados offline</Button>
            </div>
          </div>
        )}
        {/* Refusals and successes share one polite message, in the page's ink. */}
        {feedback && <p role="status" className="text-sm wrap-anywhere">{feedback}</p>}
      </div>

      <SettingsDisclosure summary="Como o acesso offline funciona">
        <p className="settings-note">O acesso offline é opcional. Dados financeiros selecionados ficam criptografados neste computador, podem ficar desatualizados e podem ser apagados por você ou pelo Windows. {isDesktopApp()
          ? 'A cópia offline serve só para consultar. Alterações sem enviar de uma versão anterior continuam na central de sincronização.'
          : 'Transações comuns, orçamentos, metas, itens da lista de desejos, opções de compra e observações de preço podem ser registrados offline e enviados depois; extratos, cartões, faturas, recorrentes e aportes continuam só funcionando quando o Finora está respondendo.'}</p>
        <p className="settings-note">A sincronização acontece <strong>somente com o aplicativo aberto, com o Finora respondendo e com a cópia offline desbloqueada</strong>. O Finora não sincroniza em segundo plano.</p>
      </SettingsDisclosure>
    </div>
  )
}

/**
 * Deleting the local copy: the one destructive action of the screen, so it sits
 * alone at the end of the page under its own heading.
 */
function OfflineDanger() {
  const vault = useVault()
  const navigate = useNavigate()
  // No success message on purpose: removing the vault clears the query cache,
  // which remounts this screen and would throw the message away mid-sentence.
  // The status list says "Desativada" and the enable form comes back — both
  // survive the remount, which a toast does not.
  const removal = useVaultRemoval(
    'A cópia offline não pôde ser excluída deste computador. Ela continua bloqueada aqui. '
    + 'Tente novamente.',
  )

  return (
    <>
      {hasLocalCopy(vault.state) && (
        <div className="settings-danger">
          <p className="settings-danger-text">
            Exclui deste computador a cópia offline criptografada, com as alterações que ainda não foram enviadas.
          </p>
          {/* Same guard as signing out, for the same reason: this button deletes
              the same record, and a locked copy is no more inspectable here. */}
          <Button
            type="button"
            variant="destructive"
            className={WRAPS}
            disabled={removal.settling || removal.removing}
            aria-describedby={removal.settling ? 'disable-offline-settling' : undefined}
            onClick={removal.ask}
          >
            Desativar e excluir cópia local
          </Button>
          {removal.settling && (
            <span id="disable-offline-settling" role="status" className="settings-note settings-danger-wait">
              Verificando a cópia offline deste computador…
            </span>
          )}
        </div>
      )}
      <VaultDeletionDialog
        open={removal.confirming}
        risk={removal.risk}
        counts={vault.counts}
        intent="DISABLE_OFFLINE"
        busy={removal.removing}
        failure={removal.failure}
        onCancel={removal.dismiss}
        onReview={() => { removal.dismiss(); navigate('/offline-sync') }}
        onConfirm={() => void removal.remove()}
      />
    </>
  )
}

interface OfflineSettingsProps {
  /**
   * The settings page puts the status and the delete action in two sections;
   * rendered alone, the component still shows both, in that order.
   */
  part?: 'all' | 'status' | 'danger'
}

export default function OfflineSettings({ part = 'all' }: OfflineSettingsProps) {
  return (
    <>
      {part !== 'danger' && <OfflineStatus />}
      {part !== 'status' && <OfflineDanger />}
    </>
  )
}
