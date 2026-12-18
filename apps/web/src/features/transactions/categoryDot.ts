/**
 * Category dots: a fixed palette picked by the category's id, so a category
 * keeps its colour on every screen that shows it. The API has no colour for a
 * category; this is only a mark, the name is always printed.
 */
const DOT_PALETTE = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
  'var(--chart-other)',
] as const

export function dotColor(categoryId: number): string {
  return DOT_PALETTE[Math.abs(categoryId) % DOT_PALETTE.length]
}

/**
 * The same mark for a category known only by name (the invoice lines carry a
 * name, not an id): a stable pick from the text, so one name is one colour.
 */
export function dotColorForName(name: string): string {
  let hash = 0
  for (const character of name) {
    hash = (hash * 31 + character.charCodeAt(0)) % 997
  }
  return dotColor(hash)
}
