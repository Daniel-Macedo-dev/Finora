import { Link } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { BilheteDeLivroCaixa } from '../../components/signature'
import { Button } from '../../components/ui/button'
import { WRAPS } from '../../components/buttonClasses'
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyMedia } from '../../components/ui/empty'

const monthName = new Intl.DateTimeFormat('pt-BR', { month: 'long', timeZone: 'UTC' })

/** "2026-12" as "dezembro": the month said in words, for the invitation. */
function monthWord(month: string): string {
  const parsed = new Date(`${month}-01T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return 'este mês'
  return monthName.format(parsed)
}

interface EmptyLedgerProps {
  /** The month shown, as "yyyy-MM". */
  month: string
  onCreate: () => void
}

/**
 * A month with nothing in it yet: a parchment invitation with a layered ledger
 * ticket, ONE primary action and a quiet way to bring a statement in. The page
 * header keeps only the import icon while this is shown, so the screen never
 * carries two primary calls to action.
 */
export default function EmptyLedger({ month, onCreate }: EmptyLedgerProps) {
  const word = monthWord(month)
  return (
    <Empty className="ledger-empty" role="status" data-moment="">
      <EmptyHeader>
        <EmptyMedia>
          <BilheteDeLivroCaixa />
        </EmptyMedia>
        <h2 className="text-sm font-medium tracking-tight">Nenhuma movimentação em {word}</h2>
        <EmptyDescription>
          Assim que você lançar o primeiro gasto ou ganho, seu resumo do mês ganha forma aqui.
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        {/* Grows only when large text wraps the label: 32px otherwise. */}
        <Button className={`ledger-empty-cta ${WRAPS}`} onClick={onCreate}>
          <Plus strokeWidth={1.75} aria-hidden="true" />
          Começar {word}
        </Button>
        <Link to="/statement-imports" className="ledger-empty-link">
          Ou importar extrato
        </Link>
      </EmptyContent>
    </Empty>
  )
}
