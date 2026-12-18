import { within } from '@testing-library/react'

/**
 * `Money` typesets one amount as several spans (sign, symbol, integer, cents),
 * so the amount is no longer a single text node. These helpers find an amount
 * by what it prints as a whole: the text content of the `data-money` element,
 * with the no-break space after the symbol read as a plain space.
 */
function normalized(text: string | null): string {
  return (text ?? '').replace(/\s+/g, ' ').trim()
}

/** A `getByText` matcher for an amount: `screen.getByText(money('R$ 8.000,00'))`. */
export function money(expected: string | RegExp) {
  return (_content: string, element: Element | null): boolean => {
    if (!element || !element.hasAttribute('data-money')) return false
    const text = normalized(element.textContent)
    return typeof expected === 'string' ? text === normalized(expected) : expected.test(text)
  }
}

/**
 * Like `money`, for a pattern: finds an amount that is a `Money` element or one
 * printed as plain text, for pieces of a page that have not moved to `Money`.
 */
export function amount(pattern: RegExp) {
  const asMoney = money(pattern)
  return (content: string, element: Element | null): boolean =>
    pattern.test(content) || asMoney(content, element)
}

/**
 * Like `amount`, for an amount given as text: finds a `Money` element whose whole
 * text is it, or a plain text node holding exactly it.
 */
export function printed(text: string) {
  const asMoney = money(text)
  return (content: string, element: Element | null): boolean =>
    normalized(content) === normalized(text) || asMoney(content, element)
}

/** Every displayed amount under a root (the document by default), as printed. */
export function moneyTexts(root: HTMLElement = document.body): string[] {
  return Array.from(root.querySelectorAll('[data-money]')).map((el) => normalized(el.textContent))
}

/** All the elements printing exactly this amount, for a root. */
export function allByMoney(root: HTMLElement, expected: string | RegExp): HTMLElement[] {
  return within(root).queryAllByText(money(expected))
}
