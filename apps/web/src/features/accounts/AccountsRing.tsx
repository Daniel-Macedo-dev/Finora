import { useState, type KeyboardEvent } from 'react'
import type { CurrencyCode } from '../../lib/money'
import { partColour } from './partColour'
import type { Account } from './types'

const OUTER = 52
const INNER = 31

/** A point of the ring: `turn` goes from 0 to 1, clockwise from twelve. */
function point(turn: number, radius: number): string {
  const angle = turn * 2 * Math.PI
  return `${(radius * Math.sin(angle)).toFixed(3)} ${(-radius * Math.cos(angle)).toFixed(3)}`
}

/**
 * One part of the ring. It is drawn as two halves, so that a part that is the
 * whole circle, or all but a hair of it, never has an arc that starts where it
 * ends.
 */
function sector(from: number, to: number): string {
  const middle = (from + to) / 2
  const outer = (turn: number) => `A ${OUTER} ${OUTER} 0 0 1 ${point(turn, OUTER)}`
  const inner = (turn: number) => `A ${INNER} ${INNER} 0 0 0 ${point(turn, INNER)}`
  return [
    `M ${point(from, OUTER)}`,
    outer(middle),
    outer(to),
    `L ${point(to, INNER)}`,
    inner(middle),
    inner(from),
    'Z',
  ].join(' ')
}

interface AccountsRingProps {
  currency: CurrencyCode
  /** Accounts above zero, in the order of the list. */
  parts: Account[]
  marked: number | null
  onPoint: (id: number | null) => void
  onFocusPart: (id: number | null) => void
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
  const stop = Math.min(cursor, parts.length - 1)

  // Positions on the circle only: this is drawing, not a figure to show.
  const whole = parts.reduce((length, account) => length + account.currentBalance, 0)
  let end = 0
  const sectors = parts.map((account, index) => {
    const from = end
    end += account.currentBalance / whole
    return { account, from, to: end, colour: partColour(index) }
  })
  const chosen = sectors.find((item) => item.account.id === marked)

  function handleKey(event: KeyboardEvent<SVGPathElement>, index: number) {
    const last = parts.length - 1
    let next: number
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') next = index === last ? 0 : index + 1
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') next = index === 0 ? last : index - 1
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = last
    else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onChoose(parts[index].id)
      return
    } else return
    event.preventDefault()
    const target = event.currentTarget.parentElement?.querySelectorAll<SVGPathElement>('.accounts-part')[next]
    target?.focus()
  }

  return (
    <figure className="accounts-ring" aria-label={`Partes das contas em ${currency}`}>
      <svg viewBox="-64 -64 128 128" className={chosen ? 'accounts-ring-marking' : undefined}>
        {sectors.map(({ account, from, to, colour }, index) => (
          <path
            key={account.id}
            className="accounts-part"
            data-marked={account.id === marked ? '' : undefined}
            data-whole={parts.length === 1 ? '' : undefined}
            d={sector(from, to)}
            style={{ fill: colour }}
            role="button"
            aria-label={`${account.name}: ver na lista`}
            tabIndex={index === stop ? 0 : -1}
            onMouseEnter={() => onPoint(account.id)}
            onMouseLeave={() => onPoint(null)}
            onFocus={() => {
              setCursor(index)
              onFocusPart(account.id)
            }}
            onBlur={() => onFocusPart(null)}
            onKeyDown={(event) => handleKey(event, index)}
            onClick={() => onChoose(account.id)}
          />
        ))}
        {/* The outline and the pointer find a part too thin to be seen. */}
        {chosen && (
          <>
            <path className="accounts-ring-outline" d={sector(chosen.from, chosen.to)} aria-hidden="true" />
            <path
              className="accounts-ring-pointer"
              d="M 0 -54 L -5 -63 L 5 -63 Z"
              transform={`rotate(${(((chosen.from + chosen.to) / 2) * 360).toFixed(2)})`}
              aria-hidden="true"
            />
          </>
        )}
      </svg>
    </figure>
  )
}
