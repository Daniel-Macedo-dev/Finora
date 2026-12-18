import Money from '../../components/Money'
import { formatPercent } from '../../lib/format'
import type { CategoryShare } from './types'
import './CategoryBars.css'

/** Bar roles in order; anything past the fifth category shares "other". */
const FILLS = ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'] as const

/**
 * The month's top expense categories as a ruled list: name, amount with its
 * currency, the share as text, and under them a bar as long as that share. The
 * bar is a display of the figure the API sends, not a second calculation, and
 * the number beside it is the reading: colour only tells the rows apart.
 *
 * <p>A share is measured against the month's expenses <em>in that same
 * currency</em>, which is a ratio between comparable operands. The currency is
 * therefore part of every row rather than an unstated assumption, and a row
 * whose share cannot be measured says so, with an empty bar, instead of showing
 * a made-up figure.
 */
export default function CategoryBars({ categories }: { categories: CategoryShare[] }) {
  return (
    <ul className="category-list">
      {categories.map((category, index) => {
        const percent = category.percentOfTotal
        const fill = FILLS[index] ?? 'chart-other'
        return (
          <li key={`${category.categoryId}-${category.currency}`} className="category-row">
            <span className="category-name">
              {category.categoryName}{' '}
              <span className="currency-total-code">{category.currency}</span>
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
                  className={`category-bar-fill category-bar-fill-${fill}`}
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
