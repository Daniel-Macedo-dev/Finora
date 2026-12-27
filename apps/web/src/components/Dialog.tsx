import {
  createContext,
  useCallback,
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
import { cn } from 'cn'
import { DialogBusyContext, useSaveHold, useStayWhileHeld, wasLastSaveRefused } from './dialogBusy'
import { AlertDialogDescription, AlertDialogFooter } from './ui/alert-dialog'
import { Button } from './ui/button'
import { DialogHeader as KitHeader, DialogTitle as KitTitle, dialogContentClass } from './ui/dialog'
import './Dialog.css'

interface DialogProps {
  open: boolean
  title: string
  /** Gets the native event when the platform itself is closing the dialog. */
  onClose: (event?: SyntheticEvent) => void
  children: ReactNode
  /** Wider layout for forms with two columns. */
  wide?: boolean
  /** A save sent from a footer of its own is unanswered; FormActions says so itself. */
  busy?: boolean
  /** Something would be lost that no field on screen can show. */
  dirty?: boolean
  /** false while nothing is worth keeping; a refused save overrides it. */
  askBeforeClose?: boolean
  /** For a question to confirm: the kit's narrow frame. */
  narrow?: boolean
}

interface DialogGuard {
  /** Runs `proceed` at once, or after asking when what was typed would be lost. */
  requestClose: (proceed: () => void) => void
}

/* The widths that are not a question's are a variable, read by Dialog.css: a page
   sheet with a wider content sets `width` and is obeyed. */
const WIDTH = '[--dialog-width:--theme(--container-lg)]'
const WIDE = '[--dialog-width:--theme(--container-2xl)]'
const NARROW = 'sm:max-w-sm'

/* The frame pads the sides and the top, so a page sheet's padding on the body
   would be added to it. Content that scrolls itself marks itself with
   `data-fills`, and is then given the height that is left.
   A record's name with no spaces breaks instead of scrolling the dialog
   sideways: `anywhere`, so that grid and flex children shrink with it. Buttons
   and labels keep their ordinary words whole, and so do the columns of a
   table, which scrolls inside its own wrapper. */
const BODY = cn(
  'dialog-body p-0 pb-4',
  'wrap-anywhere [&_:is(button,label,legend,table)]:wrap-break-word',
  'has-[>[data-fills]]:flex has-[>[data-fills]]:min-h-0 has-[>[data-fills]]:flex-col',
)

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
 * While a save inside it is unanswered it cannot be left (see useSaveHold).
 * Otherwise, closing it by Escape, "Fechar" or "Cancelar" asks first when the
 * person changed one of its fields. Code that closes it, after a save for one,
 * is never asked.
 */
export default function Dialog({
  open,
  title,
  onClose,
  children,
  wide,
  busy = false,
  dirty = false,
  askBeforeClose = true,
  narrow = false,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const [question, setQuestion] = useState<{ proceed: () => void } | null>(null)
  const hasTypedContent = useTypedContent(ref, open)

  // The saves the footers inside have on their way, and those that still hold.
  const [footers, setFooters] = useState({ saving: 0, holding: 0 })
  const tellFooterSave = useCallback((holds: boolean) => {
    const count = (by: number) =>
      setFooters(({ saving, holding }) => ({ saving: saving + by, holding: holding + (holds ? by : 0) }))
    count(1)
    return () => count(-1)
  }, [])
  const unanswered = busy || footers.holding > 0
  const { held } = useSaveHold(open && unanswered)
  useStayWhileHeld(held, ref)

  // Whether that save was refused, read as its answer arrives. A new one
  // starts clean; a footer that only registers again, answered, changes nothing.
  const refused = useRef(false)
  useLayoutEffect(() => {
    if (!unanswered) return
    refused.current = false
    return () => {
      refused.current = wasLastSaveRefused()
    }
  }, [unanswered])

  // While a save is on its way, held by it or not, "not saved" could be false.
  // Once refused it is true, however long the save stays pending.
  const saving = busy || footers.saving > 0
  const needsAsking = () =>
    (refused.current || (askBeforeClose && !saving)) && (dirty || hasTypedContent())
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
    }),
    [],
  )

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
        // `dialog` holds the page still behind, and is what page sheets reach.
        className={cn('dialog', dialogContentClass, narrow ? NARROW : wide ? WIDE : WIDTH)}
        // The frame alone is on the kit: what a page puts inside keeps its rules.
        data-kit="self"
        aria-label={title}
        // Both bubble from inside: a nested dialog, a dismissed file picker.
        onClose={(event) => {
          if (event.target !== event.currentTarget) return
          // A native close nothing could refuse: React still shows it, so show it.
          if (held) event.currentTarget.showModal()
          else onClose(event)
        }}
        onCancel={(event) => {
          if (event.target !== event.currentTarget) return
          if (held) {
            event.preventDefault()
          } else if (needsAsking()) {
            event.preventDefault()
            setQuestion({ proceed: () => onClose() })
          } else {
            onClose(event)
          }
        }}
      >
        <DialogHeader
          title={title}
          disabled={held}
          onClose={() => guard.requestClose(() => onClose())}
        />
        <div className={BODY}>
          <DialogBusyContext.Provider value={tellFooterSave}>{children}</DialogBusyContext.Provider>
        </div>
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

interface DialogHeaderProps {
  title: string
  onClose: () => void
  disabled?: boolean
}

function DialogHeader({ title, onClose, disabled }: DialogHeaderProps) {
  return (
    <KitHeader data-kit="">
      {/* Room for the button, which sits over the corner. A long name wraps, on
          lines that do not touch; the empty boxes take back the extra leading,
          so a title of one line stays 16px high, where it was. */}
      <KitTitle className="pr-8 leading-snug wrap-break-word before:-mb-[3px] before:block after:-mt-[3px] after:block">
        {title}
      </KitTitle>
      <Button
        variant="ghost"
        size="icon"
        className="absolute top-2 right-2"
        onClick={onClose}
        disabled={disabled}
        aria-label="Fechar"
      >
        <X aria-hidden="true" />
      </Button>
    </KitHeader>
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

  const lost = 'Se você descartar, o que está nestes campos se perde.'

  // The buttons only move the screen along: the offline sweep leaves them on.
  return (
    <dialog
      ref={ref}
      role="alertdialog"
      className={cn('dialog', dialogContentClass, NARROW)}
      data-kit="self"
      aria-label={QUESTION}
      aria-describedby={textId}
      onClose={onKeep}
      onCancel={onKeep}
    >
      <DialogHeader title={QUESTION} onClose={onKeep} />
      <div data-kit="" className="dialog-body flex flex-col gap-4 pb-4">
        <AlertDialogDescription id={textId}>{lost}</AlertDialogDescription>
        <AlertDialogFooter className="form-footer">
          <Button
            ref={keep}
            variant="outline"
            className={cn('btn btn-secondary', 'h-auto min-h-8 py-1 whitespace-normal')}
            onClick={onKeep}
            data-offline-allowed="true"
          >
            Continuar preenchendo
          </Button>
          <Button
            variant="destructive"
            className={cn('btn btn-danger', 'h-auto min-h-8 py-1 whitespace-normal')}
            onClick={onDiscard}
            data-offline-allowed="true"
          >
            Descartar
          </Button>
        </AlertDialogFooter>
      </div>
    </dialog>
  )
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
  const leave = () => (dialog && !goesBack ? dialog.requestClose(onCancel) : onCancel())
  return (
    // `btn` for the page sheets that lay a footer's buttons out.
    <Button
      variant="outline"
      className={cn('btn btn-secondary', 'h-auto min-h-8 py-1 whitespace-normal')}
      onClick={leave}
      disabled={disabled}
    >
      {children}
    </Button>
  )
}
