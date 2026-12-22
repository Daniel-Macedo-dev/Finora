/**
 * Category dots: a fixed palette picked by the category's id, so a category
 * keeps its colour on every screen that shows it. The API has no colour for a
 * category; this is only a mark, the name is always printed. Twelve entries on
 * twelve hues, so the twelve seeded categories (ids 1 to 12) never repeat.
 *
 * The order is hand-picked, not the order of the tokens around the wheel:
 * consecutive ids are at least 90 degrees of hue apart, and the everyday seeded
 * categories that are read side by side (ids 1, 2, 3, 6, 7 and 8) are at least
 * 60 degrees apart. The index is `id % 12`, so the first entry belongs to id 12.
 */
const DOT_PALETTE = [
  'var(--cat-6)',
  'var(--cat-11)',
  'var(--cat-3)',
  'var(--cat-7)',
  'var(--cat-2)',
  'var(--cat-10)',
  'var(--cat-5)',
  'var(--cat-9)',
  'var(--cat-1)',
  'var(--cat-8)',
  'var(--cat-4)',
  'var(--cat-12)',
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
