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
      <header className="settings-section-head">
        <h2 id={titleId} className="settings-section-title">
          {title}
        </h2>
        {lead && <p className="settings-lead">{lead}</p>}
      </header>
      <div className="settings-section-body">{children}</div>
    </section>
  )
}
