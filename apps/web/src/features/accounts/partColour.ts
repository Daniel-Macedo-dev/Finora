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

export function partColour(index: number): string {
  return PART_COLOURS[index % PART_COLOURS.length]
}
