import { UnconfirmedSaveError } from '../lib/api'
import { useFooterBusy } from './dialogBusy'

interface FormActionsProps {
  /** A save is on the wire. A read the form waits for is `submitDisabled`. */
  busy: boolean
  /** Only the submit button waits: nothing was sent, so nothing is held. */
  submitDisabled?: boolean
  submitLabel: string
  busyLabel?: string
  onCancel: () => void
}

/** A row of its own in a footer: the save may be left behind without its answer. */
export function UnconfirmedNote() {
  return (
    <p role="alert" className="field-error" style={{ flexBasis: '100%', margin: 0 }}>
      {new UnconfirmedSaveError().message}
    </p>
  )
}

/** Standard dialog-form footer: cancel + submit with busy state. */
export default function FormActions({
  busy,
  submitDisabled = false,
  submitLabel,
  busyLabel = 'Salvando…',
  onCancel,
}: FormActionsProps) {
  const { held, unconfirmed } = useFooterBusy(busy)
  return (
    <div className="form-footer">
      {unconfirmed && <UnconfirmedNote />}
      <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={held}>
        Cancelar
      </button>
      <button type="submit" className="btn btn-primary" disabled={busy || submitDisabled}>
        {busy ? busyLabel : submitLabel}
      </button>
    </div>
  )
}
