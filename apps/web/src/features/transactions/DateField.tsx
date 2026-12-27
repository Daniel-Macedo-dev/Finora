import { useId, useRef, useState, type ComponentProps } from 'react'
import { CalendarDays } from 'lucide-react'
import { ptBR } from 'react-day-picker/locale'
import { Calendar } from '../../components/ui/calendar'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from '../../components/ui/input-group'
import { Popover, PopoverContent, PopoverTrigger } from '../../components/ui/popover'
import { todayIso } from '../../lib/month'
import { displayToIso, isoToDisplay, maskDateInput } from './dateInput'

interface DateFieldProps extends Omit<ComponentProps<'input'>, 'value' | 'onChange'> {
  /** As typed: dd/mm/aaaa, possibly incomplete. */
  value: string
  onChange: (text: string) => void
}

/** The day a valid text names, at local midnight, as the calendar reads it. */
function dayOf(text: string): Date | undefined {
  const iso = displayToIso(text)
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
 * A date typed as dd/mm/aaaa, with a calendar beside it. The other props go to
 * the input, so a label wired to this field names what is typed.
 */
export default function DateField({ value, onChange, ...input }: DateFieldProps) {
  const [open, setOpen] = useState(false)
  // A popup on <body> would sit behind a modal dialog, inert.
  const [dialog, setDialog] = useState<HTMLElement | null>(null)
  const groupRef = useRef<HTMLDivElement>(null)
  const buttonId = useId()
  const selected = dayOf(value)

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) setDialog(groupRef.current?.closest('dialog') ?? null)
        setOpen(next)
      }}
    >
      <InputGroup ref={groupRef}>
        <InputGroupInput
          {...input}
          className="tabular-nums"
          inputMode="numeric"
          autoComplete="off"
          placeholder="dd/mm/aaaa"
          value={value}
          onChange={(event) => onChange(maskDateInput(event.target.value))}
        />
        <InputGroupAddon align="inline-end">
          <PopoverTrigger
            id={buttonId}
            aria-label="Abrir calendário"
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
          onSelect={(day) => {
            enter(groupRef.current!.querySelector('input')!, isoToDisplay(todayIso(day)))
            setOpen(false)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}
