/**
 * The first letter of the first and of the last word, in pt-BR upper case:
 * "ana maria exemplo" is "AE". One function for the profile seal and for the
 * sidebar chip, so the same person never gets two sets of initials.
 */
export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  const ends = words.length > 1 ? [words[0], words[words.length - 1]] : words
  const letters = ends.map((word) => Array.from(word)[0]).join('')
  return letters.toLocaleUpperCase('pt-BR') || '?'
}
