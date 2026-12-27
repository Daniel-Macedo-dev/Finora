import type { ReactNode } from 'react'
import { cn } from 'cn'

interface StatProps {
  label: ReactNode
  hint?: ReactNode
  /** The figure: an amount comes as `<Money>`, never as a number. */
  children: ReactNode
  /** For the pair's own box: a figure that leads says its size here. */
  className?: string
}

/** One figure under its name, inside the page's own `dl`. */
export default function Stat({ label, hint, children, className }: StatProps) {
  // The label's look is inherited, so a page sheet can still set its own.
  return (
    <div data-slot="stat" className={cn('text-sm text-muted-foreground', className)}>
      <dt>{label}</dt>
      <dd className="text-foreground">{children}</dd>
      {hint && (
        <dd data-slot="stat-hint" className="text-xs">
          {hint}
        </dd>
      )}
    </div>
  )
}
