import Money from '../../components/Money'
import { formatPercent } from '../../lib/format'
import { SIG } from '../../lib/signature'
import type { CurrencyCode } from '../../lib/money'
import type { CategoryShare } from './types'
import './CategoryBars.css'

/** Mark roles in order: the first is the brass, the rest are the architectural pigments. */
const FILLS = ['chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-5'] as const

function CategoryRow({
  category,
  fill,
  showShare = true,
}: {
  category: CategoryShare
  fill: string
  showShare?: boolean
}) {
  const percent = category.percentOfTotal
  return (
    <li className="category-row">
      <span className="category-name">
        <span
          className={`category-dot category-fill-${fill}`}
          data-category-mark=""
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
            className={`category-bar-fill category-fill-${fill}`}
            data-category-mark=""
            style={{ width: `${Math.min(Math.max(percent, 0), 100)}%` }}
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
  let index = 0
  const nextFill = () => FILLS[index++] ?? 'chart-other'

  return (
    <div className="category-groups">
      {inBase.length > 0 && (
        <ul className="category-list">
          {inBase.map((category) => (
            <CategoryRow
              key={`${category.categoryId}-${category.currency}`}
              category={category}
              fill={nextFill()}
            />
          ))}
        </ul>
      )}
      {currencies.map((currency) => {
        const group = others.filter((category) => category.currency === currency)
        // One category that is the whole of its currency says so in the label,
        // with the API's own percentage; a longer list keeps a share per row.
        const only = group.length === 1 ? group[0] : null
        const label =
          SIG === 'B'
            ? `Outras moedas neste mês (${currency})`
            : only && only.percentOfTotal !== null
              ? `Em outra moeda (${formatPercent(only.percentOfTotal)} em ${currency})`
              : `Em outra moeda (${currency})`
        return (
          <div key={currency} className="category-other">
            <p className="category-other-label">{label}</p>
            <ul className="category-list">
              {group.map((category) => (
                <CategoryRow
                  key={`${category.categoryId}-${category.currency}`}
                  category={category}
                  fill={nextFill()}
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
