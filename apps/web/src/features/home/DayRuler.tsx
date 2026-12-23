import { useId, useState } from 'react'
import type { ReactNode } from 'react'
import { addDays, dayMonth, monthShort, SPAN_DAYS, weekday } from './model'

export interface DayMarks {
  late: boolean
  waiting: boolean
  ahead: boolean
  entry: boolean
}

interface Props {
  today: string
  day: string
  onDay: (day: string) => void
  marks: Map<string, DayMarks>
  /** The chosen day's balance line, already in words; `spoken` is its plain text. */
  line: ReactNode
  spoken: string
  /** The forecast balance from today on, already in words. */
  stretches: { from: string; to: string; balance: string; provisional: boolean }[]
}

const DAYS = Array.from({ length: SPAN_DAYS * 2 + 1 }, (_, index) => index - SPAN_DAYS)

const LEGEND: [keyof DayMarks, string][] = [
  ['late', 'atrasada'],
  ['waiting', 'espera resposta'],
  ['ahead', 'prevista'],
  ['entry', 'lançada'],
]

function marksInWords(marks: DayMarks | undefined): string {
  if (!marks) return ''
  return [
    marks.late && 'conta atrasada',
    marks.waiting && 'conta esperando resposta',
    marks.ahead && 'movimento previsto',
    marks.entry && 'lançamentos',
  ]
    .filter(Boolean)
    .join(', ')
}

/**
 * The time line: one line with the day and its balance at rest, the days and
 * their marks while it is being used. The control is a native range input, so
 * arrows, Page Up/Down, Home, End, touch and screen readers come with it.
 */
export default function DayRuler({ today, day, onDay, marks, line, spoken, stretches }: Props) {
  const id = useId()
  const [pointer, setPointer] = useState(false)
  const [focus, setFocus] = useState(false)
  const [pinned, setPinned] = useState(false)
  const open = pointer || focus || pinned
  const first = addDays(today, -SPAN_DAYS)
  const index = DAYS.findIndex((offset) => addDays(today, offset) === day)

  const go = (next: number) => onDay(addDays(first, Math.min(Math.max(next, 0), DAYS.length - 1)))
  const valueText = [
    `${weekday(day)} ${dayMonth(day)}`,
    day === today ? 'hoje' : '',
    spoken,
    marksInWords(marks.get(day)),
  ]
    .filter(Boolean)
    .join(', ')

  return (
    <section
      className="home-ruler"
      aria-label="Régua dos dias"
      data-open={open || undefined}
      onPointerEnter={(event) => event.pointerType === 'mouse' && setPointer(true)}
      onPointerLeave={(event) => event.pointerType === 'mouse' && setPointer(false)}
      // Only a keyboard's focus holds it open; a tap on a button does not.
      onFocus={(event) => setFocus((event.target as HTMLElement).matches(':focus-visible'))}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocus(false)
          setPinned(false)
        }
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        setPinned(false)
        setPointer(false)
        setFocus(false)
      }}
    >
      {!open && (
        <>
          <span className="home-handle" aria-hidden="true" onClick={() => setPinned(true)}>dias</span>
          {/* The closed ruler: decoration and a pointer shortcut; the day line
              below is the control that opens it by name. */}
          <div className="home-axis" aria-hidden="true" onClick={() => setPinned(true)}>
            {DAYS.map((offset) => (
              <span
                key={offset}
                data-week={offset % 7 === 0 || undefined}
                data-today={offset === 0 || undefined}
                data-chosen={addDays(today, offset) === day || undefined}
              />
            ))}
          </div>
        </>
      )}
      <div className="home-ruler-open" id={id} hidden={!open}>
        <ul className="home-legend" aria-label="Legenda das marcas">
          {LEGEND.filter(([kind]) => [...marks.values()].some((found) => found[kind])).map(([kind, word]) => (
            <li key={kind}><span className="home-mark" data-mark={kind} aria-hidden="true" /> {word}</li>
          ))}
        </ul>
        <div className="home-track" aria-hidden="true">
          {DAYS.map((offset) => {
            const iso = addDays(today, offset)
            const found = marks.get(iso)
            const number = Number(iso.slice(8, 10))
            return (
              <span
                key={iso}
                className="home-tick"
                data-today={iso === today || undefined}
                data-chosen={iso === day || undefined}
                data-near={(offset !== 0 && Math.abs(offset) <= 2) || undefined}
                onClick={() => onDay(iso)}
              >
                <span className="home-tick-month">{number === 1 || offset === -SPAN_DAYS ? monthShort(iso) : ''}</span>
                <span className="home-tick-marks">
                  {found?.late && <span className="home-mark" data-mark="late" />}
                  {found?.waiting && <span className="home-mark" data-mark="waiting" />}
                  {found?.ahead && <span className="home-mark" data-mark="ahead" />}
                  {found?.entry && <span className="home-mark" data-mark="entry" />}
                </span>
                <span className="home-tick-day">{number % 5 === 0 || offset === 0 ? number : ''}</span>
              </span>
            )
          })}
        </div>
        {stretches.length > 0 && (
          <ol className="home-stretches" aria-label="Saldo previsto no fim do dia, por trecho">
            {stretches.map((stretch) => (
              <li key={stretch.from} data-chosen={(day >= stretch.from && day <= stretch.to) || undefined}>
                <span>
                  {dayMonth(stretch.from)}
                  {stretch.to === stretch.from ? '' : ` a ${dayMonth(stretch.to)}`}
                </span>{' '}
                <b>{stretch.balance}</b>
                {stretch.provisional ? <span className="visually-hidden">, provisório</span> : ''}
              </li>
            ))}
          </ol>
        )}
      </div>
      <input
        className="home-range"
        type="range"
        min={0}
        max={DAYS.length - 1}
        step={1}
        value={index}
        aria-label="Dia do extrato"
        aria-valuetext={valueText}
        onChange={(event) => go(Number(event.target.value))}
      />
      <div className="home-ruler-line">
        <button type="button" className="home-step" data-offline-allowed="true" aria-label="Dia anterior" disabled={index <= 0} onClick={() => go(index - 1)}>
          ‹
        </button>
        <button
          type="button"
          className="home-day-line"
          data-testid="day-line"
          data-offline-allowed="true"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setPinned((value) => !value)}
        >
          {line}
        </button>
        <button type="button" className="home-step" data-offline-allowed="true" aria-label="Dia seguinte" disabled={index >= DAYS.length - 1} onClick={() => go(index + 1)}>
          ›
        </button>
        {day !== today && (
          <button type="button" className="home-today" data-offline-allowed="true" aria-label="Voltar para hoje" onClick={() => onDay(today)}>
            Hoje
          </button>
        )}
      </div>
    </section>
  )
}
