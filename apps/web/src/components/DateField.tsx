import { useId, useRef, useState, type FocusEvent, type Ref } from 'react'
import { CalendarDays } from 'lucide-react'
import { ptBR } from 'react-day-picker/locale'
import { dateTextToIso, isoToDateText, maskDateText, type DateTextKind } from '../lib/dateText'
import { todayIso } from '../lib/month'
import { Calendar } from './ui/calendar'
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from './ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover'

interface DateFieldProps {
  kind?: DateTextKind
  /** ISO (`yyyy-MM-dd`, or `yyyy-MM` for a month), or '' for no value. */
  value: string
  /** `iso` is '' while the text is empty or not a real date; `text` is what is written. */
  onChange: (iso: string, text: string) => void
  id?: string
  /** ISO day: only disables the later days of the calendar. A typed one is the form's to judge. */
  max?: string
  onBlur?: (event: FocusEvent<HTMLInputElement>) => void
  required?: boolean
  disabled?: boolean
  inputRef?: Ref<HTMLInputElement>
  'aria-label'?: string
  'aria-invalid'?: boolean
  'aria-describedby'?: string
}

const PLACEHOLDERS: Record<DateTextKind, string> = { date: 'dd/mm/aaaa', month: 'mm/aaaa' }

/** The day an ISO date names, at local midnight, as the calendar reads it. */
function dayOf(iso: string | null | undefined): Date | undefined {
  if (!iso) return undefined
  const [year, month, day] = iso.split('-').map(Number)
  return new Date(year, month - 1, day)
}

/** The calendar library's short names in pt-BR drop the accent of "sáb". */
const weekdayName = (day: Date) => day.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', '')

/**
 * Puts the text in the input as typing would: the field's own `onChange` takes
 * it from there, and the dialog around it sees that the person filled it in.
 */
function enter(input: HTMLInputElement, text: string) {
  // The prototype's setter goes round React's record of the value, which would
  // otherwise take the event for one that changed nothing.
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

/**
 * A date typed as dd/mm/aaaa, with a calendar beside it, or a month typed as
 * mm/aaaa. The field keeps what is written; the form keeps the ISO value and
 * draws the error. To empty it from outside while the text is unreadable (the
 * value is already ''), change its `key`.
 */
export default function DateField({
  kind = 'date',
  value,
  onChange,
  max,
  onBlur,
  disabled,
  inputRef,
  ...input
}: DateFieldProps) {
  // null: the field shows `value`. A string is what the person has written.
  const [draft, setDraft] = useState<string | null>(null)
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    setSeen(value)
    // A value that did not come from what is written replaces it.
    if (draft !== null && (dateTextToIso(draft, kind) ?? '') !== value) setDraft(null)
  }
  const text = draft ?? isoToDateText(value, kind)

  const [open, setOpen] = useState(false)
  // A popup on <body> would sit behind a modal dialog, inert.
  const [dialog, setDialog] = useState<HTMLElement | null>(null)
  const groupRef = useRef<HTMLDivElement>(null)
  const buttonId = useId()

  const control = (
    <InputGroupInput
      {...input}
      ref={inputRef}
      className="tabular-nums"
      type="text"
      inputMode="numeric"
      autoComplete="off"
      placeholder={PLACEHOLDERS[kind]}
      disabled={disabled}
      value={text}
      onChange={(event) => {
        const written = maskDateText(event.target.value, kind)
        setDraft(written)
        onChange(dateTextToIso(written, kind) ?? '', written)
      }}
      onBlur={(event) => {
        // A readable text is rewritten the full way.
        const iso = draft === null ? null : dateTextToIso(draft, kind)
        if (iso) setDraft(iso === value ? null : isoToDateText(iso, kind))
        onBlur?.(event)
      }}
    />
  )

  // A month has no calendar.
  if (kind === 'month') return <InputGroup data-kit="">{control}</InputGroup>

  const selected = dayOf(dateTextToIso(text))
  const last = dayOf(max)

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setDialog(groupRef.current?.closest('dialog') ?? null)
        setOpen(next)
      }}
    >
      <InputGroup ref={groupRef} data-kit="">
        {control}
        <InputGroupAddon align="inline-end">
          <PopoverTrigger
            id={buttonId}
            aria-label="Abrir calendário"
            disabled={disabled}
            render={<InputGroupButton size="icon-xs" />}
          >
            <CalendarDays strokeWidth={1.5} aria-hidden="true" />
          </PopoverTrigger>
        </InputGroupAddon>
      </InputGroup>
      <PopoverContent
        data-kit=""
        className="w-auto p-0"
        align="end"
        container={dialog ?? undefined}
        positionMethod="fixed"
        aria-labelledby={buttonId}
        // The calendar puts the focus on its day.
        initialFocus={false}
      >
        <Calendar
          mode="single"
          required
          autoFocus
          locale={ptBR}
          formatters={{ formatWeekdayName: weekdayName }}
          startMonth={new Date(1900, 0)}
          defaultMonth={selected}
          selected={selected}
          disabled={last ? { after: last } : undefined}
          onSelect={(day) => {
            enter(groupRef.current!.querySelector('input')!, isoToDateText(todayIso(day)))
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
