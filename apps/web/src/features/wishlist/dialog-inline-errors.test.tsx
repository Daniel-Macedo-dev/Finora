import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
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
      expect(screen.getByLabelText(label), label).toHaveValue(null)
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
