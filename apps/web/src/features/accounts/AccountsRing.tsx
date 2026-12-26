import { useId, useState, type KeyboardEvent } from 'react'
import type { CurrencyCode } from '../../lib/money'
import type { RingPart } from './partColour'

const OUTER = 52
const INNER = 31
/** The mark is drawn outside the ring, so it never covers a part. */
const MARK = 55.5
/** The least of a turn a part is drawn with, so that a small one keeps its colour in sight. */
const LEAST_PART = 0.012

/** A point of the ring: `turn` goes from 0 to 1, clockwise from twelve. */
function point(turn: number, radius: number): string {
  const angle = turn * 2 * Math.PI
  return `${(radius * Math.sin(angle)).toFixed(3)} ${(-radius * Math.cos(angle)).toFixed(3)}`
}

/** Half of an arc at a time, so that an arc never starts where it ends. */
function arc(from: number, to: number, radius: number, clockwise: 0 | 1): string {
  const middle = (from + to) / 2
  const half = (turn: number) => `A ${radius} ${radius} 0 0 ${clockwise} ${point(turn, radius)}`
  return `${half(middle)} ${half(to)}`
}

/** One part of the ring. */
function sector(from: number, to: number): string {
  return [
    `M ${point(from, OUTER)}`,
    arc(from, to, OUTER, 1),
    `L ${point(to, INNER)}`,
    arc(to, from, INNER, 0),
    'Z',
  ].join(' ')
}

interface AccountsRingProps {
  currency: CurrencyCode
  /** At least two, in the order of the list. */
  parts: RingPart[]
  /** The accounts marked in the list. */
  marked: readonly number[] | null
  onPoint: (ids: number[] | null) => void
  onFocusPart: (ids: number[] | null) => void
  /** A part was chosen: take the person to its line in the list. */
  onChoose: (id: number) => void
}

/**
 * The whole and its parts: one ring per currency, a part per account above
 * zero. The lengths come from the balances; nothing is printed from them, and
 * the list beside it is the text equivalent.
 *
 * The ring is one tab stop; the arrow keys walk its parts.
 */
export default function AccountsRing({
  currency,
  parts,
  marked,
  onPoint,
  onFocusPart,
  onChoose,
}: AccountsRingProps) {
  const [cursor, setCursor] = useState(0)
  const [focusedKey, setFocusedKey] = useState<string | null>(null)
  const hintId = useId()
  const stop = Math.min(cursor, parts.length - 1)

  // Positions on the circle only: this is drawing, not a figure to show.
  const whole = parts.reduce((length, part) => length + part.size, 0)
  const drawn = parts.map((part) => Math.max(part.size / whole, LEAST_PART))
  const turn = drawn.reduce((length, share) => length + share, 0)
  let end = 0
  const sectors = parts.map((part, index) => {
    const from = end
    end += drawn[index] / turn
    return { part, from, to: end }
  })
  const isMarked = (part: RingPart) => part.ids.some((id) => marked?.includes(id))
  // The focused part keeps its own mark while the pointer marks another.
  const outlined = sectors.filter(({ part }) => isMarked(part) || part.key === focusedKey)
  const others = parts.find((part) => part.key === 'others')

  function handleKey(event: KeyboardEvent<SVGPathElement>, index: number) {
    const last = parts.length - 1
    let next: number
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = index === last ? 0 : index + 1
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = index === 0 ? last : index - 1
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = last
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onChoose(parts[index].ids[0])
      return
    } else return
    event.preventDefault()
    const target = event.currentTarget.parentElement?.querySelectorAll<SVGPathElement>('.accounts-part')[next]
    target?.focus()
  }

  return (
    <figure className="accounts-ring" aria-label={`Partes das contas em ${currency}`}>
      {/* A toolbar, so a screen reader hands the arrow keys to the parts. */}
      <svg viewBox="-64 -64 128 128" role="toolbar" aria-label={`Anel das contas em ${currency}`}>
        {sectors.map(({ part, from, to }, index) => (
          <path
            key={part.key}
            className="accounts-part"
            data-marked={isMarked(part) ? '' : undefined}
            d={sector(from, to)}
            style={{ fill: part.colour }}
            role="button"
            aria-label={`${part.label}: ver na lista`}
            aria-describedby={hintId}
            tabIndex={index === stop ? 0 : -1}
            onMouseEnter={() => onPoint(part.ids)}
            onMouseLeave={() => onPoint(null)}
            onFocus={() => {
              setCursor(index)
              setFocusedKey(part.key)
              onFocusPart(part.ids)
            }}
            onBlur={() => {
              setFocusedKey(null)
              onFocusPart(null)
            }}
            onKeyDown={(event) => handleKey(event, index)}
            onClick={() => onChoose(part.ids[0])}
          />
        ))}
        {/* An arc and a pointer outside the ring find even a very thin part. */}
        {outlined.map(({ part, from, to }) => (
          <g key={part.key} aria-hidden="true">
            <path className="accounts-ring-mark" d={`M ${point(from, MARK)} ${arc(from, to, MARK, 1)}`} />
            <path
              className="accounts-ring-pointer"
              d="M 0 -58.5 L -4.5 -63.8 L 4.5 -63.8 Z"
              transform={`rotate(${(((from + to) / 2) * 360).toFixed(2)})`}
            />
          </g>
        ))}
      </svg>
      <span id={hintId} className="visually-hidden">
        Setas mudam de parte; Enter leva à conta na lista.
      </span>
      {others && (
        <figcaption className="accounts-picture-note accounts-ring-others">
          <span className="accounts-ring-swatch" style={{ background: others.colour }} aria-hidden="true" />
          Outras: as {others.ids.length} menores contas acima de zero, juntas numa só parte.
        </figcaption>
      )}
    </figure>
  )
}
