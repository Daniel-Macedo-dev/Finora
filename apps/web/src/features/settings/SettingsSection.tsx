import type { ReactNode } from 'react'

interface SettingsSectionProps {
  /** Anchor target of the section index; also names the region. */
  id: string
  title: string
  /** One or two sentences that say what the section is for. */
  lead?: string
  /** The danger zone is set apart by its edge, never by colour alone. */
  tone?: 'default' | 'danger'
  children: ReactNode
}

/**
 * One block of the settings page: a serif title, a short lead, then the
 * controls. Sections are told apart by a hairline, not by a box each.
 */
export default function SettingsSection({
  id,
  title,
  lead,
  tone = 'default',
  children,
}: SettingsSectionProps) {
  const titleId = `${id}-title`
  return (
    <section
      id={id}
      aria-labelledby={titleId}
      className={tone === 'danger' ? 'settings-section settings-section-danger' : 'settings-section'}
    >
      {/* The kit's heading and lead, as in components/Section. */}
      <header className="min-w-0 wrap-break-word">
        <h2 id={titleId} data-kit="self">
          {title}
        </h2>
        {lead && (
          <p className="max-w-[60ch] text-sm text-muted-foreground" data-kit="self">
            {lead}
          </p>
        )}
      </header>
      <div className="grid min-w-0 gap-4">{children}</div>
    </section>
  )
}
