import { Link } from 'react-router-dom'
import { Plus } from 'lucide-react'
import { BilheteDeLivroCaixa, HorizonteEmBranco } from '../../components/signature'
import { SIG } from '../../lib/signature'

const monthName = new Intl.DateTimeFormat('pt-BR', { month: 'long', timeZone: 'UTC' })

/** "2026-12" as "Dezembro": the month said in words, for the invitation. */
function capitalizedMonth(month: string): string {
  const parsed = new Date(`${month}-01T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) return 'Este mês'
  const name = monthName.format(parsed)
  return name.charAt(0).toUpperCase() + name.slice(1)
}

interface EmptyLedgerProps {
  /** The month shown, as "yyyy-MM". */
  month: string
  onCreate: () => void
}

/**
 * A month with nothing in it yet: the drafting horizon with its first point
 * already marked, one invitation, ONE primary action and a quiet way to bring a
 * statement in. The page header keeps only the import icon while this is shown,
 * so the screen never carries two primary calls to action.
 */
export default function EmptyLedger({ month, onCreate }: EmptyLedgerProps) {
  if (SIG === 'B') {
    return (
      <div className="ledger-empty" role="status" data-sig="B" data-moment="">
        <div className="ledger-empty-frame">
          <BilheteDeLivroCaixa />
          <h2 className="ledger-empty-title">
            Nenhuma movimentação em {capitalizedMonth(month).toLowerCase()}
          </h2>
          <p className="ledger-empty-body">
            Assim que você lançar o primeiro gasto ou ganho, seu resumo do mês ganha forma aqui.
          </p>
          <button type="button" className="btn btn-primary ledger-empty-cta" onClick={onCreate}>
            <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
            Começar {capitalizedMonth(month).toLowerCase()}
          </button>
          <Link to="/statement-imports" className="ledger-empty-link">
            Ou importar extrato
          </Link>
        </div>
      </div>
    )
  }

  return (
    <div className="ledger-empty" role="status" data-sig={SIG}>
      <HorizonteEmBranco />
      <h2 className="ledger-empty-title">{capitalizedMonth(month)} ainda está em branco</h2>
      <p className="ledger-empty-body">
        Anote sua primeira entrada ou saída para o traço do mês começar.
      </p>
      <button type="button" className="btn btn-primary ledger-empty-cta" onClick={onCreate}>
        <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
        Registrar primeira transação
      </button>
      <Link to="/statement-imports" className="ledger-empty-link">
        Importar extrato bancário
      </Link>
    </div>
  )
}
