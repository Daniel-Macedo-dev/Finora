import { useId, type ReactNode, type Ref } from 'react'

interface SectionProps {
  title: ReactNode
  /** The heading names the section for readers only. */
  titleHidden?: boolean
  description?: ReactNode
  actions?: ReactNode
  level?: 1 | 2 | 3 | 4 | 5 | 6
  /** For a focus that lands on the section, after a delete for one. */
  headingRef?: Ref<HTMLHeadingElement>
  headingId?: string
  /** For the section itself: its place among the page's blocks. */
  className?: string
  children: ReactNode
}

/** A block of a page, named by its own heading. */
export default function Section({
  title,
  titleHidden = false,
  description,
  actions,
  level = 2,
  headingRef,
  headingId,
  className,
  children,
}: SectionProps) {
  const generatedId = useId()
  const id = headingId ?? generatedId
  const Heading = `h${level}` as const

  const heading = (
    <Heading
      ref={headingRef}
      id={id}
      tabIndex={-1}
      className={titleHidden ? 'visually-hidden' : undefined}
      data-kit="self"
    >
      {title}
    </Heading>
  )
  // A heading nobody sees and nothing beside it takes no room: it stays a
  // child of the section, with no frame of its own.
  const bare = titleHidden && !description && !actions

  return (
    <section aria-labelledby={id} className={className} data-kit="self">
      {bare ? (
        heading
      ) : (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {/* "self" on each, so a link of the page's keeps its look. */}
          <div className="min-w-0 wrap-break-word">
            {heading}
            {description && (
              <p className="text-sm text-muted-foreground" data-kit="self">
                {description}
              </p>
            )}
          </div>
          {/* The page's own controls, outside the kit reset. */}
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  )
}
