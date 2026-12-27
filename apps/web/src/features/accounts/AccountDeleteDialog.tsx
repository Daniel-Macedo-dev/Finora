import Dialog from '../../components/Dialog'
import { serverMessage } from './api'
import type { Account } from './types'

interface AccountDeleteDialogProps {
  /** The account asked about; null keeps the dialog closed. */
  account: Account | null
  busy: boolean
  /** Another account's delete is still on its way. */
  blocked: boolean
  error: unknown
  onConfirm: () => void
  onCancel: () => void
}

/**
 * Confirmation for a delete the server may still refuse.
 *
 * It is not the shared ConfirmDialog because a refusal has to stay next to the
 * button that caused it: an account with transactions cannot be deleted, and
 * the reason (and the way out, archiving) is the one thing the person needs to
 * read after pressing Excluir.
 */
export default function AccountDeleteDialog({
  account,
  busy,
  blocked,
  error,
  onConfirm,
  onCancel,
}: AccountDeleteDialogProps) {
  return (
    <Dialog open={account !== null} title="Excluir conta" onClose={onCancel} narrow>
      <p className="account-confirm-message">
        Excluir a conta &ldquo;{account?.name}&rdquo;? Esta ação não pode ser desfeita. Se a conta já
        tem lançamentos, arquive-a em vez de excluir.
      </p>
      {error != null && (
        <div role="alert" className="field-error account-confirm-error">
          {serverMessage(error)}
        </div>
      )}
      <div className="form-footer">
        <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
          Cancelar
        </button>
        <button type="button" className="btn btn-danger" onClick={onConfirm} disabled={busy || blocked}>
          {busy ? 'Aguarde…' : 'Excluir'}
        </button>
      </div>
    </Dialog>
  )
}
