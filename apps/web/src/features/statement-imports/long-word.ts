/**
 * A table column is as wide as the longest run of its text with nowhere to
 * break, so a very long one pushes the rest of the row away. Only those cells
 * are marked: a name a person would type keeps its column and its lines, even if
 * it is long. Chrome breaks after a hyphen but not after a slash, so a hyphen
 * ends a run and a slash does not.
 */
export function longWordClass(name: string | null | undefined): 'si-long-word' | undefined {
  return name && /[^\s-]{20,}/.test(name) ? 'si-long-word' : undefined
}
