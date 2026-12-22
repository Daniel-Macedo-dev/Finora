import { lazy, type ComponentType } from 'react'

/**
 * A page's code file did not arrive: offline, or replaced by a newer version.
 * `React.lazy` keeps the rejection for as long as the application is open, so
 * only fetching the application again can bring the page back.
 */
export class PageLoadError extends Error {
  constructor() {
    super('A page module failed to load')
    this.name = 'PageLoadError'
  }
}

/** `React.lazy` whose failure the error screen can tell apart from a page that crashed. */
export function lazyPage<T extends ComponentType<object>>(load: () => Promise<{ default: T }>) {
  return lazy(() =>
    load().catch(() => {
      throw new PageLoadError()
    }),
  )
}
