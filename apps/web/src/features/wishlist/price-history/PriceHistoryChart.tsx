import {
  CartesianGrid, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts'
import { formatDate } from '../../../lib/format'
import { currencyFractionDigits, formatMoney, type CurrencyCode } from '../../../lib/money'
import type { PriceChartResponse } from '../types'

interface Props {
  data: PriceChartResponse
  currency: CurrencyCode
  /** The item's target price, when it has one: drawn as a labelled line. */
  targetPrice?: number | null
}

/**
 * The Y axis wraps the data (and the target line, so it is always on screen)
 * with a little air, instead of starting at zero: a price that moves between
 * 1.450 and 1.500 would otherwise be a flat line near the top of the plot.
 * Only the axis is scaled here; every figure drawn is the server's.
 */
function fittedDomain(values: number[], currency: CurrencyCode): [number, number] {
  const low = Math.min(...values)
  const high = Math.max(...values)
  const air = (high - low) * 0.15 || Math.abs(high) * 0.05 || 1
  const unit = currencyFractionDigits(currency) > 0 ? 0.01 : 1
  const floor = Math.max(0, low - air)
  return [Math.floor(floor / unit) * unit, Math.ceil((high + air) / unit) * unit]
}

export default function PriceHistoryChart({ data, currency, targetPrice = null }: Props) {
  const hasTarget = typeof targetPrice === 'number'
  const domain = fittedDomain(
    [...data.points.map((point) => point.nominalCost), ...(hasTarget ? [targetPrice] : [])],
    currency,
  )
  return <>
    <p className="visually-hidden">Gráfico com {data.points.length} dias, de {formatDate(data.points[0].observedOn)} a {formatDate(data.points.at(-1)!.observedOn)}.{hasTarget ? ` Linha tracejada no preço alvo, ${formatMoney(targetPrice, currency)}.` : ''}</p>
    <div className="price-chart" role="img" aria-label="Linha da evolução dos preços observados">
      <ResponsiveContainer width="100%" height="100%"><LineChart data={data.points} margin={{ top: 8, right: 16, bottom: 4, left: 8 }}>
        <CartesianGrid strokeDasharray="3 3" stroke="var(--chart-grid)" />
        {/* A few dates, never a crowd: the ends and what fits between with room to read. */}
        <XAxis dataKey="observedOn" tickFormatter={formatDate} interval="preserveStartEnd" minTickGap={64} tickMargin={6} />
        <YAxis allowDecimals={currencyFractionDigits(currency) > 0} domain={domain} tickCount={5} tickFormatter={(value) => formatMoney(Number(value), currency)} width={104} />
        <Tooltip formatter={(value) => formatMoney(Number(value), currency)} labelFormatter={(value) => formatDate(String(value))} />
        {hasTarget && <ReferenceLine y={targetPrice} stroke="var(--positive)" strokeDasharray="6 4" strokeWidth={2}
          label={{ value: `Alvo ${formatMoney(targetPrice, currency)}`, position: 'insideTopRight', fill: 'var(--positive)', fontSize: 12 }} />}
        <Line type="monotone" dataKey="nominalCost" name="Menor preço" stroke="var(--brand)" strokeWidth={3} dot={data.points.length <= 14} />
      </LineChart></ResponsiveContainer>
    </div>
  </>
}
