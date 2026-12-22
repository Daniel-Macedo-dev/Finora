import type { CSSProperties } from 'react'
import './signature.css'

/**
 * The signature system of "Traço Vivo": the Marco (a brass datum), the Régua (a
 * calibrated rule), three drafting-line motifs and the Compass mark of the
 * wordmark. Everything is inline SVG or CSS: no raster image, no network.
 * All of it is decorative (aria-hidden); the information it points at is always
 * printed as text beside it.
 */

/* ------------------------------------------------------------------ Marco */

interface MarcoProps {
  /**
   * md: a 22px halo and a 10px ring (charts, timelines). sm: a 16px halo, at
   * text scale. lg: a 26px halo (the solid core's large size).
   */
  size?: 'lg' | 'md' | 'sm'
  /**
   * ring: the open centre of variant A. core: variant B's solid core, in two
   * sizes. lg (and the default md): a 26px halo, a 16px alabaster ring with a
   * 1.5px graphite rim and an 8px solid brass centre. sm: a 16px halo, a 10px ring
   * with a 1.25px rim and a 5px centre, which keeps its centre readable at text
   * scale.
   */
  kind?: 'ring' | 'core'
  /** A filled centre instead of an open one: the louder datum (a critical alert). */
  solid?: boolean
  /** Delay of the settle animation, as a CSS time ("340ms"). */
  delay?: string
  /** Plays the settle animation once on mount (not under reduced motion). */
  settle?: boolean
  className?: string
  style?: CSSProperties
}

/**
 * The brass datum: an open ring (the surface shows through the centre) inside a
 * translucent brass halo. It marks now, the active month or the live entry, and
 * is never a bullet, a badge or a decoration of every figure.
 */
export function Marco({
  size = 'md',
  kind = 'ring',
  solid = false,
  delay,
  settle = false,
  className = '',
  style,
}: MarcoProps) {
  return (
    <span
      className={`marco marco-${size}${kind === 'core' ? ' marco-core' : ''}${solid ? ' marco-solid' : ''} ${className}`.trim()}
      data-marco=""
      data-settle={settle ? '' : undefined}
      style={delay ? ({ '--marco-delay': delay, ...style } as CSSProperties) : style}
      aria-hidden="true"
    >
      <span className="marco-ring" />
    </span>
  )
}

/* ------------------------------------------------------------------ Régua */

interface ReguaProps {
  /** A dashed rule is the drop line of a timeline; the solid one frames and divides. */
  variant?: 'solid' | 'dashed'
  /** The rule sweeps in from the left once on mount (not under reduced motion). */
  sweep?: boolean
  /** Delay of the sweep, as a CSS time ("60ms"), to draw several rules in turn. */
  delay?: string
  className?: string
}

/**
 * The calibrated rule: a 1px stone baseline capped at both ends by 6px ticks.
 * It frames a timeline, a day header or a divider that deserves to look drawn;
 * it is never put between every row of a list.
 */
export function Regua({ variant = 'solid', sweep = false, delay, className = '' }: ReguaProps) {
  return (
    <span
      className={`regua ${className}`.trim()}
      data-variant={variant}
      data-sweep={sweep ? '' : undefined}
      style={delay ? ({ '--regua-delay': delay } as CSSProperties) : undefined}
      aria-hidden="true"
    />
  )
}

/* ---------------------------------------------------------------- Compass */

/**
 * The mark beside the wordmark: a 270-degree open graphite arc with a 4px brass
 * dot sitting in the break at 2 o'clock. 18px by default.
 */
export function CompassMark({ size = 18 }: { size?: number }) {
  return (
    <svg
      className="compass-mark"
      width={size}
      height={size}
      viewBox="0 0 18 18"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M10.81 2.24 A7 7 0 1 0 15.76 10.81"
        stroke="var(--ink-primary)"
        strokeWidth="1.75"
        strokeLinecap="round"
      />
      <circle cx="15.06" cy="5.5" r="2" fill="var(--brand)" />
    </svg>
  )
}

/** The wordmark: the Compass mark, 8px apart from "Finora" in DM Sans 600. */
export function Wordmark({ size = 'md' }: { size?: 'md' | 'sm' }) {
  return (
    <span className={`wordmark wordmark-${size}`}>
      <CompassMark size={18} />
      <span className="wordmark-text">Finora</span>
    </span>
  )
}

/* ----------------------------------------------------- Horizonte em branco */

/**
 * Empty-state motif, 240x72: a calibrated baseline with four date ticks, a
 * dashed curve that starts to rise over the last third and ends at an open
 * brass ring with a soft halo and a faint tick above it. A ledger with nothing
 * in it yet, and the first point already marked.
 */
export function HorizonteEmBranco({ className = '' }: { className?: string }) {
  return (
    <svg
      className={`horizonte ${className}`.trim()}
      width="240"
      height="72"
      viewBox="0 0 240 72"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <g className="hz-rule">
        <line x1="16" y1="54" x2="224" y2="54" stroke="var(--border-strong)" strokeWidth="1" />
        {[16, 85, 154, 224].map((x) => (
          <line
            key={x}
            x1={x}
            y1="51.5"
            x2={x}
            y2="56.5"
            stroke="var(--border-strong)"
            strokeWidth="1"
          />
        ))}
      </g>
      <path
        className="hz-curve"
        d="M16 54 Q130 54 196 32"
        stroke="var(--ink-muted)"
        strokeWidth="1.5"
        strokeDasharray="4 4"
        strokeLinecap="round"
      />
      <g className="hz-datum">
        <circle cx="196" cy="32" r="13" fill="var(--brand)" fillOpacity="0.16" />
        <line
          x1="196"
          y1="9"
          x2="196"
          y2="17"
          stroke="var(--ink-muted)"
          strokeOpacity="0.5"
          strokeWidth="1"
        />
        <circle cx="196" cy="32" r="4.75" fill="var(--bg-surface)" stroke="var(--brand)" strokeWidth="2.5" />
      </g>
    </svg>
  )
}

/* -------------------------------------------------- Bilhete de livro-caixa */

/**
 * Empty-state vignette of variant B, 220x92: two ledger tickets, the back one
 * fanned -4 degrees behind an upright front one that carries a 3px brass crest
 * and two placeholder rule bars, and a solid-core brass badge with a plus on its
 * top-right corner. An entry that has not been written yet, and the first one
 * already asked for.
 */
export function BilheteDeLivroCaixa({ className = '' }: { className?: string }) {
  return (
    <svg
      className={`bilhete ${className}`.trim()}
      width="220"
      height="92"
      viewBox="0 0 220 92"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <clipPath id="bilhete-front-clip">
          <rect x="36" y="24" width="148" height="60" rx="8" />
        </clipPath>
      </defs>
      <rect
        className="bl-back"
        x="40"
        y="14"
        width="140"
        height="56"
        rx="8"
        fill="var(--bg-subtle)"
        stroke="var(--border-rule)"
        strokeWidth="1"
      />
      <g className="bl-front">
        <rect
          x="36"
          y="24"
          width="148"
          height="60"
          rx="8"
          fill="var(--bg-surface)"
          stroke="var(--ink-primary)"
          strokeWidth="1.25"
        />
        <rect x="36" y="24" width="148" height="3" fill="var(--brand)" clipPath="url(#bilhete-front-clip)" />
        <rect x="52" y="44" width="44" height="4" rx="2" fill="var(--border)" />
        <rect x="52" y="56" width="28" height="4" rx="2" fill="var(--border)" />
      </g>
      <g className="bl-badge">
        <circle cx="178" cy="24" r="13" fill="var(--brand)" fillOpacity="0.2" />
        <circle cx="178" cy="24" r="9" fill="var(--brand)" stroke="var(--bg-surface)" strokeWidth="1.5" />
        <path
          d="M178 20 V28 M174 24 H182"
          stroke="var(--ink-primary)"
          strokeWidth="1.75"
          strokeLinecap="round"
        />
      </g>
    </svg>
  )
}

/* -------------------------------------------------------------- Mini cartão */

/**
 * The card as an object, 40x26: a graphite rounded rectangle with a thin brass
 * chip and two overlapping circles, the way a card reads at a glance. It sits
 * beside the card's name on the invoice so the page is about something you can
 * hold. A mark only: the name is always printed next to it.
 */
export function MiniCard() {
  return (
    <svg
      className="mini-card"
      width="40"
      height="26"
      viewBox="0 0 40 26"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="0.5" y="0.5" width="39" height="25" rx="4" fill="var(--ink-primary)" />
      <rect
        x="5.5"
        y="6.5"
        width="9"
        height="7"
        rx="1.5"
        fill="none"
        stroke="var(--brand)"
        strokeWidth="1"
      />
      <path d="M5.5 10 H14.5 M10 6.5 V13.5" stroke="var(--brand)" strokeWidth="0.75" />
      <circle cx="28" cy="18" r="4.5" fill="var(--brand)" fillOpacity="0.9" />
      <circle cx="33" cy="18" r="4.5" fill="var(--bg-surface)" fillOpacity="0.55" />
    </svg>
  )
}

/* ------------------------------------------------------ Bússola de partida */

/**
 * Setup-prompt motif, 36x36: two concentric open arcs (stone outside, graphite
 * inside) around a solid brass pin. Sits beside a compact setup banner, such as
 * a missing exchange quotation.
 */
export function BussolaDePartida({ size = 36 }: { size?: number }) {
  return (
    <svg
      className="bussola"
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle
        cx="18"
        cy="18"
        r="14"
        stroke="var(--border-strong)"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeDasharray="66 22"
        transform="rotate(-50 18 18)"
      />
      <circle
        cx="18"
        cy="18"
        r="9"
        stroke="var(--ink-primary)"
        strokeWidth="1.25"
        strokeLinecap="round"
        strokeDasharray="42 14.5"
        transform="rotate(130 18 18)"
      />
      <circle cx="18" cy="18" r="2.5" fill="var(--brand)" />
    </svg>
  )
}

/* ------------------------------------------------------------ Arco fechado */

interface ArcoFechadoProps {
  /** Pixel size of the square; 24 is the reference, 14 fits a pill. */
  size?: number
  /** Positive achievements are green; savings milestones are brass. */
  tone?: 'positive' | 'brand'
}

/**
 * Milestone motif: a closed ring with a crisp check tick, and from 20px up a 4px
 * datum above the tick. Beside a positive achievement (an invoice settled, a goal
 * reached, a healthy savings rate), never beside a neutral figure.
 */
export function ArcoFechado({ size = 24, tone = 'positive' }: ArcoFechadoProps) {
  const color = tone === 'positive' ? 'var(--positive)' : 'var(--brand-border)'
  return (
    <svg
      className="arco-fechado"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="10.25" stroke={color} strokeWidth="1.75" />
      <path
        d="M7.6 12.6 L10.6 15.6 L16.4 9"
        stroke={color}
        strokeWidth="1.75"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {size >= 20 && <circle cx="12" cy="6.6" r="2" fill="var(--brand)" />}
    </svg>
  )
}
