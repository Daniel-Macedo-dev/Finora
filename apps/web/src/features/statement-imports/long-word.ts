/**
 * A table column is as wide as the longest word in it, so a name with a very
 * long word, or two long names side by side, push the rest of the row away. Only
 * those cells are marked: an ordinary name keeps its words whole and its column
 * as it was.
 */
export function longWordClass(name: string | null | undefined): 'si-long-word' | undefined {
  return name && (name.length > 40 || /\S{15,}/.test(name)) ? 'si-long-word' : undefined
}
