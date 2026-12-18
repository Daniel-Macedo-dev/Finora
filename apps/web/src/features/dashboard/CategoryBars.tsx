import Money from '../../components/Money'
import { formatPercent } from '../../lib/format'
import type { CurrencyCode } from '../../lib/money'
import { dotColor } from '../transactions/categoryDot'
import type { CategoryShare } from './types'
import './CategoryBars.css'

function CategoryRow({
  category,
  showShare = true,
}: {
  category: CategoryShare
  showShare?: boolean
}) {
  const percent = category.percentOfTotal
  const color = dotColor(category.categoryId)
  return (
    <li className="category-row">
      <span className="category-name">
        <span
          className="category-dot"
          data-category-mark=""
          style={{ backgroundColor: color }}
          aria-hidden="true"
        />
        <span className="category-name-text">{category.categoryName}</span>
      </span>
      <Money value={category.amount} currency={category.currency} />
      <span className="category-share">
        {!showShare ? null : percent === null ? (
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
            className="category-bar-fill"
            data-category-mark=""
            style={{
              width: `${Math.min(Math.max(percent, 0), 100)}%`,
              backgroundColor: color,
            }}
          />
        )}
      </span>
    </li>
  )
}

/**
 * The month's top expense categories as a short list: a dot, the name, the
 * amount with its currency and the share as text, and under them a thin bar as
 * long as that share. The bar is a display of the figure the API sends, not a
 * second calculation, and the number beside it is the reading: the dot only
 * tells the rows apart.
 *
 * <p>A share is measured against the month's expenses <em>in that same
 * currency</em>, so the rows in the base currency form the list and a category
 * in any other currency is set apart under a hairline with a quiet note: its
 * percentage is a share of that currency, not of the reais above. A row whose
 * share cannot be measured says so, with an empty bar, instead of showing a
 * made-up figure.
 */
export default function CategoryBars({
  categories,
  baseCurrency,
}: {
  categories: CategoryShare[]
  baseCurrency?: CurrencyCode
}) {
  const inBase = categories.filter(
    (category) => baseCurrency === undefined || category.currency === baseCurrency,
  )
  const others = categories.filter(
    (category) => baseCurrency !== undefined && category.currency !== baseCurrency,
  )
  const currencies = [...new Set(others.map((category) => category.currency))]

  return (
    <div className="category-groups">
      {inBase.length > 0 && (
        <ul className="category-list">
          {inBase.map((category) => (
            <CategoryRow
              key={`${category.categoryId}-${category.currency}`}
              category={category}
            />
          ))}
        </ul>
      )}
      {currencies.map((currency) => {
        const group = others.filter((category) => category.currency === currency)
        // One category that is the whole of its currency has no share to show
        // beside it: the API's percentage is of that currency, not of the reais.
        const only = group.length === 1 ? group[0] : null
        return (
          <div key={currency} className="category-other">
            <p className="category-other-label">Outras moedas neste mês ({currency})</p>
            <ul className="category-list">
              {group.map((category) => (
                <CategoryRow
                  key={`${category.categoryId}-${category.currency}`}
                  category={category}
                      showShare={only === null || only.percentOfTotal === null}
                />
              ))}
            </ul>
          </div>
        )
      })}
    </div>
  )
}
