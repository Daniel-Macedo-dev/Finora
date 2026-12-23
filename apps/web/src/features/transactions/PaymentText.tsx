interface PaymentTextProps {
  account: string | undefined
  method: string | null
}

/**
 * "Nubank, Pix": the account first, then the method; either may be missing.
 * Nothing of it is ever cut: a text too long for its column wraps inside its own
 * row, and the method moves to the next line whole.
 */
export default function PaymentText({ account, method }: PaymentTextProps) {
  return (
    <span className="tx-payment-text" title={[account, method].filter(Boolean).join(', ')}>
      {account && <span className="tx-account">{account}</span>}
      {account && method && ', '}
      {method && <span className="tx-method">{method}</span>}
    </span>
  )
}
