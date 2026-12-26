import { useCallback, useEffect, useRef, useState, type ReactNode, type SyntheticEvent } from 'react'
import { X } from 'lucide-react'
import { DialogBusyContext, useSaveHold, useStayWhileHeld } from './dialogBusy'
import './Dialog.css'

interface DialogProps {
  open: boolean
  title: string
  onClose: (event?: SyntheticEvent) => void
  children: ReactNode
  /** Wider layout for forms with two columns. */
  wide?: boolean
  /** A save sent from a footer of its own is unanswered; FormActions says so itself. */
  busy?: boolean
}

/**
 * Modal dialog built on the native <dialog> element: focus trapping, Escape
 * handling and inert background come from the platform. While a save inside it
 * is unanswered it cannot be left (see useSaveHold).
 */
export default function Dialog({ open, title, onClose, children, wide, busy = false }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLElement | null>(null)

  const [busyFooters, setBusyFooters] = useState(0)
  const holdForFooter = useCallback(() => {
    setBusyFooters((count) => count + 1)
    return () => setBusyFooters((count) => count - 1)
  }, [])
  const { held } = useSaveHold(open && (busy || busyFooters > 0))
  useStayWhileHeld(held, ref)

  // Chromium lets a page refuse only the first `cancel`, so Esc is stopped at
  // the key. On the document: a button that turns disabled drops the focus to
  // <body>. An open menu, or a dialog above this one, keeps its own Esc.
  useEffect(() => {
    if (!held) return
    const refuseEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      const owner = (event.target as Element).closest?.('dialog, [role="menu"], [role="listbox"]')
      if (!owner || owner === ref.current) event.preventDefault()
    }
    document.addEventListener('keydown', refuseEscape, true)
    return () => document.removeEventListener('keydown', refuseEscape, true)
  }, [held])

  function leave(event: SyntheticEvent) {
    if (!held) onClose(event)
  }

  useEffect(() => {
    const dialog = ref.current
    if (!dialog) {
      return
    }
    if (open && !dialog.open) {
      opener.current = document.activeElement as HTMLElement | null
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  // Closing unmounts the <dialog> before the platform can run its own focus
  // restoration, so without this the caret lands on <body> and a keyboard user
  // loses their place — right after being asked about something destructive,
  // which is the worst moment to be dropped at the top of the page.
  useEffect(() => {
    if (!open) {
      return
    }
    return () => {
      const target = opener.current
      opener.current = null
      if (target?.isConnected) {
        target.focus()
      }
    }
  }, [open])

  if (!open) {
    return null
  }

  return (
    <dialog
      ref={ref}
      className={`dialog ${wide ? 'dialog-wide' : ''}`}
      aria-label={title}
      onClose={(event) => {
        // A native close nothing could refuse: React still shows it, so show it.
        if (held && event.target === event.currentTarget) event.currentTarget.showModal()
        leave(event)
      }}
      onCancel={(event) => {
        if (held && event.target === event.currentTarget) event.preventDefault()
        leave(event)
      }}
    >
      <div className="dialog-header">
        <h2 className="dialog-title">{title}</h2>
        <button
          type="button"
          className="dialog-close"
          onClick={leave}
          disabled={held}
          // As a disabled .btn looks.
          style={held ? { opacity: 0.55, cursor: 'not-allowed' } : undefined}
          aria-label="Fechar"
        >
          <X size={18} aria-hidden="true" />
        </button>
      </div>
      <div className="dialog-body">
        <DialogBusyContext.Provider value={holdForFooter}>{children}</DialogBusyContext.Provider>
      </div>
    </dialog>
  )
}
