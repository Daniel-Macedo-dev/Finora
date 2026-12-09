import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { todayIso } from '../../lib/month'
import { installApi, rate, renderPage } from './fakeApi'

/**
 * Behaviour of the "Câmbio" screen against a fake API that keeps its own state.
 * Synthetic data only; dates are fixed past days because nothing here depends on
 * what "today" is, except the one assertion that reads it.
 */

const USD_ROW = rate({ id: 1, rateDate: '2026-12-05', rate: '5.4321000000' })
const EUR_ROW = rate({
  id: 2,
  from: 'EUR',
  rateDate: '2026-12-07',
  rate: '6.1234500000',
  source: 'CSV_IMPORT',
})
const JPY_ROW = rate({ id: 3, from: 'JPY', rateDate: '2026-11-30', rate: '0.0356000000' })

const USD_LABEL = 'USD → BRL de 05/12/2026'

afterEach(() => {
  vi.unstubAllGlobals()
})

function rowOf(name: string): HTMLElement {
  const row = screen.getByRole('button', { name }).closest('tr')
  if (!row) throw new Error(`sem linha para ${name}`)
  return row
}

async function openCreateForm(user = userEvent.setup()) {
  await user.click(await screen.findByRole('button', { name: 'Nova cotação' }))
  return screen.findByRole('dialog', { name: 'Nova cotação' })
}

async function fillForm(
  dialog: HTMLElement,
  values: { from?: string; to?: string; date?: string; rate?: string },
) {
  const user = userEvent.setup()
  if (values.from) {
    await user.selectOptions(within(dialog).getByLabelText('Moeda de origem'), values.from)
  }
  if (values.to) {
    await user.selectOptions(within(dialog).getByLabelText('Moeda de destino'), values.to)
  }
  if (values.date) {
    fireEvent.change(within(dialog).getByLabelText('Data da cotação'), {
      target: { value: values.date },
    })
  }
  if (values.rate !== undefined) {
    const field = within(dialog).getByLabelText('Taxa')
    await user.clear(field)
    await user.type(field, values.rate)
  }
}

describe('lista de cotações', () => {
  it('mostra as cotações da mais recente para a mais antiga, com o par, a data e a taxa', async () => {
    installApi([USD_ROW, JPY_ROW, EUR_ROW])
    renderPage()

    expect(await screen.findByRole('heading', { level: 1, name: 'Câmbio' })).toBeInTheDocument()
    const rows = (await screen.findAllByRole('row')).slice(1)
    expect(rows).toHaveLength(3)
    expect(rows[0]).toHaveTextContent('EUR')
    expect(rows[1]).toHaveTextContent('USD')
    expect(rows[2]).toHaveTextContent('JPY')

    const usd = rowOf(`Editar cotação ${USD_LABEL}`)
    expect(usd).toHaveTextContent('05/12/2026')
    expect(usd).toHaveTextContent('1 USD = 5,4321 BRL')
    expect(usd).toHaveTextContent('Manual')
    expect(rowOf('Editar cotação EUR → BRL de 07/12/2026')).toHaveTextContent('Importada (CSV)')
  })

  it('mostra a taxa com todas as casas que o servidor guardou, sem passar por número', async () => {
    installApi([rate({ id: 9, from: 'JPY', rate: '0.0067890123' })])
    renderPage()

    expect(await screen.findByText('1 JPY = 0,0067890123 BRL')).toBeInTheDocument()
  })

  it('mostra o carregamento antes da primeira resposta', async () => {
    installApi([USD_ROW])
    renderPage()

    expect(screen.getByText('Carregando…')).toBeInTheDocument()
    expect(await screen.findByRole('table')).toBeInTheDocument()
  })

  it('convida a registrar a primeira cotação quando o razão está vazio', async () => {
    installApi([])
    renderPage()

    expect(
      await screen.findByRole('heading', { name: 'Nenhuma cotação registrada' }),
    ).toBeInTheDocument()
    expect(screen.getByText(/1 USD vale 5,43 BRL/)).toBeInTheDocument()
    // The invitation owns both actions: the header does not repeat them.
    expect(screen.getAllByRole('button', { name: 'Nova cotação' })).toHaveLength(1)
    expect(screen.getAllByRole('button', { name: 'Importar CSV' })).toHaveLength(1)
  })

  it('diz o que houve e deixa tentar de novo quando a lista falha', async () => {
    const api = installApi([USD_ROW])
    api.failList = { status: 500, detail: 'Falha no servidor.' }
    renderPage()

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Falha no servidor.')

    api.failList = null
    await userEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }))
    expect(await screen.findByRole('table')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('pagina a lista pedindo a página seguinte ao servidor', async () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      rate({ id: index + 1, rateDate: `2026-11-${String(index + 1).padStart(2, '0')}` }),
    )
    const api = installApi(many)
    renderPage()

    expect(await screen.findByText('Página 1 de 2')).toBeInTheDocument()
    expect((await screen.findAllByRole('row')).slice(1)).toHaveLength(20)

    await userEvent.click(screen.getByRole('button', { name: 'Próxima' }))
    expect(await screen.findByText('Página 2 de 2')).toBeInTheDocument()
    expect(api.callsTo('GET', '/exchange-rates').at(-1)?.query.get('page')).toBe('1')
    expect((await screen.findAllByRole('row')).slice(1)).toHaveLength(5)
  })

  it('não mostra paginação para uma página só', async () => {
    installApi([USD_ROW])
    renderPage()

    await screen.findByRole('table')
    expect(screen.queryByRole('navigation', { name: 'Paginação' })).not.toBeInTheDocument()
  })
})

describe('filtros', () => {
  it('filtra por moeda de origem e de destino no servidor e permite limpar', async () => {
    const api = installApi([USD_ROW, EUR_ROW, JPY_ROW])
    renderPage()
    await screen.findByRole('table')
    const user = userEvent.setup()

    await user.selectOptions(screen.getByLabelText('Filtrar por moeda de origem'), 'USD')
    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(1))
    expect(api.callsTo('GET', '/exchange-rates').at(-1)?.query.get('from')).toBe('USD')

    await user.selectOptions(screen.getByLabelText('Filtrar por moeda de destino'), 'EUR')
    expect(
      await screen.findByRole('heading', { name: 'Nenhuma cotação encontrada' }),
    ).toBeInTheDocument()
    expect(api.callsTo('GET', '/exchange-rates').at(-1)?.query.get('to')).toBe('EUR')

    await user.click(screen.getAllByRole('button', { name: 'Limpar filtros' })[0])
    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(3))
  })

  it('filtra por intervalo de datas e volta à primeira página', async () => {
    const api = installApi([USD_ROW, EUR_ROW, JPY_ROW])
    renderPage()
    await screen.findByRole('table')

    fireEvent.change(screen.getByLabelText('Data inicial'), { target: { value: '2026-12-01' } })
    fireEvent.change(screen.getByLabelText('Data final'), { target: { value: '2026-12-06' } })

    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(1))
    const last = api.callsTo('GET', '/exchange-rates').at(-1)
    expect(last?.query.get('dateFrom')).toBe('2026-12-01')
    expect(last?.query.get('dateTo')).toBe('2026-12-06')
    expect(last?.query.get('page')).toBe('0')
  })
})

describe('registrar cotação', () => {
  it('envia o par, a data e a taxa como texto e mostra a nova linha', async () => {
    const api = installApi([])
    renderPage()
    const dialog = await openCreateForm()

    await fillForm(dialog, { from: 'USD', to: 'BRL', date: '2026-12-05', rate: '5,4321' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar cotação' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const post = api.callsTo('POST', '/exchange-rates')
    expect(post).toHaveLength(1)
    expect(post[0].body).toEqual({
      from: 'USD',
      to: 'BRL',
      rateDate: '2026-12-05',
      rate: '5.4321',
    })
    expect(typeof post[0].body?.rate).toBe('string')
    expect(await screen.findByText('1 USD = 5,4321 BRL')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Cotação USD → BRL de 05/12/2026 registrada.')
  })

  it('deixa a data escolher no máximo o dia de hoje do usuário', async () => {
    installApi([])
    renderPage()
    const dialog = await openCreateForm()

    expect(within(dialog).getByLabelText('Data da cotação')).toHaveAttribute('max', todayIso())
  })

  it('explica o que a taxa significa, com o par escolhido', async () => {
    installApi([])
    renderPage()
    const dialog = await openCreateForm()

    await fillForm(dialog, { from: 'EUR', to: 'BRL' })
    expect(within(dialog).getByText(/1 EUR vale a taxa em BRL/)).toBeInTheDocument()
  })

  it('só aponta o campo vazio depois de o usuário tentar salvar e não envia nada', async () => {
    const api = installApi([])
    renderPage()
    const dialog = await openCreateForm()

    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar cotação' }))

    expect(within(dialog).getByLabelText('Moeda de origem')).toHaveAccessibleDescription(
      /Escolha a moeda de origem/,
    )
    expect(within(dialog).getByLabelText('Moeda de destino')).toHaveAccessibleDescription(
      /Escolha a moeda de destino/,
    )
    expect(within(dialog).getByLabelText('Data da cotação')).toHaveAccessibleDescription(
      /Informe a data/,
    )
    expect(within(dialog).getByLabelText('Taxa')).toHaveAccessibleDescription(/Informe a taxa/)
    expect(api.callsTo('POST', '/exchange-rates')).toHaveLength(0)
  })

  it('recusa uma taxa que não é um decimal sem chamar o servidor', async () => {
    const api = installApi([])
    renderPage()
    const dialog = await openCreateForm()

    await fillForm(dialog, { from: 'USD', to: 'BRL', date: '2026-12-05', rate: 'abc' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar cotação' }))

    expect(within(dialog).getByLabelText('Taxa')).toHaveAccessibleDescription(/número com vírgula/)
    expect(api.callsTo('POST', '/exchange-rates')).toHaveLength(0)
  })

  it('repassa ao servidor uma taxa com casas demais, sem arredondar', async () => {
    const api = installApi([])
    api.failNext = { status: 422, code: 'EXCHANGE_RATE_INVALID' }
    renderPage()
    const dialog = await openCreateForm()

    await fillForm(dialog, { from: 'USD', to: 'BRL', date: '2026-12-05', rate: '5,43210000009' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar cotação' }))

    expect(api.callsTo('POST', '/exchange-rates')[0].body?.rate).toBe('5.43210000009')
    expect(await within(dialog).findByLabelText('Taxa')).toHaveAccessibleDescription(
      /maior que zero, com até 10 casas/,
    )
  })

  it.each([
    ['EXCHANGE_RATE_SAME_CURRENCY', 'Moeda de destino', /diferente da moeda de origem/],
    ['EXCHANGE_RATE_FUTURE_DATE', 'Data da cotação', /não pode ser futura/],
    ['EXCHANGE_RATE_DUPLICATE', 'Data da cotação', /já tem uma cotação para este par nesta data/],
    ['EXCHANGE_RATE_INVALID', 'Taxa', /maior que zero/],
  ])('mostra %s junto do campo %s, mantém o diálogo e o que foi digitado', async (code, label, text) => {
    const api = installApi([])
    api.failNext = { status: 422, code, detail: 'Mensagem em inglês do servidor.' }
    renderPage()
    const dialog = await openCreateForm()

    await fillForm(dialog, { from: 'USD', to: 'BRL', date: '2026-12-05', rate: '5,4321' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar cotação' }))

    const field = await within(dialog).findByLabelText(label)
    await waitFor(() => expect(field).toHaveAccessibleDescription(text))
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByRole('dialog', { name: 'Nova cotação' })).toBeInTheDocument()
    expect(within(dialog).getByLabelText('Taxa')).toHaveValue('5,4321')
    expect(within(dialog).queryByText('Mensagem em inglês do servidor.')).not.toBeInTheDocument()
  })

  it('tira o erro do servidor do campo assim que o usuário o corrige', async () => {
    const api = installApi([])
    api.failNext = { status: 422, code: 'EXCHANGE_RATE_FUTURE_DATE' }
    renderPage()
    const dialog = await openCreateForm()

    await fillForm(dialog, { from: 'USD', to: 'BRL', date: '2099-01-01', rate: '5,4321' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar cotação' }))
    const date = await within(dialog).findByLabelText('Data da cotação')
    await waitFor(() => expect(date).toHaveAccessibleDescription(/futura/))

    fireEvent.change(date, { target: { value: '2026-12-05' } })
    expect(date).not.toHaveAccessibleDescription(/futura/)
    expect(date).not.toHaveAttribute('aria-invalid', 'true')
  })

  it('mostra uma moeda não suportada como erro do formulário, não de um campo', async () => {
    const api = installApi([])
    api.failNext = { status: 422, code: 'CURRENCY_UNSUPPORTED' }
    renderPage()
    const dialog = await openCreateForm()

    await fillForm(dialog, { from: 'USD', to: 'BRL', date: '2026-12-05', rate: '5,4321' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar cotação' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/moeda/i)
  })

  it('mostra a frase do servidor para um erro que não conhece', async () => {
    const api = installApi([])
    api.failNext = { status: 500, detail: 'Falha no servidor.' }
    renderPage()
    const dialog = await openCreateForm()

    await fillForm(dialog, { from: 'USD', to: 'BRL', date: '2026-12-05', rate: '5,4321' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar cotação' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Falha no servidor.')
  })

  it('envia uma vez só mesmo com cliques repetidos e trava o botão enquanto espera', async () => {
    const api = installApi([])
    const release = api.hold()
    renderPage()
    const dialog = await openCreateForm()

    await fillForm(dialog, { from: 'USD', to: 'BRL', date: '2026-12-05', rate: '5,4321' })
    const submit = within(dialog).getByRole('button', { name: 'Registrar cotação' })
    await userEvent.click(submit)

    const busy = await within(dialog).findByRole('button', { name: 'Salvando…' })
    expect(busy).toBeDisabled()
    fireEvent.submit(dialog.querySelector('form')!)
    expect(api.callsTo('POST', '/exchange-rates')).toHaveLength(1)

    release()
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.callsTo('POST', '/exchange-rates')).toHaveLength(1)
  })

  it('envia com Enter dentro do campo da taxa', async () => {
    const api = installApi([])
    renderPage()
    const dialog = await openCreateForm()

    await fillForm(dialog, { from: 'USD', to: 'BRL', date: '2026-12-05', rate: '5,4321' })
    await userEvent.type(within(dialog).getByLabelText('Taxa'), '{Enter}')

    await waitFor(() => expect(api.callsTo('POST', '/exchange-rates')).toHaveLength(1))
  })

  it('cancelar fecha o diálogo sem enviar nada', async () => {
    const api = installApi([])
    renderPage()
    const dialog = await openCreateForm()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.callsTo('POST', '/exchange-rates')).toHaveLength(0)
  })
})

describe('editar a taxa', () => {
  async function openEdit() {
    renderPage()
    await userEvent.click(
      await screen.findByRole('button', { name: `Editar cotação ${USD_LABEL}` }),
    )
    return screen.findByRole('dialog', { name: 'Editar cotação' })
  }

  it('mostra o par e a data como leitura e só deixa mudar a taxa', async () => {
    installApi([{ ...USD_ROW, version: 3 }])
    const dialog = await openEdit()

    expect(within(dialog).getByText('USD → BRL')).toBeInTheDocument()
    expect(within(dialog).getByText('05/12/2026')).toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Moeda de origem')).not.toBeInTheDocument()
    expect(within(dialog).queryByLabelText('Data da cotação')).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('Taxa')).toHaveValue('5,4321')
  })

  it('envia a nova taxa com a versão que viu e atualiza a linha', async () => {
    const api = installApi([{ ...USD_ROW, version: 3 }])
    const dialog = await openEdit()

    const field = within(dialog).getByLabelText('Taxa')
    await userEvent.clear(field)
    await userEvent.type(field, '5,5')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar alteração' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const put = api.callsTo('PUT', '/exchange-rates/1')
    expect(put).toHaveLength(1)
    expect(put[0].body).toEqual({ rate: '5.5', version: 3 })
    expect(await screen.findByText('1 USD = 5,50 BRL')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Cotação USD → BRL de 05/12/2026 atualizada.')
  })

  it('diz que a cotação está desatualizada num conflito de versão e recarrega a pedido', async () => {
    const api = installApi([{ ...USD_ROW, version: 3 }])
    const dialog = await openEdit()
    // Someone else saves first: the version the dialog holds is now stale.
    api.rates[0].version = 4
    api.rates[0].rate = '5.9000000000'

    const field = within(dialog).getByLabelText('Taxa')
    await userEvent.clear(field)
    await userEvent.type(field, '5,5')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar alteração' }))

    const alert = await within(dialog).findByRole('alert')
    expect(alert).toHaveTextContent(/desatualizada/)
    expect(alert).toHaveTextContent(/Recarregue/)
    expect(screen.getByRole('dialog', { name: 'Editar cotação' })).toBeInTheDocument()

    const before = api.callsTo('GET', '/exchange-rates').length
    await userEvent.click(within(dialog).getByRole('button', { name: 'Recarregar cotações' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() =>
      expect(api.callsTo('GET', '/exchange-rates').length).toBeGreaterThan(before),
    )
    expect(await screen.findByText('1 USD = 5,90 BRL')).toBeInTheDocument()
  })

  it('avisa que a cotação não existe mais quando outra pessoa a excluiu', async () => {
    const api = installApi([USD_ROW])
    const dialog = await openEdit()
    api.rates.splice(0, 1)

    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar alteração' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/não existe mais/)
    expect(within(dialog).getByRole('button', { name: 'Recarregar cotações' })).toBeInTheDocument()
  })

  it('mostra o erro da taxa junto do campo', async () => {
    const api = installApi([USD_ROW])
    api.failNext = { status: 422, code: 'EXCHANGE_RATE_INVALID' }
    const dialog = await openEdit()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Salvar alteração' }))

    expect(await within(dialog).findByLabelText('Taxa')).toHaveAccessibleDescription(/maior que zero/)
  })
})

describe('excluir cotação', () => {
  async function askToDelete() {
    await userEvent.click(await screen.findByRole('button', { name: `Excluir cotação ${USD_LABEL}` }))
    return screen.findByRole('dialog', { name: 'Excluir cotação' })
  }

  it('pede confirmação, nomeia a cotação e só apaga depois do sim', async () => {
    const api = installApi([USD_ROW, EUR_ROW])
    renderPage()
    const dialog = await askToDelete()

    expect(dialog).toHaveTextContent('USD → BRL')
    expect(dialog).toHaveTextContent('05/12/2026')
    expect(api.callsTo('DELETE', '/exchange-rates/1')).toHaveLength(0)

    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.callsTo('DELETE', '/exchange-rates/1')).toHaveLength(1)
    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(1))
    expect(screen.getByRole('status')).toHaveTextContent('Cotação USD → BRL de 05/12/2026 excluída.')
  })

  it('leva o foco ao título da lista quando a linha some', async () => {
    installApi([USD_ROW, EUR_ROW])
    renderPage()
    const dialog = await askToDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Cotações registradas' })).toHaveFocus(),
    )
  })

  it('cancelar não apaga nada', async () => {
    const api = installApi([USD_ROW])
    renderPage()
    const dialog = await askToDelete()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.callsTo('DELETE', '/exchange-rates/1')).toHaveLength(0)
    expect(screen.getAllByRole('row').slice(1)).toHaveLength(1)
  })

  it('mantém o diálogo e diz o motivo quando o servidor recusa', async () => {
    const api = installApi([USD_ROW])
    api.failNext = { status: 500, detail: 'Falha no servidor.' }
    renderPage()
    const dialog = await askToDelete()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Falha no servidor.')
    expect(screen.getByRole('dialog', { name: 'Excluir cotação' })).toBeInTheDocument()
    expect(screen.getAllByRole('row').slice(1)).toHaveLength(1)
  })

  it('não repete o aviso antigo quando o diálogo é reaberto', async () => {
    const api = installApi([USD_ROW])
    api.failNext = { status: 500, detail: 'Falha no servidor.' }
    renderPage()
    const dialog = await askToDelete()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))
    await within(dialog).findByRole('alert')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    const reopened = await askToDelete()
    expect(within(reopened).queryByRole('alert')).not.toBeInTheDocument()
  })

  it('volta uma página quando a última linha da página some', async () => {
    const many = Array.from({ length: 21 }, (_, index) =>
      rate({ id: index + 1, rateDate: `2026-11-${String(index + 1).padStart(2, '0')}` }),
    )
    installApi(many)
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Próxima' }))
    expect(await screen.findByText('Página 2 de 2')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: /^Excluir cotação/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Excluir cotação' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(20))
    expect(screen.queryByRole('heading', { name: 'Nenhuma cotação encontrada' })).not.toBeInTheDocument()
  })
})
