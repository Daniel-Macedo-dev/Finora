import type { CSSProperties } from 'react'
import { Marco } from '../../components/signature'
import type { ProgressTone } from './progress'

interface ProgressBarProps {
  /** Accessible name: what the bar measures ("Orçamentos do mês"). */
  label: string
  /** 0-100 scale as served by the API; null draws an empty track. */
  percent: number | null
  tone?: ProgressTone
  /** Spoken value, e.g. "102% do limite, excedeu em R$ 12,30". */
  valueText?: string
}

/**
 * A Régua that says its value in text as well as in colour: a calibrated rule
 * with an end tick on each side, a graphite stroke drawn up to the used point and
 * the brass Marco sitting on that point. The position is the API's percentage,
 * only clamped to the rule; a value above 100 still reads as 100 to assistive
 * technology, with the overshoot carried by `valueText`.
 */
export default function ProgressBar({ label, percent, tone = 'ok', valueText }: ProgressBarProps) {
  const clamped = percent === null ? 0 : Math.min(Math.max(percent, 0), 100)
  return (
    <div
      className={`dash-bar dash-bar-${tone}`}
      data-tone={tone === 'ok' ? undefined : tone}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent === null ? undefined : Math.round(clamped)}
      aria-valuetext={valueText}
      style={{ '--bar-at': `${clamped}%` } as CSSProperties}
    >
      <span className="dash-bar-fill" />
      {percent !== null && <Marco size="sm" className="dash-bar-marco" />}
    </div>
  )
}
