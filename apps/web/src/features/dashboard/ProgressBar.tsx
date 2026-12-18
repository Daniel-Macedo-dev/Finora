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
 * An 8 px bar that says its value in text as well as in colour. The width is
 * clamped to the track; a value above 100 still reads as 100 to assistive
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
    >
      <span className="dash-bar-fill" style={{ width: `${clamped}%` }} />
    </div>
  )
}
