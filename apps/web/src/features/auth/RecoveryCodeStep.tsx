import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { Check, Copy } from 'lucide-react'
import AlertItem from '../../components/AlertItem'
import './recovery-code.css'

interface RecoveryCodeStepProps {
  /** Shown once. It lives in the caller's state and nowhere else. */
  code: string
  actionLabel: string
  onContinue: () => void
}

const COPIED = 'Código copiado.'
const COPY_FAILED = 'Não foi possível copiar. Selecione e copie o código manualmente.'

/**
 * The one moment a recovery code is visible: read the warning, copy or write
 * the code down, say it is kept, move on. Shared by sign-up, password recovery
 * and the profile. There is deliberately no way to skip it.
 */
export default function RecoveryCodeStep({ code, actionLabel, onContinue }: RecoveryCodeStepProps) {
  const [saved, setSaved] = useState(false)
  const [copyResult, setCopyResult] = useState<'copied' | 'failed' | null>(null)
  const warningRef = useRef<HTMLParagraphElement>(null)
  const labelId = useId()

  // The form that was on screen is gone: start reading from the warning.
  useEffect(() => {
    warningRef.current?.focus()
  }, [])

  async function copyCode() {
    try {
      await navigator.clipboard.writeText(code)
      setCopyResult('copied')
    } catch {
      setCopyResult('failed')
    }
  }

  return (
    <div className="recovery-step">
      <AlertItem tone="warning">
        <p ref={warningRef} tabIndex={-1} className="recovery-warning">
          Este código é a única forma de criar uma nova senha se você esquecer a atual. Ele aparece
          só agora.
        </p>
      </AlertItem>

      <div className="recovery-sheet">
        <p id={labelId} className="recovery-label">
          Seu código
        </p>
        <div role="group" aria-labelledby={labelId} className="recovery-code">
          {code.split('-').map((group, index) => (
            // Two rows of two groups at every width. The hyphen between the rows
            // stays in the text (selection, screen reader) but is not drawn.
            <Fragment key={index}>
              {index === 2 ? (
                <>
                  <span className="recovery-code-turn">-</span>
                  <br />
                </>
              ) : (
                index > 0 && '-'
              )}
              <span className="recovery-code-group">{group}</span>
            </Fragment>
          ))}
        </div>
        <button type="button" className="btn btn-secondary recovery-copy" onClick={copyCode}>
          {copyResult === 'copied' ? (
            <Check size={18} aria-hidden="true" />
          ) : (
            <Copy size={18} aria-hidden="true" />
          )}
          Copiar código
        </button>
        <p role="status" className="recovery-copy-status" data-result={copyResult ?? undefined}>
          {copyResult === 'copied' ? COPIED : copyResult === 'failed' ? COPY_FAILED : ''}
        </p>
      </div>

      <label className="recovery-confirm">
        <input
          type="checkbox"
          checked={saved}
          onChange={(event) => setSaved(event.target.checked)}
        />
        <span>Guardei meu código em um lugar seguro</span>
      </label>

      <button
        type="button"
        className="btn btn-primary recovery-continue"
        disabled={!saved}
        onClick={onContinue}
      >
        {actionLabel}
      </button>
    </div>
  )
}
