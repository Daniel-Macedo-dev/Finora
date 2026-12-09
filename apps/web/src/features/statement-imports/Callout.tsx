import type { ReactNode } from 'react'
import { Info, TriangleAlert } from 'lucide-react'

interface CalloutProps {
  /** `info` is a fact about the file; `warning` is something that blocks or needs a decision. */
  tone: 'info' | 'warning'
  role?: 'status' | 'note'
  children: ReactNode
}

/**
 * A sentence the person has to read, set on a soft tinted ground with an icon.
 * The icon and the words carry the meaning; the tint only supports them.
 */
export default function Callout({ tone, role, children }: CalloutProps) {
  const Icon = tone === 'info' ? Info : TriangleAlert
  return (
    <p className={`si-callout si-callout-${tone} ${tone === 'warning' ? 'si-warning' : ''}`} role={role}>
      <Icon className="si-callout-icon" aria-hidden="true" />
      <span>{children}</span>
    </p>
  )
}
