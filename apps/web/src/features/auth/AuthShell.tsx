import type { ReactNode } from 'react'
import './auth.css'

interface AuthShellProps {
  title: string
  subtitle: string
  children: ReactNode
}

/**
 * Shared chrome for the public auth pages, direction "Caderno": an editorial
 * brand panel on one side and the form column on the other. Below 900px the
 * panel stacks above the form. The page owns the single h1 (the form title).
 */
export default function AuthShell({ title, subtitle, children }: AuthShellProps) {
  return (
    <div className="auth-page">
      <aside className="auth-panel">
        <p className="auth-wordmark">Finora</p>
        <div className="auth-statement enter">
          <p className="auth-statement-text">Seu dinheiro, em ordem.</p>
          <p className="auth-support">Contas, cartões e metas em um só lugar.</p>
        </div>
        <ul className="auth-proof">
          <li>Cada valor com a sua moeda</li>
          <li>Seus dados só aparecem para você</li>
        </ul>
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
