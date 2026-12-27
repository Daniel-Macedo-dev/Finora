import type { ReactElement } from 'react'
import { describe, expect, it } from 'vitest'
import { render as renderBare } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { screen, within } from '../../test/screen'
import InsightsPanel from './InsightsPanel'
import type { AggregateCoverage, Insight, InsightsData } from './types'

/** The notice links to the exchange-rate page, so the panel needs a router. */
function render(ui: ReactElement) {
  return renderBare(<MemoryRouter>{ui}</MemoryRouter>)
}

const COMPLETE: AggregateCoverage = {
  complete: true,
  missingCurrencies: [],
  unavailableRules: [],
}

function insight(overrides: Partial<Insight> = {}): Insight {
  return {
    type: 'EXPENSE_INCREASE',
    severity: 'WARNING',
    title: 'Gastos subiram em relação ao mês anterior',
    message: 'As despesas do mês estão 100% acima do mês anterior.',
    amount: 1000,
    currency: 'BRL',
    ...overrides,
  }
}

function data(overrides: Partial<InsightsData> = {}): InsightsData {
  return {
    month: '2026-08',
    baseCurrency: 'BRL',
    insights: [insight()],
    aggregateCoverage: COMPLETE,
    ...overrides,
  }
}

describe('InsightsPanel — denominação', () => {
  it('mantém a apresentação de um insight em moeda base', () => {
    render(<InsightsPanel data={data()} />)
    expect(screen.getByText('Gastos subiram em relação ao mês anterior')).toBeInTheDocument()
    expect(screen.getByText('Atenção')).toBeInTheDocument()
    expect(screen.getByText('R$ 1.000,00')).toBeInTheDocument()
  })

  it('mostra um valor nativo em dólares como dólares', () => {
    render(
      <InsightsPanel
        data={data({
          insights: [
            insight({ type: 'INVOICE_OVERDUE', severity: 'CRITICAL', amount: 1250.5, currency: 'USD' }),
          ],
        })}
      />,
    )
    expect(screen.getByText('US$ 1.250,50')).toBeInTheDocument()
    expect(screen.queryByText('R$ 1.250,50')).not.toBeInTheDocument()
  })

  it('mostra um valor nativo em euros como euros', () => {
    render(
      <InsightsPanel
        data={data({
          insights: [insight({ type: 'INVOICE_DUE_SOON', amount: 320, currency: 'EUR' })],
        })}
      />,
    )
    expect(screen.getByText(/€/)).toBeInTheDocument()
  })

  it('não inventa centavos em ienes', () => {
    render(
      <InsightsPanel
        data={data({
          insights: [insight({ type: 'CARD_UTILIZATION_HIGH', amount: 90000, currency: 'JPY' })],
        })}
      />,
    )
    expect(screen.getByText('JP¥ 90.000')).toBeInTheDocument()
    expect(screen.queryByText(/90\.000,00/)).not.toBeInTheDocument()
  })

  it('um orçamento exatamente no limite não "passou" nada', () => {
    render(
      <InsightsPanel
        data={data({
          insights: [
            insight({
              type: 'BUDGET_EXCEEDED',
              severity: 'CRITICAL',
              title: 'Limite atingido: Lazer',
              message: 'O orçamento de Lazer chegou ao limite: R$ 200,00 gastos de um limite de R$ 200,00.',
              amount: 0,
            }),
          ],
        })}
      />,
    )
    const item = screen.getByRole('listitem')
    expect(item).toHaveTextContent('Limite atingido: Lazer')
    expect(item).toHaveTextContent('chegou ao limite')
    expect(item).not.toHaveTextContent(/Passou|foi ultrapassado|R\$\s0,00/)
  })

  it('um centavo acima continua dizendo quanto passou', () => {
    render(
      <InsightsPanel
        data={data({ insights: [insight({ type: 'BUDGET_EXCEEDED', severity: 'CRITICAL', amount: 0.01 })] })}
      />,
    )
    expect(screen.getByRole('listitem')).toHaveTextContent(/Passou R\$\s0,01 do limite/)
  })

  it('não transforma um valor ausente em zero', () => {
    render(
      <InsightsPanel data={data({ insights: [insight({ amount: null, currency: null })] })} />,
    )
    expect(screen.getByText('Gastos subiram em relação ao mês anterior')).toBeInTheDocument()
    expect(screen.queryByText('R$ 0,00')).not.toBeInTheDocument()
    expect(screen.queryByText(/^R\$/)).not.toBeInTheDocument()
  })
})

describe('InsightsPanel — cobertura', () => {
  const MIXED: InsightsData = data({
    insights: [
      insight({
        type: 'INVOICE_OVERDUE',
        severity: 'CRITICAL',
        title: 'Fatura vencida: Cartão USD',
        message: 'A fatura de Cartão USD venceu em 01/08/2026 com US$ 900,00 em aberto.',
        amount: 900,
        currency: 'USD',
      }),
    ],
    aggregateCoverage: {
      complete: false,
      missingCurrencies: ['USD', 'EUR'],
      unavailableRules: ['EXPENSE_INCREASE', 'CATEGORY_DOMINANT', 'WISHLIST_AFFORDABLE'],
    },
  })

  it('explica a limitação uma única vez, não uma por regra', () => {
    render(<InsightsPanel data={MIXED} />)
    expect(screen.getAllByText(/Algumas análises consolidadas ficaram de fora/)).toHaveLength(1)
  })

  it('descreve os grupos afetados sem repetir a mesma frase', () => {
    render(<InsightsPanel data={MIXED} />)
    // EXPENSE_INCREASE and CATEGORY_DOMINANT share one phrase; it appears once.
    expect(
      screen.getByText(
        /Ficaram de fora: a comparação de gastos do mês, a viabilidade das compras planejadas\./,
      ),
    ).toBeInTheDocument()
  })

  it('nunca mostra os códigos internos das regras', () => {
    const { container } = render(<InsightsPanel data={MIXED} />)
    for (const code of ['EXPENSE_INCREASE', 'CATEGORY_DOMINANT', 'WISHLIST_AFFORDABLE']) {
      expect(container.textContent).not.toContain(code)
    }
  })

  it('lista as moedas na ordem determinística que o servidor enviou', () => {
    render(<InsightsPanel data={MIXED} />)
    expect(screen.getByText('Precisaria converter: Dólar americano, Euro')).toBeInTheDocument()
  })

  it('mantém o insight nativo visível ao lado da limitação', () => {
    render(<InsightsPanel data={MIXED} />)
    expect(screen.getByText('Fatura vencida: Cartão USD')).toBeInTheDocument()
    expect(screen.getByText('US$ 900,00')).toBeInTheDocument()
  })

  it('não transforma uma regra suprimida em um card vazio', () => {
    render(<InsightsPanel data={MIXED} />)
    expect(screen.getAllByRole('listitem')).toHaveLength(1)
  })

  it('os alertas vêm antes da ressalva, e o mais urgente vem primeiro', () => {
    const { container } = render(
      <InsightsPanel
        data={{
          ...MIXED,
          insights: [
            insight({ type: 'CATEGORY_DOMINANT', severity: 'INFO', title: 'Uma categoria concentra os gastos' }),
            insight({ type: 'BUDGET_STATUS', severity: 'CRITICAL', title: 'Orçamento estourado: Alimentação' }),
            insight({ type: 'GOAL_OFF_PACE', severity: 'WARNING', title: 'Meta fora do ritmo' }),
          ],
        }}
      />,
    )
    const titles = [...container.querySelectorAll('.insight-title')].map((node) => node.textContent)
    expect(titles).toEqual([
      'Orçamento estourado: Alimentação',
      'Meta fora do ritmo',
      'Uma categoria concentra os gastos',
    ])
    // The standing limitation comes after every alert, never between the reader and them.
    const list = container.querySelector('.insight-list')
    const notice = container.querySelector('.insight-coverage')
    expect(list).not.toBeNull()
    expect(notice).not.toBeNull()
    expect(list!.compareDocumentPosition(notice!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('não é um alerta: nada falhou', () => {
    render(<InsightsPanel data={MIXED} />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('não mostra aviso nenhum quando não houve limitação de moeda', () => {
    render(<InsightsPanel data={data({ insights: [] })} />)
    expect(screen.queryByText(/análises consolidadas ficaram de fora/)).not.toBeInTheDocument()
    expect(screen.getByText(/Nada digno de nota por enquanto/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: /Câmbio/ })).not.toBeInTheDocument()
  })

  it('sem cotação, mantém a frase de sempre e não fala de cotação antiga', () => {
    render(<InsightsPanel data={MIXED} />)
    expect(screen.getByText(/Existem valores em moedas que o Finora ainda não pode converter/))
      .toBeInTheDocument()
    expect(screen.queryByText(/Cotação com mais de 30 dias/)).not.toBeInTheDocument()
  })

  it('oferece o caminho para o Câmbio junto do aviso', () => {
    render(<InsightsPanel data={MIXED} />)
    const link = within(screen.getByRole('group', { name: /análises consolidadas/ })).getByRole(
      'link',
      { name: /Câmbio/ },
    )
    expect(link).toHaveAttribute('href', '/exchange-rates')
    expect(link).toHaveTextContent('Câmbio')
  })
})

describe('InsightsPanel — cotação com mais de 30 dias', () => {
  const STALE: InsightsData = data({
    insights: [],
    aggregateCoverage: {
      complete: false,
      missingCurrencies: [],
      unavailableRules: ['EXPENSE_INCREASE', 'WISHLIST_AFFORDABLE'],
      staleRules: ['EXPENSE_INCREASE', 'WISHLIST_AFFORDABLE'],
    },
  })

  it('explica a cotação antiga e como resolver, sem citar os códigos', () => {
    const { container } = render(<InsightsPanel data={STALE} />)
    expect(
      screen.getByText(
        /Cotação com mais de 30 dias: a comparação de gastos do mês, a viabilidade das compras planejadas\. Atualize o câmbio para ver essas análises\./,
      ),
    ).toBeInTheDocument()
    for (const code of ['EXPENSE_INCREASE', 'WISHLIST_AFFORDABLE', 'staleRules']) {
      expect(container.textContent).not.toContain(code)
    }
  })

  it('dá o mesmo motivo a orçamentos retidos só pela cotação antiga', () => {
    render(
      <InsightsPanel
        data={data({
          insights: [],
          aggregateCoverage: {
            complete: false,
            missingCurrencies: [],
            unavailableRules: ['BUDGET_STATUS'],
            staleRules: ['BUDGET_STATUS'],
          },
        })}
      />,
    )
    expect(
      screen.getByText(/Cotação com mais de 30 dias: o acompanhamento de orçamentos\./),
    ).toBeInTheDocument()
    expect(screen.queryByText(/ainda não pode converter/)).not.toBeInTheDocument()
  })

  it('não acusa falta de conversão quando só há cotação antiga', () => {
    render(<InsightsPanel data={STALE} />)
    expect(screen.queryByText(/ainda não pode converter com segurança/)).not.toBeInTheDocument()
    expect(screen.queryByText(/Precisaria converter/)).not.toBeInTheDocument()
  })

  it('mantém o link para o Câmbio', () => {
    render(<InsightsPanel data={STALE} />)
    expect(screen.getByRole('link', { name: /Câmbio/ })).toHaveAttribute('href', '/exchange-rates')
  })

  it('explica cada regra uma vez quando há cotação faltando e cotação antiga', () => {
    render(
      <InsightsPanel
        data={data({
          insights: [],
          aggregateCoverage: {
            complete: false,
            missingCurrencies: ['EUR'],
            unavailableRules: ['COMMITMENT_SHARE_HIGH', 'GOAL_OFF_PACE'],
            staleRules: ['GOAL_OFF_PACE'],
          },
        })}
      />,
    )
    expect(
      screen.getByText(/Ficaram de fora: o peso dos compromissos e parcelas na renda\./),
    ).toBeInTheDocument()
    expect(
      screen.getByText(/Cotação com mais de 30 dias: o ritmo das metas\./),
    ).toBeInTheDocument()
    expect(screen.getByText('Precisaria converter: Euro')).toBeInTheDocument()
  })

  it('aceita um payload antigo, sem staleRules', () => {
    // A vault entry written before the field existed has no such key.
    const legacy = {
      complete: false,
      missingCurrencies: ['USD'],
      unavailableRules: ['EXPENSE_INCREASE'],
    } satisfies AggregateCoverage
    render(<InsightsPanel data={data({ insights: [], aggregateCoverage: legacy })} />)
    expect(screen.getByText(/Ficaram de fora: a comparação de gastos do mês\./)).toBeInTheDocument()
    expect(screen.queryByText(/Cotação com mais de 30 dias/)).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Câmbio/ })).toBeInTheDocument()
  })

  it('não é um alerta nem uma região viva', () => {
    render(<InsightsPanel data={STALE} />)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })
})
