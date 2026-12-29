import { cn } from 'cn'
import { UnconfirmedSaveError } from '../lib/api'
import { WRAPS } from './buttonClasses'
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
    // `form-footer` for the page sheets that lay a footer out; it also lets the
    // note take a row of its own.
    <DialogFooter data-kit="" className="form-footer">
      {unconfirmed && <UnconfirmedNote />}
      <DialogCancelButton onCancel={onCancel} disabled={held} />
      {/* Grows only when large text wraps the label. */}
      <Button
        type="submit"
        className={cn('btn btn-primary', WRAPS)}
        disabled={busy || submitDisabled}
      >
        {busy ? busyLabel : submitLabel}
      </Button>
    </DialogFooter>
  )
}
