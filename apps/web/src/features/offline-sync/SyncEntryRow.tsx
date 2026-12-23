import { useRef, useState } from 'react'
import { CircleAlert, RotateCcw, Trash2 } from 'lucide-react'
import { isDesktopApp } from '../../lib/desktop'
import { useVault } from '../../offline/VaultProvider'
import { sameRecord } from '../../offline/outbox/queue'
import type { OutboxEntry, OutboxStatus, ResolutionOption } from '../../offline/outbox/types'
import ConflictComparison from './ConflictComparison'
import { canEditAndRetry } from './editableFields'
import TypedValues from './TypedValues'

function resolveFailedMessage(entry: OutboxEntry): string {
  return `Não foi possível resolver o conflito de "${entry.label}". Tente novamente.`
}

const RESOURCE_LABELS: Record<OutboxEntry['resourceType'], string> = {
  TRANSACTION: 'Transação',
  BUDGET: 'Orçamento',
  GOAL: 'Meta',
  WISHLIST_ITEM: 'Item da lista de desejos',
  PURCHASE_OPTION: 'Opção de compra',
  PRICE_SNAPSHOT: 'Observação de preço',
}

const OPERATION_LABELS: Record<OutboxEntry['operation'], string> = {
  CREATE: 'Criação',
  UPDATE: 'Edição',
  DELETE: 'Exclusão',
}

const STATUS_LABELS: Record<OutboxStatus, string> = {
  PENDING: 'Pendente',
  BLOCKED: 'Aguardando outro item',
  SYNCING: 'Sincronizando',
  CONFLICT: 'Conflito',
  FAILED_RETRYABLE: 'Falha temporária',
  FAILED_PERMANENT: 'Falha',
  APPLIED: 'Sincronizado',
  DISCARDED: 'Descartado',
}

/**
 * Warning for anything needing a decision, negative for what the server will
 * never accept, positive for done, neutral for waiting.
 */
const STATUS_TONES: Record<OutboxStatus, string> = {
  PENDING: 'badge-neutral',
  BLOCKED: 'badge-neutral',
  SYNCING: 'badge-neutral',
  CONFLICT: 'badge-warning',
  FAILED_RETRYABLE: 'badge-warning',
  FAILED_PERMANENT: 'badge-negative',
  APPLIED: 'badge-positive',
  DISCARDED: 'badge-neutral',
}

const RESOLUTION_LABELS: Record<ResolutionOption, string> = {
  KEEP_SERVER: 'Manter o do servidor',
  APPLY_LOCAL: 'Aplicar minha alteração',
  EDIT_AND_RETRY: 'Editar e tentar de novo',
  DISCARD_LOCAL: 'Descartar minha alteração',
}

function timestamp(value: string): string {
  return new Date(value).toLocaleString('pt-BR')
}

function attemptsLabel(count: number): string {
  return count === 1 ? '1 tentativa' : `${count} tentativas`
}

interface SyncEntryRowProps {
  entry: OutboxEntry
  expanded: boolean
  onToggle(): void
  /** Destructive actions raise a confirmation the page owns. */
  onConfirmDiscard(entry: OutboxEntry): void
  onConfirmApplyLocal(entry: OutboxEntry): void
  /** Editing needs a form, which the page owns alongside its other dialogs. */
  onEditAndRetry(entry: OutboxEntry): void
  /** A new attempt starts here, so whatever the page reported about the last one is stale. */
  onAttempt(): void
}

/**
 * One queued operation.
 *
 * Non-destructive actions (retry, keep server, discard the local change on a
 * conflict) are applied here; the two that overwrite or destroy something the
 * user cannot get back, and the edit form, are raised to the page, which owns
 * the dialogs.
 */
export default function SyncEntryRow({
  entry,
  expanded,
  onToggle,
  onConfirmDiscard,
  onConfirmApplyLocal,
  onEditAndRetry,
  onAttempt,
}: SyncEntryRowProps) {
  const vault = useVault()
  const [actionError, setActionError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  // The state alone is not a guard: two clicks in the same tick both read the
  // value from before the first one re-rendered.
  const inFlight = useRef(false)
  // The Windows app takes no new typing into the queue: what is there is read,
  // sent or removed.
  const windowsApp = isDesktopApp()
  const editable = !windowsApp && canEditAndRetry(entry)
  // Applying an older change over a later one still queued would undo it there.
  const position = windowsApp
    ? vault.entries.findIndex((queued) => queued.clientMutationId === entry.clientMutationId)
    : -1
  const changedLater =
    position >= 0 && vault.entries.slice(position + 1).some((later) => sameRecord(later, entry))

  /**
   * Runs one vault action, one at a time per row; a failure is shown on the row
   * instead of being dropped. A second click while one is running would send
   * the same decision twice (a retry is harmless, a resolution is not).
   */
  async function run(action: () => Promise<void>, failure: string): Promise<boolean> {
    if (inFlight.current) return false
    inFlight.current = true
    setBusy(true)
    setActionError(null)
    onAttempt()
    try {
      await action()
      return true
    } catch {
      setActionError(failure)
      return false
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  // Attempts are noise until there has been one: shown only above zero.
  const meta = [
    RESOURCE_LABELS[entry.resourceType],
    OPERATION_LABELS[entry.operation],
    timestamp(entry.createdAt),
    ...(entry.attemptCount > 0 ? [attemptsLabel(entry.attemptCount)] : []),
  ].join(' · ')
  const hasFacts = Boolean(entry.nextAttemptAt) || entry.dependencies.length > 0

  return (
    <li className="sync-entry">
      <div className="sync-entry-head">
        <div>
          <p className="sync-entry-title">{entry.label}</p>
          <p className="sync-entry-meta">{meta}</p>
        </div>
        {/* The same three tones the domain screens use. The status class this
            once built by hand had no rule behind it anywhere, so every state
            rendered identically on the one screen whose job is to tell them
            apart. Colour still only reinforces the label. */}
        <span className={`badge ${STATUS_TONES[entry.status]}`}>
          {STATUS_LABELS[entry.status]}
        </span>
      </div>

      {hasFacts && (
        <dl className="sync-entry-facts">
          {entry.nextAttemptAt && (
            <div>
              <dt>Próxima tentativa</dt>
              <dd>{timestamp(entry.nextAttemptAt)}</dd>
            </div>
          )}
          {entry.dependencies.length > 0 && (
            <div>
              <dt>Depende de</dt>
              <dd>{entry.dependencies.length} alteração(ões) anterior(es)</dd>
            </div>
          )}
        </dl>
      )}

      {windowsApp && entry.operation !== 'DELETE' && <TypedValues entry={entry} />}

      {entry.lastError && (
        <p className="sync-error">
          <CircleAlert className="sync-error-icon" size={16} aria-hidden="true" />
          {entry.lastError.detail}
        </p>
      )}
      {actionError && (
        <p role="alert" className="sync-error">
          <CircleAlert className="sync-error-icon" size={16} aria-hidden="true" />
          {actionError}
        </p>
      )}

      <div className="sync-entry-actions">
        {entry.status === 'CONFLICT' && (
          // The visible text is short; the accessible name still says which item.
          <button
            type="button"
            className="btn btn-secondary"
            aria-expanded={expanded}
            aria-label={expanded ? undefined : `Resolver conflito: ${entry.label}`}
            disabled={busy}
            onClick={onToggle}
          >
            {expanded ? 'Ocultar comparação' : 'Resolver conflito'}
          </button>
        )}
        {/* A refusal that is not a conflict has no comparison to resolve, so
            the edit is offered on the row itself. */}
        {entry.status === 'FAILED_PERMANENT' && editable && (
          <button
            type="button"
            className="btn btn-secondary"
            aria-label={`Editar e tentar de novo: ${entry.label}`}
            disabled={busy}
            onClick={() => onEditAndRetry(entry)}
          >
            {RESOLUTION_LABELS.EDIT_AND_RETRY}
          </button>
        )}
        {(entry.status === 'FAILED_RETRYABLE' || entry.status === 'BLOCKED') && (
          <button
            type="button"
            className="btn btn-secondary"
            aria-label={`Tentar novamente: ${entry.label}`}
            disabled={busy}
            onClick={() =>
              void run(
                () => vault.retry(entry.clientMutationId),
                `Não foi possível tentar de novo "${entry.label}". Tente novamente.`,
              )
            }
          >
            <RotateCcw size={16} aria-hidden="true" />
            Tentar novamente
          </button>
        )}
        {/* One quiet action per row. Red belongs to the confirmation step. */}
        <button
          type="button"
          className="btn btn-ghost sync-discard"
          aria-label={`Descartar: ${entry.label}`}
          disabled={busy}
          onClick={() => onConfirmDiscard(entry)}
        >
          <Trash2 size={16} aria-hidden="true" />
          Descartar
        </button>
      </div>

      {/* Rendered only when opened: a long queue must not become hundreds of
          expanded comparison tables nobody is looking at. */}
      {expanded && entry.status === 'CONFLICT' && (
        <div className="sync-conflict">
          <ConflictComparison entry={entry} />
          <div className="sync-entry-actions">
            {(entry.conflict?.resolutionOptions ?? [])
              // A delete has nothing to edit, so the option would open an empty form.
              .filter((option) => option !== 'EDIT_AND_RETRY' || editable)
              .filter((option) => option !== 'APPLY_LOCAL' || !changedLater)
              .map((option) => (
                <button
                  key={option}
                  type="button"
                  className={
                    option === 'DISCARD_LOCAL' ? 'btn btn-ghost sync-discard' : 'btn btn-secondary'
                  }
                  disabled={busy}
                  onClick={() => {
                    if (option === 'APPLY_LOCAL') {
                      onConfirmApplyLocal(entry)
                      return
                    }
                    if (option === 'EDIT_AND_RETRY') {
                      onEditAndRetry(entry)
                      return
                    }
                    void run(
                      () => vault.resolve(entry.clientMutationId, option),
                      resolveFailedMessage(entry),
                    ).then((done) => {
                      if (done) onToggle()
                    })
                  }}
                >
                  {RESOLUTION_LABELS[option]}
                </button>
              ))}
          </div>
        </div>
      )}
    </li>
  )
}
