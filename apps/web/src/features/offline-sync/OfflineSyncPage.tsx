import { useState } from 'react'
import { Link } from 'react-router-dom'
import { CircleAlert, RefreshCw } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import ConfirmDialog from '../../components/ConfirmDialog'
import Dialog from '../../components/Dialog'
import { EmptyState } from '../../components/states'
import { useVault } from '../../offline/VaultProvider'
import { useConnection } from '../../offline/connection'
import { mayBeOnServer, tiedPrices, unansweredPrices } from '../../offline/outbox/queue'
import { retriesExhausted } from '../../offline/outbox/replay'
import type { OutboxEntry } from '../../offline/outbox/types'
import EditAndRetryDialog from './EditAndRetryDialog'
import SyncEntryRow from './SyncEntryRow'
import './offline-sync.css'

function timestamp(value: string): string {
  return new Date(value).toLocaleString('pt-BR')
}

/**
 * What the provider says when reading the storage failed. Its other messages can
 * outlive a deleted or never created copy, so only this one means "unknown".
 */
const STORAGE_UNREAD = 'O armazenamento offline não está disponível neste computador.'
const OFFLINE_SECTION = 'settings-offline'
/** How long the section may take to appear before the page is left as it is. */
const SECTION_WAIT_MS = 5000

/**
 * Client-side navigation does not scroll to a hash, and Configurações loads
 * later. Once its index link to the section exists, pressing it does what a
 * person would: the index keeps the section at the top while the page fills in,
 * and the address already has this hash, so no history entry is added.
 */
function goToOfflineSection() {
  const press = () => {
    const link = document.querySelector<HTMLAnchorElement>(`a[href="#${OFFLINE_SECTION}"]`)
    if (!link) return
    stop()
    if (window.location.hash === `#${OFFLINE_SECTION}`) link.click()
  }
  // Watches the document, not this page: this page is gone by then.
  const observer = new MutationObserver(press)
  const timeout = window.setTimeout(stop, SECTION_WAIT_MS)
  function stop() {
    observer.disconnect()
    window.clearTimeout(timeout)
  }
  observer.observe(document.body, { childList: true, subtree: true })
}

/** What "Descartar" will really do to this entry, said before it is done. */
function discardWording(entry: OutboxEntry, entries: readonly OutboxEntry[]) {
  const asked = `Descartar "${entry.label}"? `
  // Typed prices tied to a queued option stay: the texts must not say they go.
  // A sent one stays too, except when the option is taken off the device.
  const unsentStays =
    entry.operation === 'CREATE' && tiedPrices(entries, entry, true).length > 0
  const sentPrice = entry.operation === 'CREATE' && unansweredPrices(entries, entry).length > 0
  const when = (shown: boolean, text: string) => (shown ? ` ${text}` : '')
  const stays = (text: string) => when(unsentStays || sentPrice, text)
  if (retriesExhausted(entry)) {
    return {
      message:
        `${asked}O Finora não respondeu depois de várias tentativas, e esta alteração pode já `
        + 'estar salva nele. Ela sai deste computador, junto com o que está esperando por ela.'
        + when(unsentStays, 'Um preço que ainda não foi enviado continua na fila, sem o vínculo com a opção.')
        + when(sentPrice, 'Um preço ligado a ela que foi enviado sem resposta também sai deste computador.')
        + ' Depois de sincronizar, confira a lista.',
      confirmLabel: 'Remover deste computador',
      danger: true,
      removeUnconfirmed: true,
    }
  }
  if (!mayBeOnServer(entry)) {
    return {
      message:
        `${asked}Esta alteração ainda não chegou ao Finora e será perdida definitivamente.`
        + stays('O preço ligado a ela continua na fila, sem o vínculo com a opção.'),
      confirmLabel: 'Descartar definitivamente',
      danger: true,
    }
  }
  if (entry.operation === 'CREATE') {
    return {
      message:
        `${asked}Esta alteração já foi enviada e pode estar salva no Finora. Ela continua `
        + 'nesta lista até o Finora responder, e depois o registro é excluído.'
        + stays('O preço ligado a ela continua na fila, sem o vínculo com a opção.'),
      confirmLabel: 'Excluir o registro',
      danger: true,
    }
  }
  // A sent edit or deletion cannot be taken back: there is nothing to cancel.
  return {
    message:
      `Esta alteração de "${entry.label}" já foi enviada e pode estar salva no Finora, por isso `
      + 'não dá para descartá-la agora. Ela continua nesta lista até o Finora responder.',
    confirmLabel: 'Entendi',
    danger: false,
    informsOnly: true,
  }
}

export default function OfflineSyncPage() {
  const vault = useVault()
  const connection = useConnection()
  const [expanded, setExpanded] = useState<string | null>(null)
  const [confirming, setConfirming] = useState<OutboxEntry | null>(null)
  const [applying, setApplying] = useState<OutboxEntry | null>(null)
  const [editing, setEditing] = useState<OutboxEntry | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [password, setPassword] = useState('')

  const discarding = confirming ? discardWording(confirming, vault.entries) : null
  const online = connection.state === 'ONLINE'
  const unlocked = vault.state === 'UNLOCKED_ONLINE' || vault.state === 'UNLOCKED_OFFLINE'
  const canSync = online && vault.state === 'UNLOCKED_ONLINE' && !vault.replaying
  const unread = vault.error === STORAGE_UNREAD

  /** Runs one vault action; a failure is announced instead of being dropped. */
  async function run(action: () => Promise<unknown>, failure: string): Promise<boolean> {
    setActionError(null)
    try {
      await action()
      return true
    } catch {
      setActionError(failure)
      return false
    }
  }

  function confirmDiscard() {
    const target = confirming
    setConfirming(null)
    if (!target) return
    void run(
      () =>
        discarding?.removeUnconfirmed
          ? vault.discard(target.clientMutationId, { removeUnconfirmed: true })
          : vault.discard(target.clientMutationId),
      `Não foi possível descartar "${target.label}". Tente novamente.`,
    )
  }

  async function syncNow() {
    setFeedback(null)
    setActionError(null)
    let outcome: Awaited<ReturnType<typeof vault.replay>>
    try {
      outcome = await vault.replay()
    } catch {
      setActionError('Não foi possível sincronizar agora. Tente novamente.')
      return
    }
    if (!outcome) {
      setFeedback('O Finora já está sincronizando. Aguarde alguns instantes.')
      return
    }
    if (outcome.transportError) {
      setFeedback(`Não foi possível concluir agora: ${outcome.transportError}`)
      return
    }
    setFeedback(
      `${outcome.applied} operação(ões) sincronizada(s), ${outcome.conflicts} conflito(s), `
      + `${outcome.rejected} recusada(s).`,
    )
  }

  if (!unlocked) {
    return (
      <>
        <PageHeader
          title="Sincronização offline"
          description="Alterações feitas sem o Finora responder e o estado de envio de cada uma."
        />
        {vault.state === 'LOADING' ? (
          <EmptyState title="Verificando a cópia offline deste computador…" />
        ) : vault.state === 'ABSENT' ? (
          <EmptyState
            title={
              unread ? 'O armazenamento offline não respondeu' : 'O acesso offline não está ativado'
            }
            description={
              unread
                ? `${vault.error} Não foi possível saber se há uma cópia offline ou alterações `
                  + 'guardadas neste computador.'
                : 'Não há cópia offline nem alterações guardadas neste computador. Para consultar '
                  + 'seus dados sem o Finora responder, ative o acesso offline em Configurações.'
            }
            action={
              <Link
                className="btn btn-secondary"
                to={`/settings#${OFFLINE_SECTION}`}
                onClick={goToOfflineSection}
              >
                Abrir Acesso offline
              </Link>
            }
          />
        ) : (
          <EmptyState
            title={
              vault.state === 'CORRUPTED' ? 'Cópia offline ilegível' : 'Cópia offline bloqueada'
            }
            description={
              vault.state === 'CORRUPTED'
                ? 'A cópia deste computador não pôde ser lida com a senha informada. Tente de '
                  + 'novo: o Finora não consegue saber se ela guarda alterações ainda não enviadas '
                  + 'enquanto ela não abrir.'
                : 'Quaisquer alterações pendentes continuam guardadas e criptografadas neste '
                  + 'computador. Desbloqueie a cópia offline para vê-las e sincronizá-las.'
            }
          />
        )}
        {/* The unlock screen only appears when the browser is offline, so
            without this there is no way back into the queue once the
            connection returns — the one moment it can actually be sent.
            CORRUPTED is offered the same form: by far its most common cause is
            a mistyped password, and refusing to let the user try again would
            leave deleting the copy as the only way forward. */}
        {(vault.state === 'LOCKED' || vault.state === 'CORRUPTED') && (
          <form
            className="card sync-unlock"
            onSubmit={(event) => {
              event.preventDefault()
              // What an earlier run said does not belong to the reopened copy.
              setFeedback(null)
              // Never kept, opened or refused: the form may be back on screen for
              // someone else, and this page stays mounted when the copy closes.
              const forget = () => setPassword('')
              void vault.unlock(password, online).then(forget, forget)
            }}
          >
            <label htmlFor="sync-unlock-password">Senha offline</label>
            <input
              id="sync-unlock-password"
              className="input"
              type="password"
              autoComplete="off"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-describedby={vault.error ? 'sync-unlock-error' : undefined}
            />
            {vault.error && (
              <p id="sync-unlock-error" role="alert" className="field-error">
                {vault.error}
              </p>
            )}
            <button
              type="submit"
              className="btn btn-primary"
              disabled={password.length === 0}
            >
              Desbloquear cópia offline
            </button>
          </form>
        )}
      </>
    )
  }

  // The tone follows the status chips: conflicts and temporary failures are
  // warnings, permanent failures are negative. A zero is always quiet.
  const failures = vault.counts.permanent + vault.counts.retryable
  const figures: Array<{ label: string; value: number; tone: 'neutral' | 'warning' | 'negative' }> = [
    { label: 'Pendentes', value: vault.counts.pending, tone: 'neutral' },
    { label: 'Aguardando outro item', value: vault.counts.blocked, tone: 'neutral' },
    { label: 'Conflitos', value: vault.counts.conflicts, tone: 'warning' },
    { label: 'Falhas', value: failures, tone: vault.counts.permanent > 0 ? 'negative' : 'warning' },
  ]

  return (
    <>
      <PageHeader
        title="Sincronização offline"
        description="Alterações feitas sem o Finora responder e o estado de envio de cada uma."
        actions={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void syncNow()}
            disabled={!canSync || vault.counts.total === 0}
          >
            <RefreshCw size={16} aria-hidden="true" />
            Sincronizar agora
          </button>
        }
      />

      <section className="sync-summary" aria-label="Resumo da sincronização">
        {/* The counts are the figures; connection, copy and last run are words. */}
        <dl className="sync-figures">
          {figures.map((figure) => (
            <div
              key={figure.label}
              className="sync-figure"
              data-tone={figure.tone}
              data-zero={figure.value === 0 ? 'true' : undefined}
            >
              <dt>{figure.label}</dt>
              <dd>{figure.value}</dd>
            </div>
          ))}
        </dl>
        {/* One slim strip for everything that is a state or a message: the
            connection, the offline copy, the last run, and what the last run
            said. The tones come from the counts the vault reports. */}
        <div className="sync-status">
          <dl className="sync-states">
            <div className="sync-state" data-online={online ? 'true' : 'false'}>
              <dt>Finora</dt>
              <dd>{online ? 'Respondendo' : 'Sem resposta'}</dd>
            </div>
            <div className="sync-state">
              <dt>Cópia offline</dt>
              <dd>{vault.state === 'UNLOCKED_ONLINE' ? 'Desbloqueada' : 'Desbloqueada (offline)'}</dd>
            </div>
            <div className="sync-state">
              <dt>Última sincronização</dt>
              <dd>{vault.lastSyncAt ? timestamp(vault.lastSyncAt) : 'Ainda não sincronizado'}</dd>
            </div>
          </dl>
          {/* Restrained live region: one message per completed run, never a
              countdown tick, so a screen reader is not interrupted repeatedly. */}
          <p role="status" className="sync-feedback">
            {vault.replaying ? 'Sincronizando alterações pendentes…' : feedback}
          </p>
          {actionError && (
            <p role="alert" className="sync-error">
              <CircleAlert className="sync-error-icon" size={16} aria-hidden="true" />
              {actionError}
            </p>
          )}
          {!online && (
            <p className="sync-note">
              A sincronização acontece apenas com o aplicativo aberto, com o Finora respondendo e com
              a cópia offline desbloqueada. Não há sincronização em segundo plano.
            </p>
          )}
        </div>
      </section>

      {vault.entries.length === 0 ? (
        <EmptyState
          title="Nenhuma alteração pendente"
          description="Nada está esperando para ser enviado."
        />
      ) : (
        <ul className="sync-list">
          {vault.entries.map((entry) => (
            <SyncEntryRow
              key={entry.clientMutationId}
              entry={entry}
              expanded={expanded === entry.clientMutationId}
              onToggle={() =>
                setExpanded((current) =>
                  current === entry.clientMutationId ? null : entry.clientMutationId,
                )
              }
              onConfirmDiscard={setConfirming}
              onConfirmApplyLocal={setApplying}
              onEditAndRetry={(target) => {
                setActionError(null)
                setEditing(target)
              }}
              onAttempt={() => setActionError(null)}
            />
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={confirming !== null && !discarding?.informsOnly}
        title="Descartar alteração offline"
        message={discarding?.message ?? ''}
        confirmLabel={discarding?.confirmLabel}
        danger={discarding?.danger}
        onConfirm={confirmDiscard}
        onCancel={() => setConfirming(null)}
      />

      <Dialog
        open={discarding?.informsOnly === true}
        title="Alteração já enviada"
        onClose={() => setConfirming(null)}
      >
        <p className="sync-informs">{discarding?.message}</p>
        <div className="form-footer">
          {/* Only closes: the entry may have been answered since the dialog opened. */}
          <button type="button" className="btn btn-primary" onClick={() => setConfirming(null)}>
            Entendi
          </button>
        </div>
      </Dialog>

      <ConfirmDialog
        open={applying !== null}
        title="Aplicar sua alteração"
        message={
          'Sua alteração vai substituir o que está salvo no Finora. '
          + 'Confirme apenas se quiser sobrescrever o valor mostrado na coluna do Finora.'
        }
        confirmLabel="Aplicar minha alteração"
        danger
        onConfirm={() => {
          const target = applying
          setApplying(null)
          if (target) {
            void run(
              () => vault.resolve(target.clientMutationId, 'APPLY_LOCAL'),
              `Não foi possível aplicar sua alteração em "${target.label}". Tente novamente.`,
            ).then((done) => {
              if (done) setExpanded(null)
            })
          }
        }}
        onCancel={() => setApplying(null)}
      />

      <EditAndRetryDialog entry={editing} onClose={() => setEditing(null)} />
    </>
  )
}
