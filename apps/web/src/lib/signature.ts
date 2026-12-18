/**
 * Which signature variant of "Traço Vivo" the build shows. A throwaway switch
 * for the product owner's comparison: components branch on `SIG`, and this is
 * the only file that reads the environment.
 *
 * Build with `VITE_FINORA_SIG=A` or `VITE_FINORA_SIG=B`, or flip `DEFAULT_SIG`
 * by hand to look at either variant with a plain build.
 */
export type Signature = 'A' | 'B'

/** The variant a plain build (no environment value) shows. */
const DEFAULT_SIG: Signature = 'A'

const fromEnv = import.meta.env.VITE_FINORA_SIG

export const SIG: Signature = fromEnv === 'A' || fromEnv === 'B' ? fromEnv : DEFAULT_SIG
