import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CurrencyCode } from '../../lib/money'
import type { CreditCard } from '../credit-cards/types'
import type { Account } from '../shared/types'
import ExecutePurchaseForm from './ExecutePurchaseDialog'
import type { ExecutePurchaseRequest, PurchaseOption } from './types'

/**
 * Executing a purchase pays from an account or a card, and every amount on the
 * form belongs to the item's currency. The dialog used to print reais for all of
 * them and offered any account or card, whatever its currency. These tests hold
 * the summary and both selects to the currency, and keep the options the server
 * would refuse visible but disabled, with the reason in their text.
 */

const data = vi.hoisted(() => ({
  accounts: [] as unknown[],
  // undefined = the card list has not arrived yet (the query is still loading).
  cards: [] as unknown[] | undefined,
}))

vi.mock('../shared/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../shared/api')>()),
  useAccounts: () => ({ data: data.accounts }),
}))
vi.mock('../credit-cards/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../credit-cards/api')>()),
  useCreditCards: () => ({ data: data.cards }),
}))

const CASH: PurchaseOption = {
  id: 11,
  merchant: 'Loja a vista',
  kind: 'CASH',
  basePrice: 1000,
  shipping: 50,
  fees: 20,
  nominalCost: 1070,
  installmentCount: null,
  installmentAmount: null,
  creditCardId: null,
  creditCardName: null,
  notes: null,
  version: 1,
}

const INSTALLMENT: PurchaseOption = {
  ...CASH,
  id: 12,
  merchant: 'Loja parcelada',
  kind: 'INSTALLMENT',
  nominalCost: 1245,
  installmentCount: 10,
  installmentAmount: 124.5,
}

function accountOf(id: number, name: string, currency: CurrencyCode, balance: number): Account {
  return {
    id,
    name,
    type: 'CHECKING',
    openingBalance: 0,
    currentBalance: balance,
    currency,
    archived: false,
    displayOrder: id,
  }
}

function cardOf(id: number, name: string, currency: CurrencyCode, available: number): CreditCard {
  return {
    id,
    name,
    issuer: null,
    brand: 'VISA',
    lastFourDigits: null,
    currency,
    closingDay: 10,
    dueDay: 17,
    defaultPaymentAccountId: null,
    defaultPaymentAccountName: null,
    archived: false,
    limit: {
      currency,
      creditLimit: available * 2,
      usedLimit: available,
      availableLimit: available,
      utilizationPercent: 50,
    },
    currentCycle: { invoiceId: null, referenceMonth: '2031-03', closingDate: '2031-03-10', dueDate: '2031-03-17' },
    nextDueInvoice: null,
  }
}

function formFor(
  option: PurchaseOption,
  currency: CurrencyCode,
  onSubmit: (request: ExecutePurchaseRequest) => void,
) {
  return (
    <ExecutePurchaseForm
      option={option}
      currency={currency}
      busy={false}
      submitError={null}
      onSubmit={onSubmit}
      onCancel={() => {}}
    />
  )
}

function renderForm(
  option: PurchaseOption,
  currency: CurrencyCode,
  onSubmit: (request: ExecutePurchaseRequest) => void = () => {},
) {
  return render(formFor(option, currency, onSubmit))
}

afterEach(() => {
  cleanup()
  data.accounts = []
  data.cards = []
})

describe('execute purchase — BRL item', () => {
  it('keeps the summary, the account balance and the card limit in reais', () => {
    data.accounts = [accountOf(1, 'Conta BRL', 'BRL', 2500)]
    data.cards = [cardOf(5, 'Cartão BRL', 'BRL', 3000)]

    const cash = renderForm(CASH, 'BRL')
    expect(screen.getByText(/por R\$\s1\.070,00\./)).toBeInTheDocument()
    const account = screen.getByRole('option', { name: /Conta BRL/ })
    expect(account).toHaveTextContent(/saldo R\$\s2\.500,00/)
    expect(account).toBeEnabled()
    cash.unmount()

    renderForm(INSTALLMENT, 'BRL')
    expect(screen.getByText(/10× · total R\$\s1\.245,00\./)).toBeInTheDocument()
    const card = screen.getByRole('option', { name: /Cartão BRL/ })
    expect(card).toHaveTextContent(/limite disponível R\$\s3\.000,00/)
    expect(card).toBeEnabled()
  })

  it('submits the chosen card', () => {
    data.cards = [cardOf(5, 'Cartão BRL', 'BRL', 3000)]
    const onSubmit = vi.fn()
    renderForm(INSTALLMENT, 'BRL', onSubmit)
    fireEvent.change(screen.getByLabelText('Cartão de crédito'), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar compra' }))
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ optionId: 12, creditCardId: 5 }))
  })
})

describe('execute purchase — USD item', () => {
  it('shows the cash total in dollars and never in reais', () => {
    renderForm(CASH, 'USD')
    expect(screen.getByText(/por US\$\s1\.070,00\./)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$')
  })

  it('shows the installment total in dollars and never in reais', () => {
    renderForm(INSTALLMENT, 'USD')
    expect(screen.getByText(/10× · total US\$\s1\.245,00\./)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('R$')
  })

  it('shows a dollar account in dollars, selectable', () => {
    data.accounts = [accountOf(1, 'Conta USD', 'USD', 10)]
    renderForm(CASH, 'USD')
    const option = screen.getByRole('option', { name: /Conta USD/ })
    expect(option).toHaveTextContent(/^Conta USD — saldo US\$\s10,00$/)
    expect(option).not.toHaveTextContent(/conta em/)
    expect(option).toBeEnabled()
  })

  it('keeps a reais account in the list, disabled, with the reason in its text', () => {
    data.accounts = [accountOf(2, 'Conta BRL', 'BRL', 2500)]
    renderForm(CASH, 'USD')
    const option = screen.getByRole('option', { name: /Conta BRL/ })
    expect(option).toHaveTextContent(/saldo R\$\s2\.500,00/)
    expect(option).toHaveTextContent('(conta em BRL; a compra é em USD)')
    expect(option).toHaveTextContent(
      /^Conta BRL — saldo R\$\s2\.500,00 \(conta em BRL; a compra é em USD\)$/,
    )
    expect(option).toBeDisabled()
  })

  it('keeps a card in another currency in the list, disabled, with the reason', () => {
    data.cards = [cardOf(5, 'Cartão Viagem', 'USD', 3749.5), cardOf(6, 'Cartão BRL', 'BRL', 3000)]
    renderForm(INSTALLMENT, 'USD')

    const usdCard = screen.getByRole('option', { name: /Cartão Viagem/ })
    expect(usdCard).toHaveTextContent(/limite disponível US\$\s3\.749,50/)
    expect(usdCard).toBeEnabled()

    const brlCard = screen.getByRole('option', { name: /Cartão BRL/ })
    expect(brlCard).toHaveTextContent(/R\$\s3\.000,00/)
    expect(brlCard).toHaveTextContent('(cartão em BRL; a compra é em USD)')
    expect(brlCard).toBeDisabled()
  })
})

describe('execute purchase — JPY item', () => {
  it('shows the card limit and the total without invented cents', () => {
    data.cards = [cardOf(7, 'Cartão Tóquio', 'JPY', 375000)]
    renderForm(INSTALLMENT, 'JPY')
    expect(screen.getByRole('option', { name: /Cartão Tóquio/ })).toHaveTextContent(
      /limite disponível JP¥\s375\.000$/,
    )
    expect(screen.getByText(/total JP¥\s1\.245\./)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain(',00')
    expect(document.body.textContent).not.toContain('R$')
  })

  it('shows a yen account balance without cents and disables a dollar one', () => {
    data.accounts = [accountOf(1, 'Conta Iene', 'JPY', 80000), accountOf(2, 'Conta USD', 'USD', 10)]
    renderForm(CASH, 'JPY')
    const yen = screen.getByRole('option', { name: /Conta Iene/ })
    expect(yen).toHaveTextContent(/^Conta Iene — saldo JP¥\s80\.000$/)
    expect(yen).toBeEnabled()
    const usd = screen.getByRole('option', { name: /Conta USD/ })
    expect(usd).toHaveTextContent('(conta em USD; a compra é em JPY)')
    expect(usd).toBeDisabled()
  })
})

describe('execute purchase — pre-selected card in another currency', () => {
  const preselected: PurchaseOption = { ...INSTALLMENT, creditCardId: 6, creditCardName: 'Cartão BRL' }

  it('does not stay selected and cannot be submitted', () => {
    data.cards = [cardOf(5, 'Cartão Viagem', 'USD', 3749.5), cardOf(6, 'Cartão BRL', 'BRL', 3000)]
    const onSubmit = vi.fn()
    renderForm(preselected, 'USD', onSubmit)

    expect(screen.getByLabelText('Cartão de crédito')).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar compra' }))

    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Escolha o cartão que receberá a compra parcelada.',
    )
  })

  it('still lets the user pick a card in the item currency', () => {
    data.cards = [cardOf(5, 'Cartão Viagem', 'USD', 3749.5), cardOf(6, 'Cartão BRL', 'BRL', 3000)]
    const onSubmit = vi.fn()
    renderForm(preselected, 'USD', onSubmit)

    fireEvent.change(screen.getByLabelText('Cartão de crédito'), { target: { value: '5' } })
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar compra' }))

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ creditCardId: 5 }))
  })

  it('keeps a pre-selected card that is in the item currency', () => {
    data.cards = [cardOf(5, 'Cartão Viagem', 'USD', 3749.5), cardOf(6, 'Cartão BRL', 'BRL', 3000)]
    const onSubmit = vi.fn()
    renderForm({ ...INSTALLMENT, creditCardId: 5, creditCardName: 'Cartão Viagem' }, 'USD', onSubmit)

    expect(screen.getByLabelText('Cartão de crédito')).toHaveValue('5')
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar compra' }))
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ creditCardId: 5 }))
  })
})

describe('execute purchase — pre-selected card when the card list arrives after mount', () => {
  const CHOOSE_CARD = 'Escolha o cartão que receberá a compra parcelada.'

  it('keeps the pre-selection while the cards are still loading', () => {
    data.cards = undefined
    const onSubmit = vi.fn()
    renderForm({ ...INSTALLMENT, creditCardId: 5, creditCardName: 'Cartão Viagem' }, 'USD', onSubmit)

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar compra' }))

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ creditCardId: 5 }))
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('keeps a pre-selected card in the item currency once the cards load', () => {
    data.cards = undefined
    const onSubmit = vi.fn()
    const option = { ...INSTALLMENT, creditCardId: 5, creditCardName: 'Cartão Viagem' }
    const view = renderForm(option, 'USD', onSubmit)

    data.cards = [cardOf(5, 'Cartão Viagem', 'USD', 3749.5), cardOf(6, 'Cartão BRL', 'BRL', 3000)]
    view.rerender(formFor(option, 'USD', onSubmit))

    expect(screen.getByLabelText('Cartão de crédito')).toHaveValue('5')
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar compra' }))
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ creditCardId: 5 }))
  })

  it('clears a pre-selected card in another currency once the cards load', () => {
    data.cards = undefined
    const onSubmit = vi.fn()
    const option = { ...INSTALLMENT, creditCardId: 6, creditCardName: 'Cartão BRL' }
    const view = renderForm(option, 'USD', onSubmit)

    data.cards = [cardOf(5, 'Cartão Viagem', 'USD', 3749.5), cardOf(6, 'Cartão BRL', 'BRL', 3000)]
    view.rerender(formFor(option, 'USD', onSubmit))

    expect(screen.getByLabelText('Cartão de crédito')).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar compra' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(CHOOSE_CARD)
  })

  it('clears a pre-selected archived card once the cards load', () => {
    data.cards = undefined
    const onSubmit = vi.fn()
    const option = { ...INSTALLMENT, creditCardId: 6, creditCardName: 'Cartão Arquivado' }
    const view = renderForm(option, 'USD', onSubmit)

    data.cards = [
      cardOf(5, 'Cartão Viagem', 'USD', 3749.5),
      { ...cardOf(6, 'Cartão Arquivado', 'USD', 3000), archived: true },
    ]
    view.rerender(formFor(option, 'USD', onSubmit))

    expect(screen.getByLabelText('Cartão de crédito')).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: 'Confirmar compra' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(CHOOSE_CARD)
  })

  it('clears a pre-selected archived card when the cards are already loaded at mount', () => {
    data.cards = [{ ...cardOf(6, 'Cartão Arquivado', 'USD', 3000), archived: true }]
    const onSubmit = vi.fn()
    renderForm({ ...INSTALLMENT, creditCardId: 6, creditCardName: 'Cartão Arquivado' }, 'USD', onSubmit)

    fireEvent.click(screen.getByRole('button', { name: 'Confirmar compra' }))
    expect(onSubmit).not.toHaveBeenCalled()
    expect(screen.getByRole('alert')).toHaveTextContent(CHOOSE_CARD)
  })
})
