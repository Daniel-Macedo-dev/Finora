import type { CSSProperties } from 'react'
import { Check, ChevronsRight } from 'lucide-react'
import { SCALE_END, isBeyond, type MarkKind, type PriceMark } from './placement'

function Shape({ kind, beyond }: { kind: MarkKind; beyond: boolean }) {
  if (beyond) return <ChevronsRight className="wl-shape-beyond" strokeWidth={3} />
  return <span className="wl-shape">{kind === 'reached' && <Check strokeWidth={4} />}</span>
}

/**
 * The middle cell of a row: the target line with the price before or past it,
 * and under it the words the drawing cannot carry alone. The drawing is a picture
 * of figures the row already prints, so it is hidden from assistive technology;
 * the words are not.
 */
export default function PriceScale({ mark, notes }: { mark: PriceMark | null; notes: string[] }) {
  if (mark === null && notes.length === 0) return null
  const beyond = mark !== null && isBeyond(mark)
  const side = mark === null ? undefined : mark.share > 1 ? 'past' : 'before'
  return (
    <div className="wl-cell">
      {mark && (
        <div
          className="wl-scale"
          aria-hidden="true"
          data-mark={mark.kind}
          data-side={side}
          data-beyond={beyond || undefined}
          style={
            {
              '--wl-position': `${(Math.min(Math.max(mark.share, 0), SCALE_END) / SCALE_END) * 100}%`,
            } as CSSProperties
          }
        >
          <span className="wl-zone" />
          <span className="wl-line" />
          <span className="wl-track">
            <span className="wl-plot">
              <span className="wl-gap" />
              <span className="wl-mark">
                <Shape kind={mark.kind} beyond={beyond} />
              </span>
            </span>
          </span>
        </div>
      )}
      {notes.length > 0 && (
        // The words stay in the half of the cell on the mark's side, clear of the line.
        <p className="wl-note" data-at={beyond ? 'beyond' : side}>
          {notes.map((note) => (
            <span key={note}>{note}</span>
          ))}
        </p>
      )}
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
      {marks.some(isBeyond) && (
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
