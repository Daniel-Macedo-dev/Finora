/** A long label wraps inside its button instead of widening the page. */
export const WRAPS = 'h-auto min-h-8 py-1 whitespace-normal'

/**
 * For a primary kit button that is busy, not `disabled` (it keeps the focus):
 * it looks and answers like a disabled one.
 */
export const BUSY =
  'aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-primary aria-disabled:active:translate-y-0'

/**
 * For an outline kit button that is busy, not `disabled` (it keeps the focus):
 * it looks and answers like a disabled one.
 */
export const BUSY_OUTLINE =
  'aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-background aria-disabled:active:translate-y-0'
