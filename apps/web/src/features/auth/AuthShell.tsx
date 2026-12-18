import type { ReactNode } from 'react'
import './auth.css'

interface AuthShellProps {
  title: string
  subtitle: string
  /**
   * Long forms (register) keep the brand band to wordmark and tagline on
   * narrow screens, so the submit button stays above the fold.
   */
  compact?: boolean
  children: ReactNode
}

/**
 * Illustrative ledger page. These rows are fixed sample copy, never read or
 * computed from the user's data; the whole figure is decorative. Each currency
 * keeps its own balance, as in the product.
 */
const LEDGER_ROWS = [
  { day: '02', what: 'Salário', amount: '+R$ 6.200,00', sign: 'in' },
  { day: '05', what: 'Aluguel', amount: '−R$ 1.850,00', sign: 'out' },
  { day: '09', what: 'Mercado', amount: '−R$ 412,37', sign: 'out' },
  { day: '11', what: 'Restaurante', amount: '−R$ 87,50', sign: 'out' },
  { day: '12', what: 'Assinatura', amount: '−US$ 9,90', sign: 'out' },
] as const

/**
 * Shared chrome for the public auth pages, direction "Caderno": an editorial
 * brand panel on one side and the form column on the other. The panel's one
 * authored element is a ruled ledger page in the product's own typography.
 * Below 900px the panel stacks above the form as a short band. The page owns
 * the single h1 (the form title).
 */
export default function AuthShell({ title, subtitle, compact = false, children }: AuthShellProps) {
  return (
    <div className={compact ? 'auth-page auth-page--compact' : 'auth-page'}>
      <aside className="auth-panel">
        <p className="auth-wordmark">Finora</p>
        <div className="auth-statement enter">
          <p className="auth-statement-text">Seu dinheiro, em ordem.</p>
          <p className="auth-support">Contas, cartões e metas em um só lugar.</p>
        </div>
        <figure className="auth-ledger" aria-hidden="true">
          <figcaption className="ledger-head">
            <span className="ledger-title">Março</span>
            <span className="ledger-tag">Página de exemplo</span>
          </figcaption>
          <ol className="ledger-rows">
            {LEDGER_ROWS.map((row) => (
              <li key={row.day} className="ledger-row">
                <span className="ledger-day">{row.day}</span>
                <span className="ledger-what">{row.what}</span>
                <span className={`ledger-amount ledger-amount--${row.sign}`}>{row.amount}</span>
              </li>
            ))}
          </ol>
          <div className="ledger-foot">
            <span>Saldo em reais</span>
            <span className="ledger-amount">R$&nbsp;3.850,13</span>
          </div>
          <div className="ledger-foot ledger-foot--sub">
            <span>Saldo em dólares</span>
            <span className="ledger-amount ledger-amount--out">{'−'}US$&nbsp;9,90</span>
          </div>
        </figure>
        <p className="auth-proof">Seus dados só aparecem para você.</p>
      </aside>
      <main className="auth-main">
        <div className="auth-column">
          <header className="auth-head">
            <h1 className="auth-title">{title}</h1>
            <p className="auth-subtitle">{subtitle}</p>
          </header>
          {children}
        </div>
      </main>
    </div>
  )
}
