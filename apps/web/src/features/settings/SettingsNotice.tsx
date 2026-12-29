import type { ReactNode } from 'react'
import { cn } from 'cn'
import { Info, Lock, TriangleAlert, type LucideIcon } from 'lucide-react'
import { Alert, AlertDescription, AlertTitle } from '../../components/ui/alert'

const TONES = {
  neutral: '',
  info: 'bg-(--info-soft) *:[svg]:text-(--info)',
  warning:
    'border-warning/45 bg-warning-soft *:data-[slot=alert-description]:text-foreground *:[svg]:text-warning',
}

const ICONS: Record<keyof typeof TONES, LucideIcon> = {
  neutral: Lock,
  info: Info,
  warning: TriangleAlert,
}

interface SettingsNoticeProps {
  tone?: keyof typeof TONES
  /** Replaces the tone's own icon. */
  icon?: LucideIcon
  title?: ReactNode
  id?: string
  /** A note is read in place: it has no role unless one is given, never the kit's `alert`. */
  role?: string
  className?: string
  children: ReactNode
}

/** A note with an icon: the words say the same thing as the tint. */
export default function SettingsNotice({
  tone = 'neutral',
  icon,
  title,
  id,
  role,
  className,
  children,
}: SettingsNoticeProps) {
  const Icon = icon ?? ICONS[tone]
  return (
    <Alert
      id={id}
      role={role}
      className={cn('max-w-[64ch] wrap-anywhere [&_a]:underline', TONES[tone], className)}
      data-kit=""
    >
      <Icon aria-hidden="true" />
      {title && <AlertTitle>{title}</AlertTitle>}
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}
