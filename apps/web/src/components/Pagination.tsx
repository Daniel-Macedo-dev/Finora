import { Button } from './ui/button'

interface PaginationProps {
  /** Counted from 0. */
  page: number
  totalPages: number
  onChange: (page: number) => void
}

/** Previous and next over the pages of a list; nothing when there is one. */
export default function Pagination({ page, totalPages, onChange }: PaginationProps) {
  if (totalPages <= 1) return null
  return (
    <nav
      data-slot="pagination"
      data-kit=""
      // Paging only reads: it stays usable where writing is off.
      data-reads-only
      aria-label="Paginação"
      className="@container/pagination mt-4 flex flex-wrap items-center justify-between gap-x-[clamp(var(--space-xs),50vw-7rem,var(--space-md))] gap-y-2"
    >
      <Button variant="outline" disabled={page <= 0} onClick={() => onChange(page - 1)}>
        Anterior
      </Button>
      {/* On the smallest widths the count gives way first; with large text it
          takes its own line, above the two buttons. */}
      <span className="text-center text-[length:var(--fs-label)] text-muted-foreground lining-nums tabular-nums max-[359.98px]:min-w-min max-[359.98px]:flex-1 @max-[17rem]/pagination:-order-1 @max-[17rem]/pagination:basis-full">
        Página {page + 1} de {totalPages}
      </span>
      <Button variant="outline" disabled={page + 1 >= totalPages} onClick={() => onChange(page + 1)}>
        Próxima
      </Button>
    </nav>
  )
}
