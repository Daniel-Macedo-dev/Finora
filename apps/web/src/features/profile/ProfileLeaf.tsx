import type { ReactNode } from 'react'
import Section from '../../components/Section'

interface ProfileLeafProps {
  headingId: string
  title: string
  note: string
  children: ReactNode
}

/** One leaf of the record: its heading, the line under it and its content. */
export default function ProfileLeaf({ headingId, title, note, children }: ProfileLeafProps) {
  return (
    <Section
      // The leaf spaces its blocks with its own gap, so the head adds no margin.
      className="profile-section [&>div:first-child]:mb-0"
      headingId={headingId}
      title={title}
      description={<span className="block max-w-[60ch] pt-1">{note}</span>}
    >
      {children}
    </Section>
  )
}
