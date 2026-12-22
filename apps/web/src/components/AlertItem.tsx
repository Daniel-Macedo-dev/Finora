import type { ReactNode } from 'react'
import './AlertItem.css'

export type AlertTone = 'negative' | 'warning' | 'positive' | 'info' | 'neutral'

interface AlertItemProps {
  /** The state the item speaks of. It sets the 2px rule on the left; the words say the rest. */
  tone: AlertTone
  /**
   * A live-region role, when the caller wants the item announced: `alert` for
   * something that blocks, `status` for news. There is none by default. On an
   * `li` it would replace the list item semantics, so set it on a `div`.
   */
  role?: 'alert' | 'status'
  /** `li` when the item sits in a list, `div` otherwise. */
  as?: 'div' | 'li'
  className?: string
  children: ReactNode
}

/**
 * One alert: the surface of a card with a solid 2px rule on its left edge in the
 * tone of the state. No tinted fill and no brass mark: the tone is the rule and
 * the state is always written in the children ("Precisa de ação", "Atenção"),
 * so the colour is never the only cue.
 */
export default function AlertItem({ tone, role, as: Element = 'div', className = '', children }: AlertItemProps) {
  return (
    <Element className={`alert-item ${className}`.trim()} data-tone={tone} role={role}>
      {children}
    </Element>
  )
}
