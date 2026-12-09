import { useEffect, useState } from 'react'

/**
 * Which section the reader is in, for the page index to mark. The section whose
 * top part is nearest the upper third of the viewport wins; when the browser has
 * no IntersectionObserver (or nothing is in that band yet) nothing is marked,
 * which is a correct, if plainer, index.
 */
export function useActiveSection(ids: readonly string[]): [string | null, (id: string) => void] {
  const [active, setActive] = useState<string | null>(null)
  const key = ids.join('|')

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') {
      return
    }
    const order = key.split('|')
    const inBand = new Set<string>()
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) {
            inBand.add(entry.target.id)
          } else {
            inBand.delete(entry.target.id)
          }
        }
        const current = order.find((id) => inBand.has(id))
        if (current) {
          setActive(current)
        }
      },
      // A thin band near the top of the viewport: one section at a time.
      { rootMargin: '-10% 0px -75% 0px' },
    )
    for (const id of order) {
      const element = document.getElementById(id)
      if (element) {
        observer.observe(element)
      }
    }
    return () => observer.disconnect()
  }, [key])

  return [active, setActive]
}
