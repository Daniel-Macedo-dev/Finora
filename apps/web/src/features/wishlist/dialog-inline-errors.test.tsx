import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import CaptureOptionPriceDialog from './price-history/CaptureOptionPriceDialog'
import { SnapshotDialog } from './price-history/PriceHistorySection'
import PurchaseOptionForm from './PurchaseOptionForm'
import type { PurchaseOption } from './types'

/**
 * A wrong field says so where it is: a message under it, an error border (the
 * shared `aria-invalid` rule), `aria-describedby` pointing at the message, and
 * the focus on the first one. Typing in the field withdraws its message.
 */

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function withProviders(ui: ReactNode) {
  vi.stubGlobal('fetch', vi.fn(async () => json([])))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/wishlist/7']}>
        <Routes>
          <Route path="/wishlist/:id" element={ui} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  )
}

/** The message a field points at through `aria-describedby`, or null when it points at none. */
function messageOf(field: HTMLElement): string | null {
  const ids = (field.getAttribute('aria-describedby') ?? '').split(' ').filter(Boolean)
  for (const id of ids) {
    const element = document.getElementById(id)
    if (element?.classList.contains('field-error')) return element.textContent
  }
  return null
}

function expectInvalid(label: string, message: string) {
  const field = screen.getByLabelText(label)
  expect(field, label).toHaveAttribute('aria-invalid', 'true')
  expect(messageOf(field), label).toBe(message)
}

function expectValid(label: string) {
  const field = screen.getByLabelText(label)
  expect(field, label).not.toHaveAttribute('aria-invalid')
  expect(messageOf(field), label).toBeNull()
}

const submitSnapshot = () => fireEvent.click(screen.getByRole('button', { name: 'Salvar no histórico' }))

function renderSnapshot(currency: CurrencyCode = 'BRL') {
  return render(withProviders(
    <SnapshotDialog itemId={7} options={[]} currency={currency} open initial={null} onClose={() => undefined} />,
  ))
}

describe('"Registrar preço"', () => {
  it('marks the fields that are wrong, under each one, and focuses the first', () => {
    renderSnapshot()
    submitSnapshot()
    expectInvalid('Loja', 'Informe a loja.')
    expectInvalid('Preço', 'Informe o preço.')
    expectValid('Frete')
    expectValid('Data')
    expect(screen.getByLabelText('Loja')).toHaveFocus()
  })

  it('lets the browser stay out of it: the form is validated by the page', () => {
    renderSnapshot()
    expect(screen.getByLabelText('Loja').closest('form')).toHaveAttribute('novalidate')
  })

  it('withdraws a message as soon as that field is typed in', () => {
    renderSnapshot()
    submitSnapshot()
    fireEvent.change(screen.getByLabelText('Loja'), { target: { value: 'Loja A' } })
    expectValid('Loja')
    expectInvalid('Preço', 'Informe o preço.')
  })

  it('does not send anything while a field is wrong', () => {
    renderSnapshot()
    submitSnapshot()
    expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(0)
  })

  it('asks for the installments when the payment is installment', () => {
    renderSnapshot()
    fireEvent.change(screen.getByLabelText('Loja'), { target: { value: 'Loja A' } })
    fireEvent.change(screen.getByLabelText('Preço'), { target: { value: '100' } })
    fireEvent.change(screen.getByLabelText('Pagamento'), { target: { value: 'INSTALLMENT' } })
    submitSnapshot()
    expectInvalid('Parcelas', 'Informe de 1 a 120 parcelas.')
    expectInvalid('Valor da parcela', 'Informe o valor da parcela.')
    expectValid('Loja')
    expectValid('Preço')
  })

  it('refuses centavos in yen under the amount, in the same words as the other forms', () => {
    renderSnapshot('JPY')
    fireEvent.change(screen.getByLabelText('Loja'), { target: { value: 'Loja A' } })
    fireEvent.change(screen.getByLabelText('Preço'), { target: { value: '100.5' } })
    submitSnapshot()
    expectInvalid('Preço', 'O iene não tem centavos: informe um valor inteiro.')
  })

  it('refuses more than two decimals under the amount, in the same words as the other forms', () => {
    renderSnapshot()
    fireEvent.change(screen.getByLabelText('Loja'), { target: { value: 'Loja A' } })
    fireEvent.change(screen.getByLabelText('Preço'), { target: { value: '10,1234' } })
    fireEvent.change(screen.getByLabelText('Frete'), { target: { value: '1,0050' } })
    submitSnapshot()
    expectInvalid('Preço', 'Use no máximo duas casas decimais.')
    expectInvalid('Frete', 'Use no máximo duas casas decimais.')
  })

  it('refuses a negative shipping and an offer link that is not a link', () => {
    renderSnapshot()
    fireEvent.change(screen.getByLabelText('Loja'), { target: { value: 'Loja A' } })
    fireEvent.change(screen.getByLabelText('Preço'), { target: { value: '100' } })
    fireEvent.change(screen.getByLabelText('Frete'), { target: { value: '-5' } })
    fireEvent.change(screen.getByLabelText('Link da oferta'), { target: { value: 'oferta' } })
    submitSnapshot()
    expectInvalid('Frete', 'O valor não pode ser negativo.')
    expectInvalid('Link da oferta', 'Informe o link completo, começando com https://.')
    expect(screen.getByLabelText('Frete')).toHaveFocus()
  })

  it.each<[CurrencyCode, string]>([
    ['BRL', '0,00'],
    ['USD', '0,00'],
    ['JPY', '0'],
  ])('shows one placeholder on every amount, in the digits of %s', (currency, placeholder) => {
    renderSnapshot(currency)
    fireEvent.change(screen.getByLabelText('Pagamento'), { target: { value: 'INSTALLMENT' } })
    for (const label of ['Preço', 'Frete', 'Taxas', 'Valor da parcela']) {
      expect(screen.getByLabelText(label), label).toHaveAttribute('placeholder', placeholder)
      expect(screen.getByLabelText(label), label).toHaveValue('')
    }
  })

  it('reads the date as a Brazilian would', () => {
    renderSnapshot()
    expect(screen.getByLabelText('Loja').closest('form')).toHaveAttribute('lang', 'pt-BR')
  })

  it('keeps its actions in a footer that stays in view', () => {
    renderSnapshot()
    const foot = screen.getByRole('button', { name: 'Salvar no histórico' }).closest('.wishlist-form-foot')
    expect(foot).not.toBeNull()
    expect(foot?.closest('form')).toBe(screen.getByLabelText('Loja').closest('form'))
  })
})

describe('"Registrar preço": amounts typed the Brazilian way', () => {
  /** Renders the dialog and records every POST body the form sends. */
  function renderRecording(currency: CurrencyCode = 'BRL') {
    const bodies: Array<Record<string, unknown>> = []
    renderSnapshot(currency)
    vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') bodies.push(JSON.parse(String(init.body)))
      return json({})
    }))
    fireEvent.change(screen.getByLabelText('Loja'), { target: { value: 'Loja A' } })
    fireEvent.change(screen.getByLabelText('Preço'), { target: { value: '100' } })
    return bodies
  }

  it('sends a shipping typed "15,50" as 15.5, not as zero', async () => {
    const bodies = renderRecording()
    fireEvent.change(screen.getByLabelText('Frete'), { target: { value: '15,50' } })
    fireEvent.change(screen.getByLabelText('Taxas'), { target: { value: '2,25' } })
    submitSnapshot()
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ basePrice: 100, shipping: 15.5, fees: 2.25 })
  })

  it('reads a price with a thousands dot and a decimal comma', async () => {
    const bodies = renderRecording()
    fireEvent.change(screen.getByLabelText('Preço'), { target: { value: '1.234,56' } })
    submitSnapshot()
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ basePrice: 1234.56, shipping: 0, fees: 0 })
  })

  it('reads an installment amount typed "99,90"', async () => {
    const bodies = renderRecording()
    fireEvent.change(screen.getByLabelText('Pagamento'), { target: { value: 'INSTALLMENT' } })
    fireEvent.change(screen.getByLabelText('Parcelas'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('Valor da parcela'), { target: { value: '99,90' } })
    submitSnapshot()
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ installmentCount: 10, installmentAmount: 99.9 })
  })

  it.each(['Frete', 'Taxas'])('refuses "abc" in %s under the field, and sends nothing', async (label) => {
    const bodies = renderRecording()
    fireEvent.change(screen.getByLabelText(label), { target: { value: 'abc' } })
    submitSnapshot()
    expectInvalid(label, 'Informe um valor numérico válido.')
    expect(screen.getByLabelText(label)).toHaveFocus()
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(bodies).toHaveLength(0)

    fireEvent.change(screen.getByLabelText(label), { target: { value: '3,5' } })
    expectValid(label)
  })

  it('refuses "abc" in the price and in the installment amount the same way', () => {
    const bodies = renderRecording()
    fireEvent.change(screen.getByLabelText('Pagamento'), { target: { value: 'INSTALLMENT' } })
    fireEvent.change(screen.getByLabelText('Preço'), { target: { value: 'abc' } })
    fireEvent.change(screen.getByLabelText('Parcelas'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('Valor da parcela'), { target: { value: '9x' } })
    submitSnapshot()
    expectInvalid('Preço', 'Informe um valor numérico válido.')
    expectInvalid('Valor da parcela', 'Informe um valor numérico válido.')
    expect(bodies).toHaveLength(0)
  })

  it('takes shipping and fees of only spaces as not filled: zero', async () => {
    const bodies = renderRecording()
    fireEvent.change(screen.getByLabelText('Frete'), { target: { value: '   ' } })
    fireEvent.change(screen.getByLabelText('Taxas'), { target: { value: '   ' } })
    submitSnapshot()
    await waitFor(() => expect(bodies).toHaveLength(1))
    expect(bodies[0]).toMatchObject({ shipping: 0, fees: 0 })
  })

  it('shows a stored amount with the decimal comma when editing', () => {
    render(withProviders(
      <SnapshotDialog
        itemId={7} options={[]} currency="BRL" open onClose={() => undefined}
        initial={{
          id: 5, purchaseOptionId: null, linkedOptionAvailable: false, seriesKey: 'MANUAL:loja a:CASH',
          merchant: 'Loja A', paymentKind: 'CASH', basePrice: 1234.5, shipping: 15.5, fees: 0,
          nominalCost: 1250, installmentCount: null, installmentAmount: null, observedOn: '2026-03-14',
          offerUrl: null, notes: null, version: 1,
        }}
      />,
    ))
    expect(screen.getByLabelText('Preço')).toHaveValue('1234,50')
    expect(screen.getByLabelText('Frete')).toHaveValue('15,50')
    expect(screen.getByLabelText('Taxas')).toHaveValue('')
  })
})

describe('"Registrar preço atual"', () => {
  const option: PurchaseOption = {
    id: 11, merchant: 'Loja A', kind: 'CASH', basePrice: 100, shipping: 0, fees: 0, nominalCost: 100,
    installmentCount: null, installmentAmount: null, creditCardId: null, creditCardName: null,
    notes: null, version: 1,
  }

  function renderCapture() {
    return render(withProviders(
      <CaptureOptionPriceDialog itemId={7} option={option} currency="BRL" onClose={() => undefined} />,
    ))
  }

  it('says what is wrong with the date and the link, under each', () => {
    renderCapture()
    fireEvent.change(screen.getByLabelText('Data da observação'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('Link da oferta (opcional)'), { target: { value: 'oferta' } })
    submitSnapshot()
    expectInvalid('Data da observação', 'Informe a data da observação.')
    expectInvalid('Link da oferta (opcional)', 'Informe o link completo, começando com https://.')
    expect(screen.getByLabelText('Data da observação')).toHaveFocus()

    fireEvent.change(screen.getByLabelText('Data da observação'), { target: { value: '2026-03-14' } })
    expectValid('Data da observação')
    expectInvalid('Link da oferta (opcional)', 'Informe o link completo, começando com https://.')
  })

  it('reads the date as a Brazilian would and keeps its actions in view', () => {
    renderCapture()
    const form = screen.getByLabelText('Data da observação').closest('form')
    expect(form).toHaveAttribute('lang', 'pt-BR')
    expect(screen.getByRole('button', { name: 'Salvar no histórico' }).closest('.wishlist-form-foot')).not.toBeNull()
  })
})

describe('"Nova opção de compra"', () => {
  function renderOption(onSubmit = vi.fn()) {
    render(withProviders(
      <PurchaseOptionForm currency="USD" busy={false} submitError={null} onSubmit={onSubmit} onCancel={() => undefined} />,
    ))
    return onSubmit
  }

  const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Adicionar opção' }))

  it('marks the merchant and the price where they are, and focuses the first', () => {
    const onSubmit = renderOption()
    submit()
    expectInvalid('Loja / vendedor', 'Informe a loja ou vendedor.')
    expectInvalid('Preço à vista (USD)', 'Informe o preço à vista.')
    expectValid('Frete (USD)')
    expect(screen.getByLabelText('Loja / vendedor')).toHaveFocus()
    expect(onSubmit).not.toHaveBeenCalled()
  })

  it('puts each installment message under its own field', () => {
    renderOption()
    fireEvent.change(screen.getByLabelText('Loja / vendedor'), { target: { value: 'Loja A' } })
    fireEvent.click(screen.getByRole('button', { name: 'Parcelado' }))
    fireEvent.change(screen.getByLabelText('Preço total parcelado (USD)'), { target: { value: '120' } })
    submit()
    expectInvalid('Nº de parcelas', 'Informe o número de parcelas.')
    expectInvalid('Valor da parcela (USD)', 'Informe o valor de cada parcela.')
    expectValid('Preço total parcelado (USD)')
  })

  it('puts a negative shipping under the shipping and the fees stay clean', () => {
    renderOption()
    fireEvent.change(screen.getByLabelText('Loja / vendedor'), { target: { value: 'Loja A' } })
    fireEvent.change(screen.getByLabelText('Preço à vista (USD)'), { target: { value: '10' } })
    fireEvent.change(screen.getByLabelText('Frete (USD)'), { target: { value: '-1' } })
    submit()
    expectInvalid('Frete (USD)', 'Frete e taxas não podem ser negativos.')
    expectValid('Taxas (USD)')
  })

  it('withdraws a message when its field is typed in', () => {
    renderOption()
    submit()
    fireEvent.change(screen.getByLabelText('Preço à vista (USD)'), { target: { value: '10' } })
    expectValid('Preço à vista (USD)')
    expectInvalid('Loja / vendedor', 'Informe a loja ou vendedor.')
  })

  it('keeps its actions in a footer that stays in view, with the server refusal beside them', () => {
    render(withProviders(
      <PurchaseOptionForm
        currency="USD" busy={false} submitError={new Error('Recusado pelo servidor')}
        onSubmit={() => undefined} onCancel={() => undefined}
      />,
    ))
    const foot = screen.getByRole('button', { name: 'Adicionar opção' }).closest('.wishlist-form-foot') as HTMLElement
    expect(within(foot).getByRole('alert')).toBeInTheDocument()
  })
})
