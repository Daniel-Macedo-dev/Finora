import { useEffect } from 'react'
import Dialog from '../../components/Dialog'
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
      updateMutation.mutate({ id: editing.id, request, version: editing.version }, { onSuccess })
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
      <TransactionForm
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
