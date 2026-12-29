import { Children, type HTMLAttributes, type ReactNode } from 'react'
import { cn } from 'cn'

interface ListRowProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  as?: 'li' | 'div' | 'article'
  /** A mark before the title: a dot, an icon, a checkbox. */
  lead?: ReactNode
  title: ReactNode
  detail?: ReactNode
  /** Further columns, each one its own element. */
  columns?: ReactNode
  value?: ReactNode
  /** The value ends the title's line, and wraps under it when it does not fit. */
  valueInTitle?: boolean
  actions?: ReactNode
  /** Said under the row, across the whole of it: a refusal, for one. */
  note?: ReactNode
}

/**
 * One row of a list. It is a single line on its own; a page that needs aligned
 * columns gives a `className` with `grid` and places the parts in it.
 */
export default function ListRow({
  as: Row = 'li',
  lead,
  title,
  detail,
  columns,
  value,
  valueInTitle = false,
  actions,
  note,
  className,
  ...props
}: ListRowProps) {
  return (
    <Row
      className={cn(
        'flex list-none flex-wrap items-center gap-x-2 border-b border-border p-2 text-sm last:border-b-0 hover:bg-muted/50 focus-within:bg-muted/50 has-aria-expanded:bg-muted/50',
        className,
      )}
      {...props}
    >
      {lead}
      <div data-slot="list-row-main" className="min-w-0 flex-1 wrap-break-word">
        {valueInTitle ? (
          <div className="flex flex-wrap items-baseline justify-between gap-x-2">
            {title}
            {value}
          </div>
        ) : (
          title
        )}
        {detail && (
          <div data-slot="list-row-detail" className="text-muted-foreground">
            {detail}
          </div>
        )}
      </div>
      {columns}
      {!valueInTitle && value}
      {actions}
      {/* An empty list of notes is no note. */}
      {Children.toArray(note).length > 0 && (
        <div data-slot="list-row-note" className="col-span-full min-w-0 basis-full">
          {note}
        </div>
      )}
    </Row>
  )
}
