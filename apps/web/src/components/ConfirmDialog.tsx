import { cn } from 'cn'
import Dialog from './Dialog'
import { AlertDialogDescription, AlertDialogFooter } from './ui/alert-dialog'
import { Button } from './ui/button'

interface ConfirmDialogProps {
  open: boolean
  title: string
  message: string
  confirmLabel?: string
  danger?: boolean
  busy?: boolean
  /** Another record's request is still on its way: this one cannot be sent yet. */
  blocked?: boolean
  onConfirm: () => void
  onCancel: () => void
}

export default function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = 'Confirmar',
  danger = false,
  busy = false,
  blocked = false,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  return (
    <Dialog open={open} title={title} onClose={onCancel} narrow>
      <div data-kit="" className="flex flex-col gap-4">
        <AlertDialogDescription className="wrap-anywhere">{message}</AlertDialogDescription>
        <AlertDialogFooter className="form-footer">
          <Button
            variant="outline"
            className={cn('btn btn-secondary', 'h-auto min-h-8 py-1 whitespace-normal')}
            onClick={onCancel}
            disabled={busy}
          >
            Cancelar
          </Button>
          <Button
            variant={danger ? 'destructive' : 'default'}
            className={cn('btn', danger ? 'btn-danger' : 'btn-primary', 'h-auto min-h-8 py-1 whitespace-normal')}
            onClick={onConfirm}
            disabled={busy || blocked}
          >
            {busy ? 'Aguarde…' : confirmLabel}
          </Button>
        </AlertDialogFooter>
      </div>
    </Dialog>
  )
}
