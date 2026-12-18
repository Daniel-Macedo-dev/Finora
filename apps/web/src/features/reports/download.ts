/** How long the object URL stays valid after the click, so the browser can start reading it. */
const REVOKE_DELAY_MS = 1000

/**
 * Hands the bytes to the browser as a download, then lets go of them.
 *
 * The only other copy of this lives privately inside the data-export settings
 * block, which is outside this screen's scope, so there is no shared helper to
 * import yet.
 */
export function saveFile(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.hidden = true
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS)
}
