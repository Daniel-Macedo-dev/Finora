import Money from '../../components/Money'
import { formatPercent } from '../../lib/format'
import type { CurrencyCode } from '../../lib/money'
import type { CategoryShare } from './types'
import './CategoryBars.css'

/** Mark roles in order: the first is the accent, the rest are neutral steps. */
const FILLS = ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'] as const

/**
 * The month's top expense categories as a short list: a dot, the name, the
 * amount with its currency and the share as text, and under them a thin bar as
 * long as that share. The bar is a display of the figure the API sends, not a
 * second calculation, and the number beside it is the reading: the dot only
 * tells the rows apart.
 *
 * <p>A share is measured against the month's expenses <em>in that same
 * currency</em>, which is a ratio between comparable operands. A row whose
 * share cannot be measured says so, with an empty bar, instead of showing a
 * made-up figure. The currency code is printed only where it differs from the
 * base currency; the amount carries its own symbol either way.
 */
export default function CategoryBars({
  categories,
  baseCurrency,
}: {
  categories: CategoryShare[]
  baseCurrency?: CurrencyCode
}) {
  return (
    <ul className="category-list">
      {categories.map((category, index) => {
        const percent = category.percentOfTotal
        const fill = FILLS[index] ?? 'chart-other'
        return (
          <li key={`${category.categoryId}-${category.currency}`} className="category-row">
            <span className="category-name">
              <span
                className={`category-dot category-fill-${fill}`}
                data-category-mark=""
                aria-hidden="true"
              />
              <span className="category-name-text">{category.categoryName}</span>
              {category.currency !== baseCurrency && (
                <span className="currency-total-code">{category.currency}</span>
              )}
            </span>
            <Money value={category.amount} currency={category.currency} />
            <span className="category-share">
              {percent === null ? (
                <>
                  <span aria-hidden="true">—</span>
                  <span className="visually-hidden">participação indisponível</span>
                </>
              ) : (
                <>
                  {formatPercent(percent)}
                  <span className="visually-hidden"> das despesas em {category.currency}</span>
                </>
              )}
            </span>
            <span className="category-bar" aria-hidden="true">
              {percent !== null && (
                <span
                  className={`category-bar-fill category-fill-${fill}`}
                  data-category-mark=""
                  style={{ width: `${Math.min(Math.max(percent, 0), 100)}%` }}
                />
              )}
            </span>
          </li>
        )
      })}
    </ul>
  )
}
