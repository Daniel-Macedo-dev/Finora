import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { installApi, rate, renderPage } from './fakeApi'

/**
 * Behaviour of the "Câmbio" screen against a fake API that keeps its own state.
 * Synthetic data only; dates are fixed past days because nothing here depends on
 * what "today" is, except the one test that fixes it.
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
const EUR_LABEL = 'EUR → BRL de 07/12/2026'

afterEach(() => {
  vi.unstubAllGlobals()
})

/** The row's one button: the actions of a quote live behind it. */
function triggerName(label: string): string {
  return `Ações da cotação ${label}`
}

function rowOf(label: string): HTMLElement {
  const row = screen.getByRole('button', { name: triggerName(label) }).closest('tr')
  if (!row) throw new Error(`sem linha para ${label}`)
  return row
}

async function openRowMenu(label: string) {
  await userEvent.click(await screen.findByRole('button', { name: triggerName(label) }))
  return screen.findByRole('menu', { name: triggerName(label) })
}

async function chooseFromMenu(label: string, item: 'Editar' | 'Excluir') {
  const menu = await openRowMenu(label)
  await userEvent.click(within(menu).getByRole('menuitem', { name: item }))
}

/** The ledger table only: the latest-rate header repeats some of its figures. */
async function ledger() {
  return within(await screen.findByRole('table'))
}

async function openCreateForm(user = userEvent.setup()) {
  await user.click(await screen.findByRole('button', { name: 'Nova cotação' }))
  return screen.findByRole('dialog', { name: 'Nova cotação' })
}

/** An ISO day as the person types it into a date field. */
const ptDate = (iso: string) => iso.split('-').reverse().join('/')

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
      target: { value: ptDate(values.date) },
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

    const usd = rowOf(USD_LABEL)
    expect(usd).toHaveTextContent('05/12/2026')
    expect(usd).toHaveTextContent('5,4321')
    expect(rowOf(EUR_LABEL)).toHaveTextContent('Importada (CSV)')
  })

  it('mostra a taxa sozinha, sem repetir o par, com quatro casas fixas', async () => {
    installApi([
      rate({ id: 1, rate: '5.4300000000' }),
      rate({ id: 2, from: 'EUR', rateDate: '2026-12-04', rate: '6.0000000000' }),
    ])
    renderPage()

    const table = await ledger()
    const cells = table.getAllByRole('cell').filter((cell) => cell.classList.contains('num'))
    expect(cells.map((cell) => cell.textContent)).toEqual(['5,4300', '6,0000'])
    expect(table.queryByText(/1 USD =/)).not.toBeInTheDocument()
  })

  it('mostra a taxa com todas as casas que o servidor guardou, sem passar por número', async () => {
    installApi([rate({ id: 9, from: 'JPY', rate: '0.0067890123' })])
    renderPage()

    expect(await (await ledger()).findByText('0,0067890123')).toBeInTheDocument()
  })

  it('marca só a cotação importada: a digitada à mão não leva marca', async () => {
    installApi([USD_ROW, EUR_ROW])
    renderPage()
    await screen.findByRole('table')

    expect(screen.queryByText('Manual')).not.toBeInTheDocument()
    expect(screen.getAllByText('Importada (CSV)')).toHaveLength(1)
    expect(rowOf(USD_LABEL)).not.toHaveTextContent('Importada')
  })

  it('dá a cada linha de dados rótulos programáticos para par, data e taxa', async () => {
    installApi([USD_ROW])
    renderPage()

    const table = await ledger()
    expect(table.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Par',
      'Data',
      'Taxa',
      'Ações',
    ])
    const [row] = table.getAllByRole('row').slice(1)
    expect(Array.from(row.querySelectorAll('td[data-label]')).map((cell) => cell.getAttribute('data-label'))).toEqual([
      'Par',
      'Data',
      'Taxa',
    ])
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

describe('cotações mais recentes', () => {
  function latestItems() {
    const section = screen.getByRole('region', { name: 'Cotações mais recentes' })
    return within(section).getAllByRole('listitem')
  }

  /** The column has its own request: wait for its items, not for the table. */
  async function findLatest() {
    const section = await screen.findByRole('region', { name: 'Cotações mais recentes' })
    return within(section).findAllByRole('listitem')
  }

  it('mostra a cotação de data mais nova de cada par, com o par, a taxa e a data', async () => {
    installApi([
      USD_ROW,
      rate({ id: 4, rateDate: '2026-12-09', rate: '5.5000000000' }),
      rate({ id: 5, rateDate: '2026-11-20', rate: '5.1000000000' }),
      EUR_ROW,
    ])
    renderPage()
    await screen.findByRole('table')

    const items = await findLatest()
    expect(items).toHaveLength(2)
    expect(items[0]).toHaveTextContent('USD → BRL')
    expect(items[0]).toHaveTextContent('5,5000')
    expect(items[0]).toHaveTextContent('de 09/12')
    expect(items[0]).not.toHaveTextContent('5,4321')
    expect(items[1]).toHaveTextContent('EUR → BRL')
    expect(items[1]).toHaveTextContent('6,12345')
    expect(items[1]).toHaveTextContent('de 07/12')
  })

  it.each([
    [0, 'de 05/12 · hoje'],
    [1, 'de 05/12 · há 1 dia'],
    [2, 'de 05/12 · há 2 dias'],
  ])('diz a data e a idade de uma cotação em dia (%i)', async (ageDays, line) => {
    installApi([rate({ id: 1, ageDays, freshness: 'FRESH' })])
    renderPage()
    await screen.findByRole('table')

    const [item] = await findLatest()
    expect(within(item).getByText(line)).toBeInTheDocument()
    expect(within(item).queryByRole('button')).not.toBeInTheDocument()
  })

  it('diz em palavras que uma cotação é antiga e oferece atualizar o par', async () => {
    installApi([rate({ id: 1, from: 'EUR', ageDays: 9, freshness: 'STALE' })])
    renderPage()
    await screen.findByRole('table')

    const [item] = await findLatest()
    expect(within(item).getByText('Cotação antiga · há 9 dias')).toBeInTheDocument()
    expect(within(item).getByRole('button', { name: 'Atualizar EUR → BRL' })).toHaveTextContent(
      'Atualizar',
    )
  })

  it('diz em palavras que uma cotação muito antiga deixa as análises sem veredito', async () => {
    installApi([rate({ id: 1, from: 'GBP', ageDays: 40, freshness: 'WITHHELD' })])
    renderPage()
    await screen.findByRole('table')

    const [item] = await findLatest()
    expect(
      within(item).getByText(
        'há 40 dias · ainda converte, mas análises e orçamentos ficam sem veredito',
      ),
    ).toBeInTheDocument()
    expect(within(item).getByRole('button', { name: 'Atualizar GBP → BRL' })).toBeInTheDocument()
  })

  it('Atualizar abre "Nova cotação" com o par preenchido e devolve o foco ao fechar', async () => {
    installApi([rate({ id: 1, from: 'EUR', ageDays: 9, freshness: 'STALE' })])
    renderPage()
    const update = await screen.findByRole('button', { name: 'Atualizar EUR → BRL' })

    await userEvent.click(update)

    const dialog = await screen.findByRole('dialog', { name: 'Nova cotação' })
    expect(within(dialog).getByLabelText('Moeda de origem')).toHaveValue('EUR')
    expect(within(dialog).getByLabelText('Moeda de destino')).toHaveValue('BRL')
    expect(within(dialog).getByLabelText('Taxa')).toHaveValue('')

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    expect(update).toHaveFocus()
  })

  it('depois de atualizar o par, o botão some e o foco vai ao título da coluna', async () => {
    installApi([
      rate({ id: 1, from: 'EUR', rateDate: '2026-11-20', ageDays: 15, freshness: 'STALE' }),
    ])
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Atualizar EUR → BRL' }))
    const dialog = await screen.findByRole('dialog', { name: 'Nova cotação' })

    await fillForm(dialog, { date: '2026-12-05', rate: '6,2' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar cotação' }))

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Cotações mais recentes' })).toHaveFocus(),
    )
    expect(screen.queryByRole('button', { name: 'Atualizar EUR → BRL' })).not.toBeInTheDocument()
    expect(latestItems()[0]).toHaveTextContent('6,2000')
  })

  it('vem antes do histórico no documento, para o Tab chegar nela primeiro', async () => {
    installApi([rate({ id: 1, ageDays: 9, freshness: 'STALE' })])
    renderPage()
    await screen.findByRole('table')

    const update = screen.getByRole('button', { name: 'Atualizar USD → BRL' })
    const firstFilter = screen.getByLabelText('Filtrar por moeda de origem')
    expect(update.compareDocumentPosition(firstFilter)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })

  it('pede as 100 cotações mais novas, sem filtro, e não mostra aviso quando lê todas', async () => {
    const api = installApi([USD_ROW])
    renderPage()
    await screen.findByRole('table')

    const sizes = api.callsTo('GET', '/exchange-rates').map((call) => call.query.toString())
    expect(sizes).toContain('size=100')
    expect(screen.queryByText('Pares das 100 cotações mais novas')).not.toBeInTheDocument()
  })

  it('avisa quando há mais de 100 cotações e um par antigo pode faltar', async () => {
    installApi(
      Array.from({ length: 101 }, (_, index) =>
        rate({ id: index + 1, rateDate: `2026-${String((index % 9) + 1).padStart(2, '0')}-01` }),
      ),
    )
    renderPage()

    expect(await screen.findByText('Pares das 100 cotações mais novas')).toBeInTheDocument()
  })

  it('quando só ela falha, diz o motivo e deixa tentar de novo, com o histórico na tela', async () => {
    const api = installApi([USD_ROW])
    api.failLatest = { status: 500 }
    renderPage()
    await screen.findByRole('table')

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Não foi possível carregar as cotações mais recentes.')

    api.failLatest = null
    await userEvent.click(within(alert).getByRole('button', { name: 'Tentar novamente' }))
    await waitFor(() => expect(latestItems()).toHaveLength(1))
  })

  it('desenha a linha de tendência só com pontos suficientes, e escondida de leitores de tela', async () => {
    installApi([
      rate({ id: 11, rateDate: '2026-12-01', rate: '5.1000000000' }),
      rate({ id: 12, rateDate: '2026-12-02', rate: '5.3000000000' }),
      rate({ id: 13, rateDate: '2026-12-03', rate: '5.2000000000' }),
      EUR_ROW,
    ])
    renderPage()
    await screen.findByRole('table')

    // EUR has the newest date, so its pair leads; it has a single point.
    const [eur, usd] = await findLatest()
    const line = usd.querySelector('svg')
    expect(line).not.toBeNull()
    expect(line).toHaveAttribute('aria-hidden', 'true')
    expect(eur.querySelector('svg')).toBeNull()
  })

  it('diz sob a linha de tendência a primeira e a última data; com menos de três pontos não há linha', async () => {
    installApi([
      rate({ id: 11, rateDate: '2026-11-28', rate: '5.1000000000' }),
      rate({ id: 12, rateDate: '2026-12-02', rate: '5.3000000000' }),
      rate({ id: 13, rateDate: '2026-12-03', rate: '5.2000000000' }),
      rate({ id: 21, from: 'EUR', rateDate: '2026-12-04' }),
      rate({ id: 22, from: 'EUR', rateDate: '2026-12-07' }),
    ])
    renderPage()
    await screen.findByRole('table')

    const [eur, usd] = await findLatest()
    expect(within(usd).getByText('28/11/2026')).toBeInTheDocument()
    expect(within(usd).getByText('03/12/2026')).toBeInTheDocument()
    expect(eur.querySelector('svg')).toBeNull()
    expect(eur).not.toHaveTextContent('04/12/2026')
  })

  it('continua com todos os pares quando um filtro de par estreita a lista', async () => {
    installApi([USD_ROW, EUR_ROW])
    renderPage()
    await screen.findByRole('table')

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por moeda de origem'), 'EUR')

    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(1))
    expect(await findLatest()).toHaveLength(2)
  })

  it('continua quando o filtro não encontra nada', async () => {
    installApi([USD_ROW, EUR_ROW])
    renderPage()
    await screen.findByRole('table')

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por moeda de origem'), 'JPY')

    await screen.findByRole('heading', { name: 'Nenhuma cotação encontrada' })
    expect(await findLatest()).toHaveLength(2)
  })

  it('continua com os mesmos pares quando há janela de datas', async () => {
    installApi([USD_ROW, EUR_ROW])
    renderPage()
    await screen.findByRole('table')

    fireEvent.change(screen.getByLabelText('Data final'), { target: { value: '06/12/2026' } })

    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(1))
    expect(await findLatest()).toHaveLength(2)
  })

  it('continua com a cotação mais nova na segunda página da lista', async () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      rate({
        id: index + 1,
        rateDate: `2026-11-${String(index + 1).padStart(2, '0')}`,
        rate: `${index + 1}.0000000000`,
      }),
    )
    installApi(many)
    renderPage()
    expect((await findLatest())[0]).toHaveTextContent('25,0000')

    await userEvent.click(await screen.findByRole('button', { name: 'Próxima' }))
    await screen.findByText('Página 2 de 2')
    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(5))

    expect(latestItems()[0]).toHaveTextContent('25,0000')
  })
})

describe('menu de ações da linha', () => {
  it('guarda editar e excluir atrás de um botão com o nome da cotação', async () => {
    installApi([USD_ROW])
    renderPage()

    const trigger = await screen.findByRole('button', { name: triggerName(USD_LABEL) })
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: /^Editar cotação/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument()

    await userEvent.click(trigger)

    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    const menu = screen.getByRole('menu', { name: triggerName(USD_LABEL) })
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Editar',
      'Excluir',
    ])
  })

  it('leva o foco ao primeiro item, anda com as setas e fecha com Escape devolvendo o foco', async () => {
    installApi([USD_ROW])
    renderPage()
    const trigger = await screen.findByRole('button', { name: triggerName(USD_LABEL) })

    await userEvent.click(trigger)
    const menu = screen.getByRole('menu')
    const [edit, remove] = within(menu).getAllByRole('menuitem')
    expect(edit).toHaveFocus()

    await userEvent.keyboard('{ArrowDown}')
    expect(remove).toHaveFocus()
    await userEvent.keyboard('{ArrowDown}')
    expect(edit).toHaveFocus()

    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('abre com a seta para baixo no botão e fecha ao clicar fora', async () => {
    installApi([USD_ROW])
    renderPage()
    const trigger = await screen.findByRole('button', { name: triggerName(USD_LABEL) })

    trigger.focus()
    await userEvent.keyboard('{ArrowDown}')
    expect(screen.getByRole('menu')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('heading', { level: 1, name: 'Câmbio' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('só um menu aberto por vez: abrir outro fecha o anterior', async () => {
    installApi([USD_ROW, EUR_ROW])
    renderPage()
    await openRowMenu(USD_LABEL)

    await userEvent.click(screen.getByRole('button', { name: triggerName(EUR_LABEL) }))

    expect(screen.getAllByRole('menu')).toHaveLength(1)
    expect(screen.getByRole('menu')).toHaveAccessibleName(triggerName(EUR_LABEL))
  })

  it('Editar abre o formulário da cotação e fecha o menu', async () => {
    installApi([USD_ROW])
    renderPage()

    await chooseFromMenu(USD_LABEL, 'Editar')

    expect(await screen.findByRole('dialog', { name: 'Editar cotação' })).toBeInTheDocument()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('Excluir abre a confirmação, sem apagar nada ainda', async () => {
    const api = installApi([USD_ROW])
    renderPage()

    await chooseFromMenu(USD_LABEL, 'Excluir')

    const dialog = await screen.findByRole('dialog', { name: 'Excluir cotação' })
    expect(dialog).toHaveTextContent('USD → BRL')
    expect(api.callsTo('DELETE', '/exchange-rates/1')).toHaveLength(0)
  })

  it('devolve o foco ao botão da linha quando o formulário fecha sem salvar', async () => {
    installApi([USD_ROW])
    renderPage()
    await chooseFromMenu(USD_LABEL, 'Editar')
    const dialog = await screen.findByRole('dialog', { name: 'Editar cotação' })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))

    await waitFor(() =>
      expect(screen.getByRole('button', { name: triggerName(USD_LABEL) })).toHaveFocus(),
    )
  })
})

describe('filtros', () => {
  it('rotula os quatro controles com texto visível', async () => {
    installApi([USD_ROW])
    renderPage()
    await screen.findByRole('table')

    const group = screen.getByRole('group', { name: 'Filtros da lista' })
    for (const label of ['Origem', 'Destino', 'Data inicial', 'Data final']) {
      expect(within(group).getByText(label)).toBeVisible()
    }
    expect(within(group).getByLabelText('Filtrar por moeda de origem')).toHaveValue('')
    expect(within(group).getByLabelText('Filtrar por moeda de destino')).toHaveValue('')
    expect(within(group).getByLabelText('Data inicial')).toHaveAttribute('placeholder', 'dd/mm/aaaa')
    expect(within(group).getByLabelText('Data final')).toHaveAttribute('placeholder', 'dd/mm/aaaa')
  })

  it('não relê a lista enquanto a data do filtro está ilegível, e só a limpa com texto vazio', async () => {
    const api = installApi([USD_ROW, EUR_ROW])
    renderPage()
    await screen.findByRole('table')
    const field = screen.getByLabelText('Data final')
    fireEvent.change(field, { target: { value: '06/12/2026' } })
    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(1))
    const reads = api.callsTo('GET', '/exchange-rates').length

    // Half typed, then a day that does not exist.
    fireEvent.change(field, { target: { value: '06/12' } })
    fireEvent.change(field, { target: { value: '31/02/2026' } })

    expect(field).toHaveValue('31/02/2026')
    expect(api.callsTo('GET', '/exchange-rates')).toHaveLength(reads)
    expect(screen.getAllByRole('row').slice(1)).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Limpar filtros' })).toBeInTheDocument()

    fireEvent.change(field, { target: { value: '' } })
    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(2))
  })

  it('Limpar filtros esvazia também um texto de data ilegível', async () => {
    installApi([USD_ROW, EUR_ROW])
    renderPage()
    await screen.findByRole('table')
    await userEvent.selectOptions(screen.getByLabelText('Filtrar por moeda de origem'), 'EUR')
    fireEvent.change(screen.getByLabelText('Data inicial'), { target: { value: '31/02/2026' } })

    await userEvent.click(await screen.findByRole('button', { name: 'Limpar filtros' }))

    expect(screen.getByLabelText('Data inicial')).toHaveValue('')
  })

  it('só oferece Limpar filtros quando há filtro', async () => {
    installApi([USD_ROW, EUR_ROW])
    renderPage()
    await screen.findByRole('table')
    expect(screen.queryByRole('button', { name: 'Limpar filtros' })).not.toBeInTheDocument()

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por moeda de origem'), 'EUR')

    expect(await screen.findByRole('button', { name: 'Limpar filtros' })).toBeInTheDocument()
  })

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

    await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))
    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(3))
  })

  describe('quando o filtro não encontra nada', () => {
    async function emptyBy(origin: string, destination?: string) {
      installApi([USD_ROW, EUR_ROW])
      renderPage()
      await screen.findByRole('table')
      const user = userEvent.setup()
      await user.selectOptions(screen.getByLabelText('Filtrar por moeda de origem'), origin)
      if (destination) {
        await user.selectOptions(screen.getByLabelText('Filtrar por moeda de destino'), destination)
      }
      await screen.findByRole('heading', { name: 'Nenhuma cotação encontrada' })
      return user
    }

    it('oferece uma ação principal com o par e Limpar filtros uma vez só', async () => {
      await emptyBy('JPY', 'BRL')

      expect(screen.getByRole('button', { name: 'Registrar cotação JPY → BRL' })).toBeInTheDocument()
      expect(screen.getAllByRole('button', { name: 'Limpar filtros' })).toHaveLength(1)
    })

    it('com só a origem escolhida, escreve a ação com a moeda', async () => {
      await emptyBy('JPY')

      expect(screen.getByRole('button', { name: 'Registrar cotação de JPY' })).toBeInTheDocument()
    })

    it('abre o formulário já com as moedas do filtro', async () => {
      const user = await emptyBy('JPY', 'BRL')

      await user.click(screen.getByRole('button', { name: 'Registrar cotação JPY → BRL' }))

      const dialog = await screen.findByRole('dialog', { name: 'Nova cotação' })
      expect(within(dialog).getByLabelText('Moeda de origem')).toHaveValue('JPY')
      expect(within(dialog).getByLabelText('Moeda de destino')).toHaveValue('BRL')
      expect(within(dialog).getByLabelText('Taxa')).toHaveValue('')
    })

    it('"Nova cotação" do topo segue abrindo o formulário em branco', async () => {
      const user = await emptyBy('JPY', 'BRL')

      await user.click(screen.getByRole('button', { name: 'Nova cotação' }))

      const dialog = await screen.findByRole('dialog', { name: 'Nova cotação' })
      expect(within(dialog).getByLabelText('Moeda de origem')).toHaveValue('')
    })

    it('Limpar filtros traz a lista de volta', async () => {
      const user = await emptyBy('JPY', 'BRL')

      await user.click(screen.getByRole('button', { name: 'Limpar filtros' }))

      await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(2))
    })
  })

  it('Limpar filtros de um filtro sem resultado volta à primeira página', async () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      rate({ id: index + 1, rateDate: `2026-11-${String(index + 1).padStart(2, '0')}` }),
    )
    installApi(many)
    renderPage()
    await userEvent.click(await screen.findByRole('button', { name: 'Próxima' }))
    await screen.findByText('Página 2 de 2')

    await userEvent.selectOptions(screen.getByLabelText('Filtrar por moeda de origem'), 'JPY')
    await screen.findByRole('heading', { name: 'Nenhuma cotação encontrada' })
    await userEvent.click(screen.getByRole('button', { name: 'Limpar filtros' }))

    expect(await screen.findByText('Página 1 de 2')).toBeInTheDocument()
  })

  it('filtra por intervalo de datas e volta à primeira página', async () => {
    const api = installApi([USD_ROW, EUR_ROW, JPY_ROW])
    renderPage()
    await screen.findByRole('table')

    fireEvent.change(screen.getByLabelText('Data inicial'), { target: { value: '01/12/2026' } })
    fireEvent.change(screen.getByLabelText('Data final'), { target: { value: '06/12/2026' } })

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
    expect(await (await ledger()).findByText('5,4321')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Cotação USD → BRL de 05/12/2026 registrada.')
  })

  it('deixa o calendário escolher no máximo o dia de hoje do usuário', async () => {
    // A day in the middle of a month, so that tomorrow is always drawn. Only the
    // date is faked: the timers the page and the clicks wait on stay real.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(2026, 5, 15, 12))
    try {
      installApi([])
      renderPage()
      const dialog = await openCreateForm()

      await userEvent.click(within(dialog).getByRole('button', { name: 'Abrir calendário' }))

      const days = await screen.findByRole('grid')
      const cell = (iso: string) => days.querySelector(`[data-day="${iso}"] button`)
      expect(cell('2026-06-15')).toBeEnabled()
      expect(cell('2026-06-16')).toBeDisabled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('diz, ao sair do campo, que a data falta ou que não se lê', async () => {
    const api = installApi([])
    renderPage()
    const dialog = await openCreateForm()
    const date = within(dialog).getByLabelText('Data da cotação')

    fireEvent.focus(date)
    fireEvent.blur(date)
    expect(date).toHaveAccessibleDescription('Informe a data da cotação.')

    fireEvent.change(date, { target: { value: '31/02/2026' } })
    fireEvent.blur(date)
    expect(date).toHaveAccessibleDescription('Use uma data válida, como 09/12/2026.')
    expect(date).toHaveAttribute('aria-invalid', 'true')

    await userEvent.click(within(dialog).getByRole('button', { name: 'Registrar cotação' }))
    expect(api.callsTo('POST', '/exchange-rates')).toHaveLength(0)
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

    fireEvent.change(date, { target: { value: '05/12/2026' } })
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
    await chooseFromMenu(USD_LABEL, 'Editar')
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
    expect(await (await ledger()).findByText('5,5000')).toBeInTheDocument()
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
    expect(await (await ledger()).findByText('5,9000')).toBeInTheDocument()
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
    await chooseFromMenu(USD_LABEL, 'Excluir')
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

    await userEvent.click(screen.getByRole('button', { name: /^Ações da cotação/ }))
    await userEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: 'Excluir' }))
    const dialog = await screen.findByRole('dialog', { name: 'Excluir cotação' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Excluir' }))

    await waitFor(() => expect(screen.getAllByRole('row').slice(1)).toHaveLength(20))
    expect(screen.queryByRole('heading', { name: 'Nenhuma cotação encontrada' })).not.toBeInTheDocument()
  })
})
