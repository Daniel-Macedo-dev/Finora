import { useEffect, type ComponentProps } from 'react'
import Dialog from '../../components/Dialog'
import { useConnectionNotice } from '../../components/connectionNotice'
import { OfflineMutationError } from '../../lib/api'
import { isDesktopApp } from '../../lib/desktop'
import { useConnection } from '../../offline/connection'
import TransactionForm from './TransactionForm'
import { useCreateTransaction, useUpdateTransaction } from './api'
import type { Transaction, TransactionRequest } from './types'
import './transactions.css'

interface TransactionDialogProps {
  open: boolean
  /** The record being edited; absent for a new one. */
  editing?: Transaction | null
  onClose: () => void
  /** Called after a save, before the dialog closes. */
  onSaved?: (request: TransactionRequest) => void
}

/**
 * The form, told when a save cannot go anywhere and would leave the dialog
 * waiting. Read here, inside the open dialog, so a page keeping it closed needs
 * no connection provider.
 */
function ConnectedForm(props: Omit<ComponentProps<typeof TransactionForm>, 'offlineRefusal'>) {
  const notice = useConnectionNotice()
  const { retry } = useConnection()
  const { submitError } = props

  // Windows app, copy unlocked offline: the client refused without asking the
  // API. Ask now, so the copy goes back online and the next save is sent.
  useEffect(() => {
    if (isDesktopApp() && submitError instanceof OfflineMutationError) retry()
  }, [submitError, retry])

  return <TransactionForm {...props} offlineRefusal={notice?.refusal} />
}

/**
 * The transaction form in its dialog, with the save logic (the offline queue
 * included). The transactions page and the frame's "Anotar gasto" share it.
 */
export default function TransactionDialog({
  open,
  editing = null,
  onClose,
  onSaved,
}: TransactionDialogProps) {
  const createMutation = useCreateTransaction()
  const updateMutation = useUpdateTransaction()
  const resetCreate = createMutation.reset
  const resetUpdate = updateMutation.reset

  // A refusal belongs to the attempt that got it, not to the next opening.
  useEffect(() => {
    if (!open) return
    resetCreate()
    resetUpdate()
  }, [open, resetCreate, resetUpdate])

  function handleSubmit(request: TransactionRequest) {
    const onSuccess = () => {
      onSaved?.(request)
      onClose()
    }
    if (editing) {
      updateMutation.mutate(
        { id: editing.id, request, version: editing.version, currency: editing.currency },
        { onSuccess },
      )
    } else {
      createMutation.mutate(request, { onSuccess })
    }
  }

  return (
    <Dialog
      open={open}
      title={editing ? 'Editar transação' : 'Nova transação'}
      onClose={onClose}
      wide
    >
      <ConnectedForm
        key={editing?.id ?? 'new'}
        initial={editing ?? undefined}
        busy={createMutation.isPending || updateMutation.isPending}
        submitError={editing ? updateMutation.error : createMutation.error}
        onSubmit={handleSubmit}
        onCancel={onClose}
      />
    </Dialog>
  )
}
