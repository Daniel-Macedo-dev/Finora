import { Check } from 'lucide-react'

/**
 * The three dialogs of a recurring commitment, in the order its life runs:
 * write the definition, follow its occurrences, and (for an old planning-only
 * credit definition) point it at a real card. Each dialog says which one it is,
 * in words first: the list is a map, "Passo N de 3" is the answer.
 */
const STEPS = ['Definir', 'Ocorrências', 'Cartão de destino'] as const

export type CommitmentStep = 1 | 2 | 3

export default function CommitmentSteps({ current }: { current: CommitmentStep }) {
  return (
    <div className="commitment-steps">
      <p className="commitment-steps-count">
        Passo {current} de {STEPS.length}: {STEPS[current - 1]}
      </p>
      <ol className="commitment-steps-list" aria-label="Etapas de um recorrente">
        {STEPS.map((label, index) => {
          const position = index + 1
          const state = position < current ? 'done' : position === current ? 'current' : 'next'
          return (
            <li
              key={label}
              className={`commitment-step commitment-step-${state}`}
              aria-current={state === 'current' ? 'step' : undefined}
            >
              <span className="commitment-step-index" aria-hidden="true">
                {state === 'done' ? <Check size={14} /> : position}
              </span>
              {label}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
