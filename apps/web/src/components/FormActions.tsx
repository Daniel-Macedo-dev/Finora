import { UnconfirmedSaveError } from '../lib/api'
import { DialogCancelButton } from './Dialog'
import { useFooterBusy } from './dialogBusy'
import { Button } from './ui/button'
import { DialogFooter } from './ui/dialog'

interface FormActionsProps {
  /** A save is on the wire. A read the form waits for is `submitDisabled`. */
  busy: boolean
  /** Only the submit button waits: nothing was sent, so nothing is held. */
  submitDisabled?: boolean
  submitLabel: string
  busyLabel?: string
  onCancel: () => void
  /** Draws the footer with the interface kit's parts, in a kit dialog. */
  kit?: boolean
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
  kit,
}: FormActionsProps) {
  const { held, unconfirmed } = useFooterBusy(busy)
  if (kit) {
    return (
      // The note takes a row of its own, so the row may wrap.
      <DialogFooter className="sm:flex-wrap">
        {unconfirmed && <UnconfirmedNote />}
        <DialogCancelButton onCancel={onCancel} disabled={held} />
        {/* Grows only when large text wraps the label. */}
        <Button type="submit" className="h-auto min-h-8 py-1 whitespace-normal" disabled={busy || submitDisabled}>
          {busy ? busyLabel : submitLabel}
        </Button>
      </DialogFooter>
    )
  }
  return (
    <div className="form-footer">
      {unconfirmed && <UnconfirmedNote />}
      <DialogCancelButton onCancel={onCancel} disabled={held} />
      <button type="submit" className="btn btn-primary" disabled={busy || submitDisabled}>
        {busy ? busyLabel : submitLabel}
      </button>
    </div>
  )
}
