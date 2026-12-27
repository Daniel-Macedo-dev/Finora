/** The unread count in words: only exactly one takes the singular. */
export function unreadText(count: number): string {
  return count === 1 ? '1 não lida' : `${count} não lidas`
}
