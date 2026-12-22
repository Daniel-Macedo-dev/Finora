import { useRef, useState, type FormEvent } from 'react'
import Dialog from '../../../components/Dialog'
import FormActions from '../../../components/FormActions'
import FormField from '../../../components/FormField'
import { errorMessage } from '../../../components/states'
import { todayIso } from '../../../lib/month'
import { formatMoney, type CurrencyCode } from '../../../lib/money'
import { useCaptureOptionPrice } from '../api'
import type { PurchaseOption } from '../types'
import { createRequestId } from './requestId'
import '../wishlist.css'
import './priceHistory.css'

interface Props {
  itemId: number
  option: PurchaseOption | null
  /** The item's currency: the option's amounts are shown in it. */
  currency: CurrencyCode
  onClose: () => void
}

/** One message per field; absent means the field is fine. */
interface CaptureErrors {
  observedOn?: string
  offerUrl?: string
}

function isWebLink(raw: string): boolean {
  try {
    const url = new URL(raw)
    return url.protocol === 'https:' || url.protocol === 'http:'
  } catch {
    return false
  }
}

export default function CaptureOptionPriceDialog({ itemId, option, currency, onClose }: Props) {
  const mutation = useCaptureOptionPrice(itemId, option?.id ?? 0)
  const requestId = useRef<string | null>(null)
  const [observedOn, setObservedOn] = useState(() => todayIso())
  const [offerUrl, setOfferUrl] = useState('')
  const [notes, setNotes] = useState('')
  const [errors, setErrors] = useState<CaptureErrors>({})
  const dateRef = useRef<HTMLInputElement>(null)
  const urlRef = useRef<HTMLInputElement>(null)

  function submit(event: FormEvent) {
    event.preventDefault()
    const found: CaptureErrors = {}
    if (!observedOn) found.observedOn = 'Informe a data da observação.'
    if (offerUrl.trim() && !isWebLink(offerUrl.trim())) {
      found.offerUrl = 'Informe o link completo, começando com https://.'
    }
    if (found.observedOn || found.offerUrl) {
      setErrors(found)
      // The message sits under the field, so focus and message are in the same place.
      const first = found.observedOn ? dateRef.current : urlRef.current
      first?.focus({ preventScroll: true })
      // Not every environment lays out (jsdom does not): bring it into view when it can.
      first?.scrollIntoView?.({ block: 'center' })
      return
    }
    setErrors({})
    requestId.current ??= createRequestId()
    mutation.mutate({ clientRequestId: requestId.current, observedOn,
      offerUrl: offerUrl.trim() || null, notes: notes || null }, { onSuccess: onClose })
  }

  return (
    <Dialog open={option !== null} title="Registrar preço atual" onClose={onClose} wide>
      {option && (
        // lang="pt-BR": what we can control for the date field. A native date input
        // paints dd/mm/aaaa or mm/dd/aaaa from the browser's own UI locale, which no
        // attribute overrides; the value sent is always the ISO yyyy-MM-dd.
        <form lang="pt-BR" className="price-dialog-form wishlist-form" noValidate onSubmit={submit}>
          <div className="price-capture-values" aria-label="Valores atuais da opção">
            <p><strong>{option.merchant}</strong></p>
            <p>{option.kind === 'CASH' ? 'À vista' : `${option.installmentCount} parcelas`}</p>
            <p>Preço {formatMoney(option.basePrice, currency)} · frete {formatMoney(option.shipping, currency)} · taxas {formatMoney(option.fees, currency)}</p>
            <p><strong>Total {formatMoney(option.nominalCost, currency)}</strong></p>
          </div>
          <FormField label="Data da observação" error={errors.observedOn}>
            <input ref={dateRef} className="input" type="date" required value={observedOn}
              onChange={(e) => { setObservedOn(e.target.value); setErrors((c) => ({ ...c, observedOn: undefined })) }} />
          </FormField>
          <FormField label="Link da oferta (opcional)" error={errors.offerUrl}>
            <input ref={urlRef} className="input" type="url" placeholder="https://" value={offerUrl}
              onChange={(e) => { setOfferUrl(e.target.value); setErrors((c) => ({ ...c, offerUrl: undefined })) }} />
          </FormField>
          <FormField label="Observações (opcional)">
            <textarea className="textarea" maxLength={2000} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </FormField>
          {/* The actions stay in view while the fields scroll (wishlist.css), so a
              refusal from the server is shown here, beside them. */}
          <div className="wishlist-form-foot">
            {mutation.isError && <p className="form-error" role="alert">{errorMessage(mutation.error)}</p>}
            <FormActions busy={mutation.isPending} submitLabel="Salvar no histórico" onCancel={onClose} />
          </div>
        </form>
      )}
    </Dialog>
  )
}
