import { Link } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { BilheteDeLivroCaixa } from '../../components/signature'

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
    <div className="ledger-empty" role="status" data-moment="">
      <div className="ledger-empty-frame">
        <BilheteDeLivroCaixa />
        <h2 className="ledger-empty-title">Nenhuma movimentação em {word}</h2>
        <p className="ledger-empty-body">
          Assim que você lançar o primeiro gasto ou ganho, seu resumo do mês ganha forma aqui.
        </p>
        <button type="button" className="btn btn-primary ledger-empty-cta" onClick={onCreate}>
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
          Começar {word}
        </button>
        <Link to="/statement-imports" className="ledger-empty-link">
          Ou importar extrato
        </Link>
      </div>
    </div>
  )
}
