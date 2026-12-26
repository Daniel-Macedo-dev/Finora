import type { CSSProperties } from 'react'
import { Check, ChevronsRight } from 'lucide-react'
import type { MarkKind, PriceMark } from './placement'

/** The scale runs from nothing to twice the target, so the line sits in the middle. */
const SCALE_END = 2

function Shape({ kind, beyond }: { kind: MarkKind; beyond: boolean }) {
  if (beyond) return <ChevronsRight className="wl-shape-beyond" strokeWidth={3} />
  return <span className="wl-shape">{kind === 'reached' && <Check strokeWidth={4} />}</span>
}

/**
 * One row of the chart: the target line, and the price before or past it. It is a
 * picture of figures the row already prints, so it is hidden from assistive
 * technology and carries no text.
 */
export default function PriceScale({ mark }: { mark: PriceMark }) {
  const beyond = mark.share > SCALE_END
  const position = (Math.min(Math.max(mark.share, 0), SCALE_END) / SCALE_END) * 100
  return (
    <div
      className="wl-scale"
      aria-hidden="true"
      data-mark={mark.kind}
      data-side={mark.share > 1 ? 'past' : 'before'}
      data-beyond={beyond || undefined}
      style={{ '--wl-position': `${position}%` } as CSSProperties}
    >
      <span className="wl-zone" />
      <span className="wl-line" />
      <span className="wl-plot">
        <span className="wl-gap" />
        <span className="wl-mark">
          <Shape kind={mark.kind} beyond={beyond} />
        </span>
      </span>
    </div>
  )
}

const KEYS: { kind: MarkKind; label: string }[] = [
  { kind: 'reached', label: 'Observado, chegou ao alvo' },
  { kind: 'above', label: 'Observado, acima do alvo' },
  { kind: 'option', label: 'Melhor opção, sem veredito' },
  { kind: 'pending', label: 'Sem veredito até sincronizar' },
]

/** What the line and the marks on screen mean; only the shapes that are drawn. */
export function ScaleLegend({ marks }: { marks: PriceMark[] }) {
  if (marks.length === 0) return null
  return (
    <div className="wl-legend">
      <span className="wl-key">
        <span className="wl-key-line" aria-hidden="true" />
        Linha: preço alvo de cada item
      </span>
      {KEYS.filter((key) => marks.some((mark) => mark.kind === key.kind)).map((key) => (
        <span key={key.kind} className="wl-key">
          <span className="wl-mark" data-mark={key.kind} aria-hidden="true">
            <Shape kind={key.kind} beyond={false} />
          </span>
          {key.label}
        </span>
      ))}
      {marks.some((mark) => mark.share > SCALE_END) && (
        <span className="wl-key">
          <span className="wl-mark" aria-hidden="true">
            <Shape kind="above" beyond />
          </span>
          Mais que o dobro do alvo: segue além da escala
        </span>
      )}
    </div>
  )
}
