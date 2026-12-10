import type { ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'

interface SettingsDisclosureProps {
  /** One short line: what is behind the fold. */
  summary: string
  children: ReactNode
}

/**
 * The detail that a control does not need on first sight: one line that names
 * it, the words behind a native `<details>`. Nothing is removed from the page,
 * only folded, so find-in-page and the keyboard still reach it.
 */
export default function SettingsDisclosure({ summary, children }: SettingsDisclosureProps) {
  return (
    <details className="settings-disclosure">
      <summary>
        <span>{summary}</span>
        <ChevronDown className="settings-disclosure-icon" size={18} aria-hidden="true" />
      </summary>
      <div className="settings-disclosure-body">{children}</div>
    </details>
  )
}
