import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import Dialog, { DialogBusy, DialogCancelButton } from '../../components/Dialog'
import FormField from '../../components/FormField'
import {
  currencyFractionDigits,
  isBlankAmount,
  moneyInputText,
  readMoneyInput,
  type CurrencyCode,
} from '../../lib/money'
import type { OutboxEntry } from '../../offline/outbox/types'
import {
  findClientId,
  isLocalId,
  knownResources,
  LocalRecordError,
  type ParentRef,
} from '../../offline/outbox/useOutbox'
import { SETTINGS_KEY } from '../../offline/queryPersistence'
import { useVault } from '../../offline/VaultProvider'
import { BaseCurrencyChangedError } from './BaseCurrencyChangedError'
import { useEntryCurrencyState } from './ConflictComparison'
import { editableFieldsOf, type EditableField } from './editableFields'

/**
 * Edit a queued change that the server refused, then send it again.
 *
 * Which fields can be edited per resource is declared in `editableFields.ts`;
 * every payload key the dialog does not offer travels through untouched.
 */

/**
 * The queued value as the person would type it. With no currency yet (null) an
 * amount is shown as stored, in no denomination.
 */
function toText(value: unknown, field: EditableField, currency: CurrencyCode | null): string {
  if (value === null || value === undefined) return ''
  if (field.kind === 'money') {
    const amount = Number(value)
    return Number.isFinite(amount) ? moneyInputText(amount, currency) : String(value)
  }
  if (field.kind === 'date' && typeof value === 'string') {
    return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : ''
  }
  return String(value)
}

interface Parsed {
  /** The value to store; absent when the field is to be left out of the payload. */
  value?: unknown
  error?: string
}

function missing(field: EditableField): string {
  return `Preencha o campo "${field.label}".`
}

function parseMoney(raw: string, field: EditableField, currency: CurrencyCode): Parsed {
  if (isBlankAmount(raw)) {
    return field.required ? { error: 'Informe um valor maior que zero.' } : {}
  }
  const reading = readMoneyInput(raw, currency)
  if (reading.error !== undefined) return reading
  if ((field.required || field.positive) && reading.value <= 0) {
    return { error: 'Informe um valor maior que zero.' }
  }
  if (reading.value < 0) return { error: 'Informe um valor igual ou maior que zero.' }
  return reading
}

function parseField(raw: string, field: EditableField, currency: CurrencyCode): Parsed {
  if (field.kind === 'money') return parseMoney(raw, field, currency)

  const trimmed = raw.trim()
  if (!trimmed) return field.required ? { error: missing(field) } : {}

  if (field.kind === 'integer') {
    const value = Number(trimmed)
    const max = field.max ?? Number.MAX_SAFE_INTEGER
    if (/^\d+$/.test(trimmed) && Number.isSafeInteger(value) && value >= 1 && value <= max) {
      return { value }
    }
    return {
      error:
        field.max === undefined
          ? 'Informe um número inteiro maior que zero.'
          : `Informe um número inteiro de parcelas entre 1 e ${field.max}.`,
    }
  }
  if (field.kind === 'url' && !/^https?:\/\/\S+$/i.test(trimmed)) {
    return { error: 'Informe um endereço que comece com http:// ou https://.' }
  }
  return { value: trimmed }
}

/**
 * A queue saved by an older version can name a parent by its list number. The
 * parent's currency could not be found that way, and the server would not know
 * it: it is named by its client id instead.
 *
 * `unsendable` when such a change cannot go back to the queue: a parent is not
 * found, or one is named here that the change does not wait for, and a revision
 * carries no dependencies to add it.
 */
function withNamedParents(
  entry: OutboxEntry,
  known: ReturnType<typeof knownResources>,
): { entry: OutboxEntry; unsendable: boolean } {
  const payload = { ...entry.payload }
  let renamed = false
  let unsendable = false
  for (const [key, resourceType] of PARENTS) {
    const serverId = (payload[key] as ParentRef | undefined)?.serverId
    if (serverId == null || !isLocalId(serverId)) continue
    const clientResourceId = findClientId(serverId, resourceType, known)
    if (!clientResourceId) {
      unsendable = true
      continue
    }
    payload[key] = { clientResourceId }
    renamed = true
    if (!entry.dependencies.includes(clientResourceId)) unsendable = true
  }
  return { entry: renamed ? { ...entry, payload } : entry, unsendable }
}

const UNSENT_PARENT = new LocalRecordError().message

const PARENTS = [
  ['item', 'WISHLIST_ITEM'],
  ['purchaseOption', 'PURCHASE_OPTION'],
] as const

interface EditFormProps {
  entry: OutboxEntry
  onClose: () => void
  /** Reported so the dialog can refuse to close while a save is in flight. */
  onBusyChange: (busy: boolean) => void
}

function EditForm({ entry: queued, onClose, onBusyChange }: EditFormProps) {
  const vault = useVault()
  const queryClient = useQueryClient()
  const { entry, unsendable } = withNamedParents(queued, knownResources(vault))
  // The one denomination of this form: what it draws, what it validates the
  // typed amounts in, and what it hands to `reviseAndRetry`. It is read once,
  // here; the save does not look anything up again.
  const {
    currency,
    resolved,
    awaitingParent,
    awaitingBase,
    awaitingAccount,
    awaitingRecord,
    unreadableRecord,
    checkingBase,
    droppedAccount,
  } = useEntryCurrencyState(entry)
  // `currency` is null when there is no denomination to type amounts in: a
  // child whose parent is unknown, a new root whose base is unknown, a
  // transaction whose account is unknown, or an edit of a record that is not
  // known. No currency is invented for any.
  const reasonId = useId()
  // Why the save is off, said in words and tied to the button by aria-describedby.
  // A parent that cannot be found will never give its currency: say that instead.
  const reason = awaitingParent
    ? unsendable
      ? UNSENT_PARENT
      : 'Aguardando a moeda do item para salvar.'
    : checkingBase
      ? 'Verificando a moeda base antes de salvar.'
      : awaitingBase
        ? 'A moeda base ainda não é conhecida. Salve quando o Finora responder.'
        : awaitingAccount
          ? 'A moeda da conta ainda não é conhecida. Salve quando o Finora responder.'
          : unreadableRecord
            ? 'Não foi possível ler o lançamento. Feche e abra de novo para tentar outra vez.'
            : awaitingRecord
              ? 'A moeda deste registro ainda não é conhecida. Salve quando o Finora responder.'
              : null
  const fields = editableFieldsOf(entry)
  // The state alone is not a guard: two submits in the same tick both read the
  // value from before the first one re-rendered.
  const submitting = useRef(false)
  // Only what the person touched is stored here. Everything else is derived
  // from the payload at render time, so a currency that resolves late (a
  // wishlist item's, say) reformats the untouched amounts instead of leaving
  // them in whatever currency was assumed on the first paint.
  const [edits, setEdits] = useState<Record<string, string>>({})
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [refused, setRefused] = useState(false)
  /** The base a save found, when it is not the one the form was drawn in. */
  const [movedTo, setMovedTo] = useState<CurrencyCode | null>(null)

  // While the denomination is unknown no currency may shape the amounts: they
  // are shown as stored, and not editable until it arrives.
  const original = (field: EditableField) => toText(entry.payload[field.key], field, currency)
  const current = (field: EditableField) => edits[field.key] ?? original(field)

  function change(field: EditableField, value: string) {
    setEdits((previous) => ({ ...previous, [field.key]: value }))
    setErrors((previous) => ({ ...previous, [field.key]: '' }))
  }

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (submitting.current || busy || reason !== null || currency === null) return

    const nextErrors: Record<string, string> = {}
    const revised: Record<string, unknown> = { ...entry.payload }
    for (const field of fields) {
      const raw = current(field)
      const parsed = parseField(raw, field, currency)
      if (parsed.error) {
        nextErrors[field.key] = parsed.error
        continue
      }
      // An untouched field keeps its queued value byte for byte: re-parsing it
      // could reformat a stored 25 into 25.0 or trim a note for no reason.
      if (raw === original(field)) continue
      if (parsed.value === undefined) {
        delete revised[field.key]
      } else {
        revised[field.key] = parsed.value
      }
    }
    setErrors(nextErrors)
    if (Object.keys(nextErrors).length > 0) return
    if (droppedAccount) {
      if (droppedAccount.savedAccountId === null) delete revised.accountId
      else revised.accountId = droppedAccount.savedAccountId
    }
    if (unsendable) {
      setRefused(true)
      return
    }

    submitting.current = true
    setBusy(true)
    onBusyChange(true)
    setFailed(false)
    setMovedTo(null)
    try {
      // The currency on screen is the one stamped; the provider refuses, and
      // saves nothing, if the base it finds is not the one this form was drawn in.
      await vault.reviseAndRetry(entry.clientMutationId, revised, { expectedCurrency: resolved })
      onBusyChange(false)
      onClose()
    } catch (error) {
      if (error instanceof BaseCurrencyChangedError) {
        setMovedTo(error.baseCurrency)
        // Redraw in the base that was found; the form reads it like any other.
        void queryClient.invalidateQueries({ queryKey: SETTINGS_KEY })
      } else {
        setFailed(true)
      }
      setBusy(false)
      onBusyChange(false)
    } finally {
      submitting.current = false
    }
  }

  return (
    <form onSubmit={(event) => void handleSubmit(event)} noValidate>
      <div className="form-grid">
        <p className="sync-note">
          Ajuste os valores de “{entry.label}” e tente de novo. A alteração volta para a fila como
          pendente e é enviada na próxima sincronização.
        </p>

        {droppedAccount && (
          <p className="sync-note" role="status">
            {droppedAccount.chosenCurrency
              ? `A conta escolhida é em ${droppedAccount.chosenCurrency} e o lançamento é em ${currency}`
              : 'A conta escolhida é de outra moeda'}
            : ele será reenviado sem a troca de conta.
          </p>
        )}

        {fields.map((field) => {
          const label =
            field.kind === 'money' && currency !== null ? `${field.label} (${currency})` : field.label
          const common = {
            value: current(field),
            disabled: currency === null && field.kind === 'money',
            onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
              change(field, event.target.value),
          }
          const whole = currency !== null && currencyFractionDigits(currency) === 0
          const inputMode =
            field.kind === 'integer' || (field.kind === 'money' && whole)
              ? 'numeric'
              : field.kind === 'money'
                ? 'decimal'
                : undefined
          return (
            <FormField key={field.key} label={label} error={errors[field.key] || undefined}>
              {field.kind === 'longText' ? (
                <textarea className="textarea" rows={3} {...common} />
              ) : (
                <input
                  className="input"
                  autoComplete="off"
                  inputMode={inputMode}
                  placeholder={field.kind === 'money' ? (whole ? '0' : '0,00') : undefined}
                  type={field.kind === 'date' ? 'date' : field.kind === 'url' ? 'url' : 'text'}
                  {...common}
                />
              )}
            </FormField>
          )
        })}

        {failed && (
          <p role="alert" className="field-error">
            Não foi possível salvar a alteração. Tente novamente.
          </p>
        )}

        {refused && (
          <p role="alert" className="field-error">
            {UNSENT_PARENT}
          </p>
        )}

        {movedTo && (
          <p role="alert" className="field-error">
            A moeda base agora é {movedTo}. Revise os valores e salve de novo.
          </p>
        )}

        {reason && (
          <p id={reasonId} className="sync-note" role="status">
            {reason}
          </p>
        )}
        {/* Same footer as FormActions, but Cancelar is only off while a save is in
            flight: a wait for the currency has no deadline, so it must not trap. */}
        <div className="form-footer">
          <DialogBusy busy={busy} />
          <DialogCancelButton onCancel={onClose} disabled={busy} />
          <button
            type="submit"
            className="btn btn-primary"
            disabled={busy || reason !== null}
            aria-describedby={reason ? reasonId : undefined}
          >
            {busy ? 'Salvando…' : checkingBase ? 'Verificando a moeda…' : 'Salvar e tentar de novo'}
          </button>
        </div>
      </div>
    </form>
  )
}

interface EditAndRetryDialogProps {
  /** The entry being edited; null keeps the dialog closed. */
  entry: OutboxEntry | null
  onClose: () => void
}

const TITLE = 'Editar e tentar de novo'

export default function EditAndRetryDialog({ entry, onClose }: EditAndRetryDialogProps) {
  const [saving, setSaving] = useState(false)

  // Closing unmounts the form, and with it the only place a failed save would
  // be reported: the change would look abandoned while it silently was not
  // saved. So nothing closes the dialog until the save settles. The X and the
  // native close go through `onClose`; Escape is a cancelable `cancel` on the
  // <dialog>, which does not bubble, hence the capture listener.
  //
  // Chromium does not always let the page refuse: a second Escape with no user
  // activation in between raises a `cancel` that is not cancelable, and the
  // native dialog closes while React still holds it open (so the failure alert
  // would be invisible and "Editar" on the same entry would do nothing). That
  // close is undone here by opening the dialog again.
  useEffect(() => {
    if (!saving) return
    const isOurs = (event: Event): event is Event & { target: HTMLDialogElement } =>
      event.target instanceof HTMLDialogElement && event.target.getAttribute('aria-label') === TITLE
    const refuse = (event: Event) => {
      if (isOurs(event)) event.preventDefault()
    }
    const reopen = (event: Event) => {
      if (isOurs(event) && !event.target.open) event.target.showModal()
    }
    document.addEventListener('cancel', refuse, true)
    document.addEventListener('close', reopen, true)
    return () => {
      document.removeEventListener('cancel', refuse, true)
      document.removeEventListener('close', reopen, true)
    }
  }, [saving])

  return (
    <Dialog
      open={entry !== null}
      title={TITLE}
      onClose={saving ? () => undefined : onClose}
      wide
    >
      {/* Keyed by the entry so the form always starts from the queued values. */}
      {entry && (
        <EditForm
          key={entry.clientMutationId}
          entry={entry}
          onClose={onClose}
          onBusyChange={setSaving}
        />
      )}
    </Dialog>
  )
}
