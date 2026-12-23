import { useState } from 'react'
import { CircleAlert, RefreshCw } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import ConfirmDialog from '../../components/ConfirmDialog'
import Dialog from '../../components/Dialog'
import { EmptyState } from '../../components/states'
import { useVault } from '../../offline/VaultProvider'
import { useConnection } from '../../offline/connection'
import {
  changesOfUnmade,
  collectDependents,
  mayBeOnServer,
  tiedPrices,
  unansweredPrices,
} from '../../offline/outbox/queue'
import { retriesExhausted } from '../../offline/outbox/replay'
import type { OutboxEntry } from '../../offline/outbox/types'
import EditAndRetryDialog from './EditAndRetryDialog'
import SyncEntryRow from './SyncEntryRow'
import './offline-sync.css'

function timestamp(value: string): string {
  return new Date(value).toLocaleString('pt-BR')
}

/**
 * The new prices that leave with a queued item, in the words the option's
 * deletion uses. An item the server never saw leaves alone: they stay queued.
 */
function itemPricesGoing(entry: OutboxEntry, entries: readonly OutboxEntry[]): string {
  if (entry.resourceType !== 'WISHLIST_ITEM' || entry.operation !== 'CREATE') return ''
  if (!mayBeOnServer(entry)) return ''
  const under = collectDependents([...entries], entry.clientResourceId)
  const prices = entries.filter(
    (price) =>
      under.has(price.clientMutationId)
      && price.resourceType === 'PRICE_SNAPSHOT'
      && price.operation === 'CREATE',
  )
  if (prices.length === 0) return ''
  return prices.some(mayBeOnServer)
    ? ' As observações de preço novas ligadas a ela também serão removidas, inclusive as já enviadas sem resposta.'
    : ' As observações de preço ligadas a ela que ainda não foram enviadas também serão removidas.'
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
  const laterGo = changesOfUnmade(entries, entry).length > 0
  if (retriesExhausted(entry)) {
    return {
      message:
        `${asked}O servidor não respondeu depois de várias tentativas, e esta alteração pode já `
        + 'estar salva nele. Ela sai deste aparelho, junto com o que está esperando por ela.'
        + when(unsentStays, 'Um preço que ainda não foi enviado continua na fila, sem o vínculo com a opção.')
        + when(sentPrice, 'Um preço ligado a ela que foi enviado sem resposta também sai deste aparelho.')
        + itemPricesGoing(entry, entries)
        + ' Depois de sincronizar, confira a lista.',
      confirmLabel: 'Remover deste aparelho',
      danger: true,
      removeUnconfirmed: true,
    }
  }
  if (!mayBeOnServer(entry)) {
    return {
      message:
        `${asked}Esta alteração ainda não chegou ao servidor e será perdida definitivamente.`
        + stays('O preço ligado a ela continua na fila, sem o vínculo com a opção.')
        + when(laterGo, 'As alterações feitas depois neste registro também serão descartadas.'),
      confirmLabel: 'Descartar definitivamente',
      danger: true,
    }
  }
  if (entry.operation === 'CREATE') {
    return {
      message:
        `${asked}Esta alteração já foi enviada e pode estar salva no servidor. Ela continua `
        + 'nesta lista até o servidor responder, e depois o registro é excluído.'
        + stays('O preço ligado a ela continua na fila, sem o vínculo com a opção.')
        + itemPricesGoing(entry, entries),
      confirmLabel: 'Excluir o registro',
      danger: true,
    }
  }
  // A sent edit or deletion cannot be taken back: there is nothing to cancel.
  return {
    message:
      `Esta alteração de "${entry.label}" já foi enviada e pode estar salva no servidor, por isso `
      + 'não dá para descartá-la agora. Ela continua nesta lista até o servidor responder.',
    confirmLabel: 'Entendi',
    danger: false,
    informsOnly: true,
  }
}

export default function OfflineSyncPage() {
  const vault = useVault()
  const connection = useConnection()
  const [expanded, setExpanded] = useState<string | null>(null)
  /** The entry being discarded, and the text the person was last asked about. */
  const [confirming, setConfirming] =
    useState<{ id: string; asked: ReturnType<typeof discardWording> } | null>(null)
  const [applying, setApplying] = useState<OutboxEntry | null>(null)
  const [editing, setEditing] = useState<OutboxEntry | null>(null)
  const [feedback, setFeedback] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [password, setPassword] = useState('')

  // Worded from the entry as it is now: it may have been sent since it was opened.
  const target = vault.entries.find((entry) => entry.clientMutationId === confirming?.id)
  // One that only informs does nothing, and stays as it was read.
  const discarding = confirming?.asked.informsOnly
    ? confirming.asked
    : target ? discardWording(target, vault.entries) : null
  const online = connection.state === 'ONLINE'
  const unlocked = vault.state === 'UNLOCKED_ONLINE' || vault.state === 'UNLOCKED_OFFLINE'
  const canSync = online && vault.state === 'UNLOCKED_ONLINE' && !vault.replaying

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
    // A changed effect is shown and asked about again before anything is done.
    if (target && discarding && discarding.message !== confirming?.asked.message) {
      setConfirming({ id: target.clientMutationId, asked: discarding })
      return
    }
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
      setFeedback('Outra aba já está sincronizando. Aguarde alguns instantes.')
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
          description="Alterações feitas sem conexão e o estado de envio de cada uma."
        />
        <EmptyState
          title={
            vault.state === 'CORRUPTED' ? 'Cópia offline ilegível' : 'Cópia offline bloqueada'
          }
          description={
            vault.state === 'CORRUPTED'
              ? 'A cópia deste dispositivo não pôde ser lida com a senha informada. Tente de '
                + 'novo: o Finora não consegue saber se ela guarda alterações ainda não enviadas '
                + 'enquanto ela não abrir.'
              : 'Quaisquer alterações pendentes continuam guardadas e criptografadas neste '
                + 'dispositivo. Desbloqueie a cópia offline para vê-las e sincronizá-las.'
          }
        />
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
              void vault.unlock(password, online).catch(() => setPassword(''))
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
        description="Alterações feitas sem conexão e o estado de envio de cada uma."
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
              <dt>Conexão</dt>
              <dd>{online ? 'Conectado' : 'Sem conexão'}</dd>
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
              A sincronização acontece apenas com o aplicativo aberto, com conexão e com a cópia
              offline desbloqueada. Não há sincronização em segundo plano.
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
              onConfirmDiscard={(chosen) =>
                setConfirming({
                  id: chosen.clientMutationId,
                  asked: discardWording(chosen, vault.entries),
                })}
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
        open={discarding !== null && !discarding.informsOnly}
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
          'Sua alteração vai substituir o que está salvo no servidor. '
          + 'Confirme apenas se quiser sobrescrever o valor mostrado na coluna do servidor.'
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
