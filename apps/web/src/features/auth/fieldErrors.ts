import { ApiError } from '../../lib/api'

/**
 * The messages the server attached to fields this form has, or null when there
 * is none and the error belongs to the form as a whole.
 */
export function serverFieldErrors<Field extends string>(
  error: unknown,
  fields: readonly Field[],
): Partial<Record<Field, string>> | null {
  if (!(error instanceof ApiError)) {
    return null
  }
  const found: Partial<Record<Field, string>> = {}
  for (const { field, message } of error.fieldErrors) {
    const known = fields.find((name) => name === field)
    if (known) {
      found[known] ??= message
    }
  }
  return Object.keys(found).length > 0 ? found : null
}
