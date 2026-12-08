import { currencyFractionDigits, formatMoney, type CurrencyCode } from '../../lib/money'
import { previewInstallments } from './allocation'

/**
 * Live preview of the installment split. Mirrors the backend's deterministic
 * allocation; the server-generated schedule shown after submission is always
 * the source of truth. Amounts are formatted in the card's currency and split
 * in that currency's smallest unit (see allocation.ts).
 */
export default function InstallmentPreview({
  total,
  count,
  currency,
}: {
  total: number | null
  count: number
  currency: CurrencyCode
}) {
  if (total === null || total <= 0 || count < 1) {
    return null
  }
  const parts = previewInstallments(total, count, currency)
  if (!parts) {
    return null
  }
  const factor = 10 ** currencyFractionDigits(currency)
  const uniform = parts.every((part) => part === parts[0])
  return (
    <div className="cc-preview" aria-live="polite">
      <span className="cc-preview-title">Parcelas previstas</span>
      {uniform ? (
        <span className="cc-preview-line">
          {count}× de <strong>{formatMoney(parts[0], currency)}</strong>
        </span>
      ) : (
        <ul className="cc-preview-list">
          {parts.map((part, index) => (
            <li key={index}>
              <span>
                {index + 1}/{count}
              </span>
              <strong>{formatMoney(part, currency)}</strong>
            </li>
          ))}
        </ul>
      )}
      <span className="cc-preview-note">
        O resto da divisão vai para as últimas parcelas; a soma é exatamente{' '}
        {formatMoney(Math.round(total * factor) / factor, currency)}.
      </span>
    </div>
  )
}
