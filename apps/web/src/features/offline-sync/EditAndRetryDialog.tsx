import { useEffect, useId, useRef, useState, type ChangeEvent, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import Dialog from '../../components/Dialog'
import FormField from '../../components/FormField'
import { currencyFractionDigits, parseMoneyInput, type CurrencyCode } from '../../lib/money'
import type { OutboxEntry } from '../../offline/outbox/types'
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
    if (currency === null) return String(value).replace('.', ',')
    const amount = Number(value)
    if (!Number.isFinite(amount)) return String(value)
    const digits = currencyFractionDigits(currency)
    // A yen amount is whole. A fractional one is still shown as stored, so it
    // stays visibly wrong and is refused on save instead of being rounded.
    if (digits === 0) return Number.isInteger(amount) ? String(amount) : String(amount).replace('.', ',')
    return amount.toFixed(digits).replace('.', ',')
  }
  if (field.kind === 'date' && typeof value === 'string') {
    return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : ''
  }
  return String(value)
}

/**
 * Yen is shown as "JP¥ 1.500", so that is how people type it. `parseMoneyInput`
 * reads a lone dot as a decimal point, which would turn 1.500 into 1,5 and
 * refuse it; for a currency with no centavos a dot followed by exactly three
 * digits can only be a thousands separator.
 */
function normalizeAmount(raw: string, currency: CurrencyCode): string {
  const trimmed = raw.trim()
  if (currencyFractionDigits(currency) === 0 && /^[1-9]\d{0,2}(\.\d{3})+$/.test(trimmed)) {
    return trimmed.replace(/\./g, '')
  }
  return trimmed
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
  if (!raw.trim()) {
    return field.required ? { error: 'Informe um valor maior que zero.' } : {}
  }
  const digits = currencyFractionDigits(currency)
  const value = parseMoneyInput(normalizeAmount(raw, currency), currency)
  if (value === null) {
    if (digits === 0 && parseMoneyInput(raw, 'BRL') !== null) {
      return { error: `${currency} não tem centavos: informe um valor inteiro.` }
    }
    return { error: 'Informe um valor numérico válido.' }
  }
  if (digits > 0 && Math.abs(value * 100 - Math.round(value * 100)) > 1e-6) {
    return { error: 'Use no máximo duas casas decimais.' }
  }
  if ((field.required || field.positive) && value <= 0) {
    return { error: 'Informe um valor maior que zero.' }
  }
  if (value < 0) return { error: 'Informe um valor igual ou maior que zero.' }
  return { value }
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

interface EditFormProps {
  entry: OutboxEntry
  onClose: () => void
  /** Reported so the dialog can refuse to close while a save is in flight. */
  onBusyChange: (busy: boolean) => void
}

function EditForm({ entry, onClose, onBusyChange }: EditFormProps) {
  const vault = useVault()
  const queryClient = useQueryClient()
  // The one denomination of this form: what it draws, what it validates the
  // typed amounts in, and what it hands to `reviseAndRetry`. It is read once,
  // here; the save does not look anything up again.
  const { currency, resolved, awaitingParent, awaitingBase, awaitingAccount, checkingBase } =
    useEntryCurrencyState(entry)
  // `currency` is null when there is no denomination to type amounts in: a
  // child whose parent is unknown, a new root whose base is unknown, or a
  // transaction whose account is unknown. No currency is invented for any.
  const reasonId = useId()
  // Why the save is off, said in words and tied to the button by aria-describedby.
  const reason = awaitingParent
    ? 'Aguardando a moeda do item para salvar.'
    : checkingBase
      ? 'Verificando a moeda base antes de salvar.'
      : awaitingBase
        ? 'A moeda base ainda não é conhecida. Conecte-se para salvar.'
        : awaitingAccount
          ? 'A moeda da conta ainda não é conhecida. Conecte-se para salvar.'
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
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>
            Cancelar
          </button>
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
