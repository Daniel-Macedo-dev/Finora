import { Link } from 'react-router-dom'

interface InvoiceBreadcrumbProps {
  cardId: number
  /** The card's name; "Cartão" until it loads. Never allowed to widen the row. */
  cardName: string
}

/**
 * Where this invoice lives: Cartões › card › Fatura. The card name is the one
 * crumb that gives way (it ellipsizes, and the title and the accessible name
 * keep the whole text), so a long name never pushes the page past the viewport.
 */
export default function InvoiceBreadcrumb({ cardId, cardName }: InvoiceBreadcrumbProps) {
  return (
    <nav aria-label="Caminho da página" className="cc-breadcrumb-nav">
      <ol className="cc-breadcrumb">
        <li className="cc-crumb-fixed">
          <Link to="/credit-cards" className="cc-crumb-link">
            Cartões
          </Link>
        </li>
        <li className="cc-crumb-sep" aria-hidden="true">
          ›
        </li>
        <li className="cc-crumb-name-item">
          <Link
            to={`/credit-cards/${cardId}`}
            className="cc-crumb-link cc-crumb-name"
            title={cardName}
          >
            {cardName}
          </Link>
        </li>
        <li className="cc-crumb-sep" aria-hidden="true">
          ›
        </li>
        <li className="cc-crumb-fixed cc-crumb-current">
          <span aria-current="page">Fatura</span>
        </li>
      </ol>
    </nav>
  )
}
