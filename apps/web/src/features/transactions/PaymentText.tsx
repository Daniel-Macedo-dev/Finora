import { accountNameParts } from './accountLabel'

interface PaymentTextProps {
  account: string | undefined
  method: string | null
  /** Every account name the person has, to know what sets this one apart. */
  accountNames: string[]
}

/**
 * "Nubank, Pix": the account first, then the method; either may be missing. The
 * method is never cut. The account may shrink on screen (see accountLabel), so
 * the whole text is also there for assistive technology and in the tooltip.
 */
export default function PaymentText({ account, method, accountNames }: PaymentTextProps) {
  const full = [account, method].filter(Boolean).join(', ')
  return (
    <span className="tx-payment-text" title={full}>
      <span className="tx-payment-shown" aria-hidden="true">
        {account && (
          <span className="tx-account">
            {accountNameParts(account, accountNames).map((part, index) => (
              <span key={index} data-keep={part.keep ? '' : undefined}>
                {part.text}
              </span>
            ))}
          </span>
        )}
        {method && <span className="tx-method">{account ? `, ${method}` : method}</span>}
      </span>
      <span className="visually-hidden">{full}</span>
    </span>
  )
}
