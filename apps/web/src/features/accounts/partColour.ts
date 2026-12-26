import type { Account } from './types'

/**
 * The colours of the parts, from the category palette, in an order that keeps
 * neighbours apart. The two reds are left out: red means below zero here.
 */
const PART_COLOURS = [
  'var(--cat-8)',
  'var(--cat-3)',
  'var(--cat-6)',
  'var(--cat-10)',
  'var(--cat-5)',
  'var(--cat-2)',
  'var(--cat-9)',
  'var(--cat-4)',
  'var(--cat-11)',
  'var(--cat-7)',
]

/** The part that gathers the smallest accounts: a neutral, so it repeats no colour. */
const OTHERS_COLOUR = 'var(--chart-other)'

export interface RingPart {
  key: string
  /** What the part is called: the account, or "Outras" and how many it holds. */
  label: string
  /** The accounts in this part: one, or the ones gathered. */
  ids: number[]
  /** How long the part is drawn, from the balances. Never printed. */
  size: number
  colour: string
}

/** A single part would be a full circle, which says nothing. */
export function hasRing(accounts: Account[]): boolean {
  return accounts.filter((account) => account.currentBalance > 0).length > 1
}

/**
 * The parts of one ring, from the accounts above zero, largest first. With more
 * accounts than colours, the small ones at the end form one part.
 */
export function ringParts(largestFirst: Account[]): RingPart[] {
  const own =
    largestFirst.length > PART_COLOURS.length ? PART_COLOURS.length - 1 : largestFirst.length
  const parts: RingPart[] = largestFirst.slice(0, own).map((account, index) => ({
    key: String(account.id),
    label: account.name,
    ids: [account.id],
    size: account.currentBalance,
    colour: PART_COLOURS[index],
  }))
  const others = largestFirst.slice(own)
  if (others.length > 0) {
    parts.push({
      key: 'others',
      label: `Outras, ${others.length} contas`,
      ids: others.map((account) => account.id),
      size: others.reduce((length, account) => length + account.currentBalance, 0),
      colour: OTHERS_COLOUR,
    })
  }
  return parts
}
