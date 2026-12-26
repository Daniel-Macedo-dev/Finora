import {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from 'react'
import { X } from 'lucide-react'
import './Dialog.css'

interface DialogProps {
  open: boolean
  title: string
  /** Gets the native event when the platform itself is closing the dialog. */
  onClose: (event?: SyntheticEvent) => void
  children: ReactNode
  /** Wider layout for forms with two columns. */
  wide?: boolean
  /** Something would be lost that no field on screen can show. */
  dirty?: boolean
  /** false for a dialog that holds nothing worth keeping. */
  askBeforeClose?: boolean
}

interface DialogGuard {
  /** Runs `proceed` at once, or after asking when what was typed would be lost. */
  requestClose: (proceed: () => void) => void
  /** Held while a save is unanswered; the result releases it. */
  holdBusy: () => () => void
}

const DialogContext = createContext<DialogGuard | null>(null)

/** The modals on screen, the top one last: only that one answers Escape. */
const stack: HTMLDialogElement[] = []

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement

/** Inputs that never hold typed content. */
const IGNORED_INPUTS = new Set(['button', 'file', 'hidden', 'image', 'reset', 'search', 'submit'])

/** What a person can do that comes ahead of a change. */
const BEFORE_A_CHANGE = ['focusin', 'pointerdown', 'keydown', 'beforeinput']
/** What only a person's change raises: a value set by code raises neither. */
const A_CHANGE = ['input', 'change']

/** A field of this dialog, not of one nested in it, whose value is worth keeping. */
function isField(node: EventTarget, dialog: HTMLDialogElement): node is Field {
  const holdsContent =
    node instanceof HTMLInputElement
      ? !IGNORED_INPUTS.has(node.type)
      : node instanceof HTMLSelectElement || node instanceof HTMLTextAreaElement
  // `data-saves-at-once` marks a control whose change is sent as it is made.
  return holdsContent && !(node as Field).hasAttribute('data-saves-at-once') && (node as Field).closest('dialog') === dialog
}

function valueOf(field: Field): string {
  return field.type === 'checkbox' || field.type === 'radio'
    ? String((field as HTMLInputElement).checked)
    : field.value
}

/**
 * Follows what the person changes in the dialog's own fields. The answer is true
 * while one of them differs from its value before their first change.
 */
function useTypedContent(ref: RefObject<HTMLDialogElement | null>, open: boolean) {
  const before = useRef(new Map<Field, string>())
  const touched = useRef(new Set<Field>())

  useEffect(() => {
    const dialog = ref.current
    if (!open || !dialog) return
    const values = before.current
    const changed = touched.current
    const fields = () =>
      Array.from(dialog.querySelectorAll('input, select, textarea')).filter((node) => isField(node, dialog))

    // Read again ahead of anything the person does, so that what the code put
    // in an untouched field is never taken for typing.
    function remember() {
      for (const field of fields()) {
        if (!changed.has(field)) values.set(field, valueOf(field))
      }
    }
    function mark({ target }: Event) {
      if (!target || !isField(target, dialog!)) return
      // Picking a radio also unpicks its group, with no event of its own.
      const group =
        target.type === 'radio' && target.getAttribute('name')
          ? fields().filter((field) => field.type === 'radio' && field.getAttribute('name') === target.getAttribute('name'))
          : [target]
      for (const field of group) changed.add(field)
    }

    for (const type of BEFORE_A_CHANGE) dialog.addEventListener(type, remember, true)
    for (const type of A_CHANGE) dialog.addEventListener(type, mark, true)
    return () => {
      for (const type of BEFORE_A_CHANGE) dialog.removeEventListener(type, remember, true)
      for (const type of A_CHANGE) dialog.removeEventListener(type, mark, true)
      values.clear()
      changed.clear()
    }
  }, [ref, open])

  // A field that left the screen is not counted: `dirty` speaks for it.
  return () =>
    Array.from(touched.current).some(
      (field) => field.isConnected && valueOf(field) !== before.current.get(field),
    )
}

/**
 * Modal dialog built on the native <dialog> element: focus trapping and inert
 * background come from the platform.
 *
 * Closing it by Escape, "Fechar" or "Cancelar" asks first when the person
 * changed one of its fields. Code that closes it, after a save for one, is
 * never asked, and neither is anyone while a save is unanswered.
 */
export default function Dialog({
  open,
  title,
  onClose,
  children,
  wide,
  dirty = false,
  askBeforeClose = true,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const busy = useRef(0)
  const [question, setQuestion] = useState<{ proceed: () => void } | null>(null)
  const hasTypedContent = useTypedContent(ref, open)

  const needsAsking = () => askBeforeClose && busy.current === 0 && (dirty || hasTypedContent())
  // For the listeners and the footer, which outlive the render that made them.
  const latest = useRef({ needsAsking, asking: false, close: () => onClose() })
  useLayoutEffect(() => {
    latest.current = { needsAsking, asking: question !== null, close: () => onClose() }
  })

  const guard = useMemo<DialogGuard>(
    () => ({
      requestClose(proceed) {
        if (latest.current.needsAsking()) setQuestion({ proceed })
        else proceed()
      },
      holdBusy() {
        busy.current += 1
        return () => {
          busy.current -= 1
        }
      },
    }),
    [],
  )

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

  // Escape is answered at keydown. Refusing the `cancel` that follows is not
  // enough: on a second Escape Chromium closes the dialog anyway.
  useEffect(() => {
    const dialog = ref.current
    if (!open || !dialog) return
    stack.push(dialog)
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented || stack[stack.length - 1] !== dialog) return
      if (event.repeat) {
        // A held key does not go on to close what the first press left open.
        event.preventDefault()
      } else if (latest.current.asking) {
        event.preventDefault()
        setQuestion(null)
      } else if (latest.current.needsAsking()) {
        event.preventDefault()
        setQuestion({ proceed: latest.current.close })
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      stack.splice(stack.indexOf(dialog), 1)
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
    if (question) setQuestion(null)
    return null
  }

  return (
    <DialogContext value={guard}>
      <dialog
        ref={ref}
        className={`dialog ${wide ? 'dialog-wide' : ''}`}
        aria-label={title}
        // Both bubble from inside: a nested dialog, a dismissed file picker.
        onClose={(event) => {
          if (event.target === event.currentTarget) onClose(event)
        }}
        onCancel={(event) => {
          if (event.target !== event.currentTarget) return
          if (needsAsking()) {
            event.preventDefault()
            setQuestion({ proceed: () => onClose() })
          } else {
            onClose(event)
          }
        }}
      >
        <DialogHeader title={title} onClose={() => guard.requestClose(() => onClose())} />
        <div className="dialog-body">{children}</div>
      </dialog>
      {question && (
        <DiscardQuestion
          onKeep={() => setQuestion(null)}
          onDiscard={() => {
            setQuestion(null)
            question.proceed()
          }}
        />
      )}
    </DialogContext>
  )
}

function DialogHeader({ title, onClose }: { title: string; onClose: () => void }) {
  return (
    <div className="dialog-header">
      <h2 className="dialog-title">{title}</h2>
      <button type="button" className="dialog-close" onClick={onClose} aria-label="Fechar">
        <X size={18} aria-hidden="true" />
      </button>
    </div>
  )
}

const QUESTION = 'Descartar o que você preencheu?'

/** Asked over the form, which stays as it is underneath. */
function DiscardQuestion({ onKeep, onDiscard }: { onKeep: () => void; onDiscard: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  const keep = useRef<HTMLButtonElement>(null)
  const textId = useId()

  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null
    ref.current?.showModal()
    keep.current?.focus()
    return () => {
      if (returnTo?.isConnected) returnTo.focus()
    }
  }, [])

  // The buttons only move the screen along: the offline sweep leaves them on.
  return (
    <dialog
      ref={ref}
      role="alertdialog"
      className="dialog"
      aria-label={QUESTION}
      aria-describedby={textId}
      onClose={onKeep}
      onCancel={onKeep}
    >
      <DialogHeader title={QUESTION} onClose={onKeep} />
      <div className="dialog-body">
        <p id={textId} className="dialog-question-text">
          Esses dados ainda não foram salvos.
        </p>
        <div className="form-footer">
          <button ref={keep} type="button" className="btn btn-secondary" onClick={onKeep} data-offline-allowed="true">
            Continuar preenchendo
          </button>
          <button type="button" className="btn btn-danger" onClick={onDiscard} data-offline-allowed="true">
            Descartar
          </button>
        </div>
      </div>
    </dialog>
  )
}

/**
 * Tells the dialog a save is unanswered: it then closes without asking, since
 * "not saved" could be false. Released when this leaves the screen.
 */
export function DialogBusy({ busy }: { busy: boolean }) {
  const dialog = useContext(DialogContext)
  useLayoutEffect(() => {
    if (busy) return dialog?.holdBusy()
  }, [busy, dialog])
  return null
}

interface DialogCancelButtonProps {
  onCancel: () => void
  disabled?: boolean
  /** This press goes back a step instead of leaving: nothing to ask. */
  goesBack?: boolean
  children?: ReactNode
}

/** The footer's "Cancelar" or "Fechar": it asks as Escape and the X do. */
export function DialogCancelButton({
  onCancel,
  disabled,
  goesBack = false,
  children = 'Cancelar',
}: DialogCancelButtonProps) {
  const dialog = useContext(DialogContext)
  return (
    <button
      type="button"
      className="btn btn-secondary"
      onClick={() => (dialog && !goesBack ? dialog.requestClose(onCancel) : onCancel())}
      disabled={disabled}
    >
      {children}
    </button>
  )
}
