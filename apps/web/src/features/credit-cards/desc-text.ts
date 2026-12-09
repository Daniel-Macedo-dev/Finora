/**
 * Class of the text span that holds a purchase or line description inside a
 * table. A description is never broken in the middle of a word ("Notebo/ok");
 * only a string with no space at all, which has nowhere else to wrap, may break
 * anywhere (see `.cc-desc-text-unbroken`).
 */
export function descTextClass(text: string): string {
  return /\s/.test(text.trim()) ? 'cc-desc-text' : 'cc-desc-text cc-desc-text-unbroken'
}
