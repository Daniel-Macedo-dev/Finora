import { useEffect, useRef, type ReactNode } from 'react'
import { CircleAlert } from 'lucide-react'
import './states.css'

interface ErrorScreenProps {
  title: string
  description: string
  /** What the person can do about it. */
  hint: string
  actions?: ReactNode
}

/**
 * The error state that stands in for content that could not be drawn. It takes
 * the focus when it appears, because whatever had it is gone. It never receives
 * the error itself: nothing of its message can reach the screen.
 */
export default function ErrorScreen({ title, description, hint, actions }: ErrorScreenProps) {
  const heading = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    heading.current?.focus()
  }, [])

  return (
    <div className="state-box state-error" role="alert">
      <CircleAlert className="state-icon" aria-hidden="true" />
      <div className="state-body">
        <h1 ref={heading} tabIndex={-1} className="state-title">{title}</h1>
        <p className="state-description">{description}</p>
        <p className="state-hint">{hint}</p>
        {actions && <div className="state-action error-actions">{actions}</div>}
      </div>
    </div>
  )
}
