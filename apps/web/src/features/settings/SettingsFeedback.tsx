import type { ReactNode } from 'react'
import { FieldError } from '../../components/ui/field'

/** What became of a save: the error interrupts, the saved line waits its turn. */
export default function SettingsFeedback({
  kind,
  children,
}: {
  kind: 'saved' | 'error'
  children: ReactNode
}) {
  return kind === 'error' ? (
    <FieldError className="wrap-anywhere">{children}</FieldError>
  ) : (
    <p role="status" className="text-sm text-success wrap-anywhere">
      {children}
    </p>
  )
}
