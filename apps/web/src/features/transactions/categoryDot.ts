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
 * The mark for a category known only by name (the invoice lines carry a name,
 * not an id): the same colour its id gets everywhere else, or the neutral mark
 * when the name is not in the list.
 */
export function dotColorByName(
  name: string,
  categories: ReadonlyArray<{ id: number; name: string }> | undefined,
): string {
  const found = categories?.find((category) => category.name === name)
  return found ? dotColor(found.id) : 'var(--chart-other)'
}
