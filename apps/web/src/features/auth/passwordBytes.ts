/**
 * The API hashes at most 72 bytes of UTF-8, and accented letters or emoji take
 * more than one. For a password being set, after the 8 to 72 character check;
 * never for one that is only checked.
 */
export function passwordBytesError(password: string): string | undefined {
  return new TextEncoder().encode(password).length > 72
    ? 'A senha é longa demais: letras com acento, emojis e alguns símbolos ocupam mais espaço. Use uma senha mais curta.'
    : undefined
}
