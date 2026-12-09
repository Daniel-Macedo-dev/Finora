import Money from '../../components/Money'
import { formatPercent } from '../../lib/format'
import type { CategoryShare } from './types'
import './CategoryBars.css'

/** Swatch roles in order; anything past the fifth category shares "other". */
const SWATCHES = ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'] as const

/**
 * The month's top expense categories as a ruled list: colour swatch, name,
 * amount with its currency and the share, as text. No chart: a list reads
 * faster for comparison and the colour is never the only way to tell rows apart.
 *
 * <p>A share is measured against the month's expenses <em>in that same
 * currency</em>, which is a ratio between comparable operands. The currency is
 * therefore part of every row rather than an unstated assumption, and a row
 * whose share cannot be measured says so instead of showing a made-up figure.
 */
export default function CategoryBars({ categories }: { categories: CategoryShare[] }) {
  return (
    <ul className="category-list">
      {categories.map((category, index) => {
        const percent = category.percentOfTotal
        const swatch = SWATCHES[index] ?? 'chart-other'
        return (
          <li key={`${category.categoryId}-${category.currency}`} className="category-row">
            <span className={`category-swatch category-swatch-${swatch}`} aria-hidden="true" />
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
          </li>
        )
      })}
    </ul>
  )
}
