import { useRef, useState } from 'react'
import Dialog from '../../../components/Dialog'
import FormActions from '../../../components/FormActions'
import { todayIso } from '../../../lib/month'
import { formatMoney, type CurrencyCode } from '../../../lib/money'
import { useCaptureOptionPrice } from '../api'
import type { PurchaseOption } from '../types'
import { createRequestId } from './requestId'
import './priceHistory.css'

interface Props {
  itemId: number
  option: PurchaseOption | null
  /** The item's currency: the option's amounts are shown in it. */
  currency: CurrencyCode
  onClose: () => void
}

export default function CaptureOptionPriceDialog({ itemId, option, currency, onClose }: Props) {
  const mutation = useCaptureOptionPrice(itemId, option?.id ?? 0)
  const requestId = useRef<string | null>(null)
  const [observedOn, setObservedOn] = useState(() => todayIso())
  const [offerUrl, setOfferUrl] = useState('')
  const [notes, setNotes] = useState('')

  return (
    <Dialog open={option !== null} title="Registrar preço atual" onClose={onClose} wide>
      {option && (
        <form className="price-dialog-form" onSubmit={(event) => {
          event.preventDefault()
          requestId.current ??= createRequestId()
          mutation.mutate({ clientRequestId: requestId.current, observedOn,
            offerUrl: offerUrl || null, notes: notes || null }, { onSuccess: onClose })
        }}>
          <div className="price-capture-values" aria-label="Valores atuais da opção">
            <p><strong>{option.merchant}</strong></p>
            <p>{option.kind === 'CASH' ? 'À vista' : `${option.installmentCount} parcelas`}</p>
            <p>Preço {formatMoney(option.basePrice, currency)} · frete {formatMoney(option.shipping, currency)} · taxas {formatMoney(option.fees, currency)}</p>
            <p><strong>Total {formatMoney(option.nominalCost, currency)}</strong></p>
          </div>
          <label className="form-field">Data da observação
            <input className="input" type="date" required value={observedOn} onChange={(e) => setObservedOn(e.target.value)} />
          </label>
          <label className="form-field">Link da oferta (opcional)
            <input className="input" type="url" placeholder="https://" value={offerUrl} onChange={(e) => setOfferUrl(e.target.value)} />
          </label>
          <label className="form-field">Observações (opcional)
            <textarea className="textarea" maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
          {mutation.isError && <p className="form-error" role="alert">{mutation.error.message}</p>}
          <FormActions busy={mutation.isPending} submitLabel="Salvar no histórico" onCancel={onClose} />
        </form>
      )}
    </Dialog>
  )
}
