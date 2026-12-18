import { CartesianGrid, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts'
import { formatDate } from '../../../lib/format'
import { currencyFractionDigits, formatMoney, type CurrencyCode } from '../../../lib/money'
import type { PriceChartResponse } from '../types'

export default function PriceHistoryChart({ data, currency }: { data: PriceChartResponse; currency: CurrencyCode }) {
  return <>
    <p className="visually-hidden">Gráfico com {data.points.length} dias, de {formatDate(data.points[0].observedOn)} a {formatDate(data.points.at(-1)!.observedOn)}.</p>
    <div className="price-chart" role="img" aria-label="Linha da evolução dos preços observados">
      <ResponsiveContainer width="100%" height="100%"><LineChart data={data.points} margin={{ top: 8, right: 16, bottom: 4, left: 8 }}>
        <CartesianGrid strokeDasharray="3 3" /><XAxis dataKey="observedOn" tickFormatter={formatDate} />
        <YAxis allowDecimals={currencyFractionDigits(currency) > 0} tickFormatter={(value) => formatMoney(Number(value), currency)} width={104} />
        <Tooltip formatter={(value) => formatMoney(Number(value), currency)} labelFormatter={(value) => formatDate(String(value))} />
        <Line type="monotone" dataKey="nominalCost" name="Menor preço" stroke="var(--brand)" strokeWidth={3} dot />
      </LineChart></ResponsiveContainer>
    </div>
  </>
}
