/**
 * Category dots: a fixed palette picked by the category's id, so a category
 * keeps its colour on every screen that shows it. The API has no colour for a
 * category; this is only a mark, the name is always printed. Twelve entries on
 * twelve hues, so the twelve seeded categories (ids 1 to 12) never repeat. The
 * tokens are 30 degrees apart around the wheel, so the entries are taken in steps
 * of five (150 degrees): two categories that are neighbours in a list (consecutive
 * ids) are never neighbours in hue.
 */
const DOT_PALETTE = [
  'var(--cat-1)',
  'var(--cat-6)',
  'var(--cat-11)',
  'var(--cat-4)',
  'var(--cat-9)',
  'var(--cat-2)',
  'var(--cat-7)',
  'var(--cat-12)',
  'var(--cat-5)',
  'var(--cat-10)',
  'var(--cat-3)',
  'var(--cat-8)',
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
