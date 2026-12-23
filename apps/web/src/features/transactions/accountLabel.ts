/**
 * How an account name gives way when its column is narrow. Cutting the end
 * would make "... da casa" and "... da casa e viagens" read the same, so the
 * name is split: the words that tell it apart from the other accounts are kept
 * whole, and only the stretches around them shrink behind an ellipsis. A name
 * that fits is shown exactly as it is.
 */

export interface NamePart {
  text: string
  /** Never shrinks: this is what tells this account from the others. */
  keep: boolean
}

interface Token {
  text: string
  start: number
  end: number
}

/** A word longer than this is cut into pieces, so that one of them can be kept. */
const LONG_WORD = 14
const PIECE = 8
/** A stretch this short is not worth an ellipsis: it stays with its neighbours. */
const SHORT_STRETCH = 4

function tokensOf(name: string): Token[] {
  return [...name.matchAll(/\S+/g)].flatMap((match) => {
    const word = match[0]
    const size = word.length > LONG_WORD ? PIECE : word.length
    return Array.from({ length: Math.ceil(word.length / size) }, (_, index) => {
      const text = word.slice(index * size, (index + 1) * size)
      const start = match.index + index * size
      return { text, start, end: start + text.length }
    })
  })
}

function sharedStart(a: string, b: string): number {
  let length = 0
  while (length < a.length && a[length] === b[length]) length += 1
  return length
}

/** The positions of the words of `name` that must stay in sight. */
function markedTokens(name: string, tokens: Token[], others: string[]): Set<number> {
  const marked = new Set<number>()
  const closestFirst = [...new Set(others)]
    .filter((other) => other !== name)
    .sort((a, b) => sharedStart(name, b) - sharedStart(name, a))

  for (const other of closestFirst) {
    const theirs = new Set(tokensOf(other).map((token) => token.text))
    if ([...marked].some((index) => !theirs.has(tokens[index].text))) continue

    let pick = -1
    tokens.forEach((token, index) => {
      if (!theirs.has(token.text) && (pick < 0 || token.text.length > tokens[pick].text.length)) {
        pick = index
      }
    })
    if (pick >= 0) {
      marked.add(pick)
      continue
    }
    // Every word of this name is also in the other one. If the other has a word
    // of its own, that word parts them, and this name shows how it ends.
    const mine = new Set(tokens.map((token) => token.text))
    if ([...theirs].some((text) => !mine.has(text))) marked.add(tokens.length - 1)
    // The same words in another order: only the whole name tells them apart.
    else tokens.forEach((_, index) => marked.add(index))
  }
  return marked
}

/** The parts of `name`, in order; joined, they are the name itself. */
export function accountNameParts(name: string, others: string[]): NamePart[] {
  const tokens = tokensOf(name)
  const marked = markedTokens(name, tokens, others)
  const parts: NamePart[] = []
  const push = (text: string, keep: boolean) => {
    if (!text) return
    const last = parts[parts.length - 1]
    if (last && last.keep === keep) last.text += text
    else parts.push({ text, keep })
  }
  const pushStretch = (text: string) => push(text, text.trim().length <= SHORT_STRETCH && marked.size > 0)

  let done = 0
  for (const index of [...marked].sort((a, b) => a - b)) {
    const token = tokens[index]
    // The space before a kept word goes with it, so an ellipsis never glues them.
    const start = done + name.slice(done, token.start).trimEnd().length
    pushStretch(name.slice(done, start))
    push(name.slice(start, token.end), true)
    done = token.end
  }
  pushStretch(name.slice(done))
  return parts
}
