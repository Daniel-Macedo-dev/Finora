import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_PREVIEW, installApi, rate, renderPage, type Call, type FakeApi } from './fakeApi'
import type { ImportPreview, ImportResult } from './types'

/**
 * The CSV import dialog: choose a file, read what it would do without writing,
 * choose what happens to a rate the ledger already has, import, read the counts.
 * The file's format (internal, PTAX, ECB) is chosen first and travels as the
 * `format` query parameter on both the preview and the import.
 */

const CSV = 'date,from,to,rate\n2026-12-05,USD,BRL,5.4321\n'

const PREVIEW: ImportPreview = {
  format: 'internal',
  totalRows: 6,
  valid: [
    { line: 2, from: 'USD', to: 'BRL', rateDate: '2026-12-01', rate: '5.4000000000' },
    { line: 3, from: 'EUR', to: 'BRL', rateDate: '2026-12-01', rate: '6.2000000000' },
  ],
  invalid: [{ line: 4, code: 'DATE_INVALID', message: 'Data inválida.' }],
  duplicates: [
    {
      line: 5,
      from: 'USD',
      to: 'BRL',
      rateDate: '2026-12-01',
      rate: '5.9000000000',
      reason: 'DUPLICATE_IN_FILE',
      existingRate: null,
    },
    {
      line: 6,
      from: 'GBP',
      to: 'BRL',
      rateDate: '2026-12-02',
      rate: '7.1000000000',
      reason: 'DUPLICATE_IN_DATABASE',
      existingRate: '7.0500000000',
    },
  ],
}

const RESULT: ImportResult = {
  format: 'internal',
  totalRows: 6,
  created: 2,
  overwritten: 1,
  skipped: 0,
  duplicatesInFile: 1,
  invalid: 1,
}

afterEach(() => {
  vi.unstubAllGlobals()
})

function csvFile(name = 'cotacoes.csv', content = CSV): File {
  return new File([content], name, { type: 'text/csv' })
}

async function openImport(user = userEvent.setup()) {
  await user.click(await screen.findByRole('button', { name: 'Importar CSV' }))
  return screen.findByRole('dialog', { name: 'Importar cotações' })
}

async function chooseAndPreview(dialog: HTMLElement, file = csvFile()) {
  const user = userEvent.setup()
  await user.upload(within(dialog).getByLabelText('Arquivo CSV'), file)
  await user.click(within(dialog).getByRole('button', { name: 'Pré-visualizar' }))
}

function uploadedName(call: Call): string | undefined {
  const part = call.form?.get('file')
  return part instanceof File ? part.name : undefined
}

function statValue(dialog: HTMLElement, label: string): string | null | undefined {
  return within(dialog).getByText(label).closest('div')?.querySelector('dd')?.textContent
}

function setup(preview: ImportPreview = PREVIEW, result: ImportResult = RESULT): FakeApi {
  const api = installApi([rate({ id: 1 })])
  api.preview = preview
  api.importResult = result
  return api
}

describe('escolha do arquivo', () => {
  it('explica o formato esperado e só habilita a pré-visualização com um arquivo', async () => {
    setup()
    renderPage()
    const dialog = await openImport()

    expect(within(dialog).getByText(/uma cotação por linha/)).toBeInTheDocument()
    expect(within(dialog).getByText(/2 MB/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Pré-visualizar' })).toBeDisabled()
  })

  it('fecha o passo com o rodapé do kit', async () => {
    setup()
    renderPage()
    const dialog = await openImport()

    const cancel = within(dialog).getByRole('button', { name: 'Cancelar' })
    expect(cancel.closest('[data-slot="dialog-footer"]')).not.toBeNull()
  })

  it('recusa um arquivo que não é CSV sem chamar o servidor', async () => {
    const api = setup()
    renderPage()
    const dialog = await openImport()

    await userEvent
      .setup({ applyAccept: false })
      .upload(within(dialog).getByLabelText('Arquivo CSV'), csvFile('cotacoes.xlsx'))

    expect(within(dialog).getByLabelText('Arquivo CSV')).toHaveAccessibleDescription(/arquivo CSV/)
    expect(within(dialog).getByRole('button', { name: 'Pré-visualizar' })).toBeDisabled()
    expect(api.callsTo('POST', '/exchange-rates/import/preview')).toHaveLength(0)
  })

  it('recusa um arquivo acima de 2 MB sem chamar o servidor', async () => {
    const api = setup()
    renderPage()
    const dialog = await openImport()

    const big = new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'grande.csv', { type: 'text/csv' })
    await userEvent.setup().upload(within(dialog).getByLabelText('Arquivo CSV'), big)

    expect(within(dialog).getByLabelText('Arquivo CSV')).toHaveAccessibleDescription(
      /excede o limite de 2 MB/,
    )
    expect(within(dialog).getByRole('button', { name: 'Pré-visualizar' })).toBeDisabled()
    expect(api.callsTo('POST', '/exchange-rates/import/preview')).toHaveLength(0)
  })
})

describe('formato do arquivo', () => {
  async function chooseFormat(dialog: HTMLElement, value: string) {
    await userEvent.setup().selectOptions(within(dialog).getByLabelText('Formato do arquivo'), value)
  }

  it('oferece os três formatos, com o do Finora escolhido por padrão', async () => {
    setup()
    renderPage()
    const dialog = await openImport()

    const select = within(dialog).getByRole('combobox', { name: 'Formato do arquivo' })
    expect(select).toHaveValue('internal')
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => [option.getAttribute('value'), option.textContent]),
    ).toEqual([
      ['internal', 'CSV do Finora (date,from,to,rate)'],
      ['ptax', 'PTAX do Banco Central (fechamento diário)'],
      ['ecb', 'Banco Central Europeu (histórico em EUR)'],
    ])
  })

  it('descreve o arquivo de cada formato junto do seletor', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    const select = within(dialog).getByLabelText('Formato do arquivo')
    expect(select).toHaveAccessibleDescription(/uma cotação por linha/)

    await chooseFormat(dialog, 'ptax')
    expect(select).toHaveAccessibleDescription(/fechamento do Banco Central.*DD\/MM\/AAAA/)

    await chooseFormat(dialog, 'ecb')
    expect(select).toHaveAccessibleDescription(/eurofxref-hist\.csv.*EUR/)
  })

  it.each(['ptax', 'ecb'])(
    'envia format=%s na pré-visualização e na gravação do mesmo arquivo',
    async (format) => {
      const api = setup()
      renderPage()
      const dialog = await openImport()
      await chooseFormat(dialog, format)

      await chooseAndPreview(dialog)
      await within(dialog).findByRole('region', { name: 'Pré-visualização' })
      await userEvent.click(within(dialog).getByRole('button', { name: 'Importar cotações' }))
      await within(dialog).findByRole('status')

      const previews = api.callsTo('POST', '/exchange-rates/import/preview')
      const writes = api.callsTo('POST', '/exchange-rates/import')
      expect(previews).toHaveLength(1)
      expect(writes).toHaveLength(1)
      expect(previews[0].query.get('format')).toBe(format)
      expect(writes[0].query.get('format')).toBe(format)
      expect(writes[0].query.get('onDuplicate')).toBe('SKIP')
      expect(uploadedName(writes[0])).toBe(uploadedName(previews[0]))
    },
  )

  it('diz na pré-visualização em que formato o arquivo foi lido', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    await chooseFormat(dialog, 'ptax')

    await chooseAndPreview(dialog)

    const region = await within(dialog).findByRole('region', { name: 'Pré-visualização' })
    expect(region).toHaveTextContent('PTAX do Banco Central (fechamento diário)')
  })

  it('descarta a recusa anterior ao trocar de formato, e mantém o arquivo escolhido', async () => {
    const api = setup()
    api.failNext = { status: 422, code: 'EXCHANGE_RATE_IMPORT_INVALID' }
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)
    const field = await within(dialog).findByLabelText('Arquivo CSV')
    await waitFor(() => expect(field).toHaveAccessibleDescription(/date,from,to,rate/))

    await chooseFormat(dialog, 'ptax')

    expect(field).not.toHaveAccessibleDescription(/date,from,to,rate/)
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument()
    expect(within(dialog).getByText(/cotacoes\.csv/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Pré-visualizar' })).toBeEnabled()
  })

  it('explica a recusa 422 com o layout do formato que foi enviado', async () => {
    const api = setup()
    renderPage()
    const dialog = await openImport()
    await chooseFormat(dialog, 'ptax')
    api.failNext = { status: 422, code: 'EXCHANGE_RATE_IMPORT_INVALID' }

    await chooseAndPreview(dialog)

    const field = await within(dialog).findByLabelText('Arquivo CSV')
    await waitFor(() => expect(field).toHaveAccessibleDescription(/PTAX do Banco Central/))
    expect(field).not.toHaveAccessibleDescription(/date,from,to,rate/)
  })

  it('escreve o motivo das linhas inválidas segundo o layout do formato', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    await chooseFormat(dialog, 'ptax')

    await chooseAndPreview(dialog)

    const table = await within(dialog).findByRole('table', { name: 'Linhas inválidas' })
    expect(within(table).getByRole('row', { name: /4/ })).toHaveTextContent(
      'Data inválida. Use DD/MM/AAAA.',
    )
  })

  it('ao escolher outro arquivo, mantém o formato e some com a pré-visualização', async () => {
    const api = setup()
    renderPage()
    const dialog = await openImport()
    await chooseFormat(dialog, 'ecb')
    await chooseAndPreview(dialog)
    await within(dialog).findByRole('region', { name: 'Pré-visualização' })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Escolher outro arquivo' }))

    expect(within(dialog).queryByRole('region', { name: 'Pré-visualização' })).not.toBeInTheDocument()
    expect(within(dialog).getByLabelText('Formato do arquivo')).toHaveValue('ecb')
    await chooseAndPreview(dialog)
    await within(dialog).findByRole('region', { name: 'Pré-visualização' })
    const previews = api.callsTo('POST', '/exchange-rates/import/preview')
    expect(previews.map((call) => call.query.get('format'))).toEqual(['ecb', 'ecb'])
  })

  it('mostra todas as linhas de um arquivo do BCE em que uma linha vira vários pares, sem chave repetida', async () => {
    // One ECB date row becomes one quotation per currency: every row shares the line number.
    const pair = (to: string, rate: string) => ({
      line: 2,
      from: 'EUR',
      to,
      rateDate: '2026-12-01',
      rate,
    })
    const wide: ImportPreview = {
      format: 'ecb',
      totalRows: 8,
      valid: [pair('USD', '1.0900000000'), pair('JPY', '160.5000000000'), pair('GBP', '0.8600000000')],
      invalid: [
        { line: 3, code: 'EXCHANGE_RATE_INVALID', message: 'Taxa inválida.' },
        { line: 3, code: 'EXCHANGE_RATE_INVALID', message: 'Taxa inválida.' },
      ],
      duplicates: [
        { ...pair('USD', '1.1000000000'), line: 4, reason: 'DUPLICATE_IN_FILE', existingRate: null },
        { ...pair('JPY', '161.0000000000'), line: 4, reason: 'DUPLICATE_IN_FILE', existingRate: null },
        {
          ...pair('GBP', '0.8700000000'),
          line: 4,
          reason: 'DUPLICATE_IN_DATABASE',
          existingRate: '0.8600000000',
        },
      ],
    }
    setup(wide)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      renderPage()
      const dialog = await openImport()
      await chooseFormat(dialog, 'ecb')

      await chooseAndPreview(dialog)

      const valid = await within(dialog).findByRole('table', { name: 'Linhas válidas' })
      const invalid = within(dialog).getByRole('table', { name: 'Linhas inválidas' })
      const duplicates = within(dialog).getByRole('table', { name: 'Linhas duplicadas' })
      expect(within(valid).getAllByRole('row').slice(1)).toHaveLength(3)
      expect(within(invalid).getAllByRole('row').slice(1)).toHaveLength(2)
      expect(within(duplicates).getAllByRole('row').slice(1)).toHaveLength(3)
      expect(within(valid).getByRole('row', { name: /EUR → JPY/ })).toHaveTextContent('160,50')

      const keyWarnings = errors.mock.calls.filter((call) =>
        /same key|unique "key"/.test(String(call[0])),
      )
      expect(keyWarnings).toEqual([])
    } finally {
      errors.mockRestore()
    }
  })

  it('volta ao formato do Finora ao reabrir o diálogo', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    await chooseFormat(dialog, 'ptax')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }))
    await userEvent.click(screen.getByRole('button', { name: 'Descartar' }))

    const reopened = await openImport()

    expect(within(reopened).getByLabelText('Formato do arquivo')).toHaveValue('internal')
  })
})

describe('pré-visualização', () => {
  it('envia o arquivo para ler, no formato interno por padrão, sem gravar nada', async () => {
    const api = setup()
    renderPage()
    const dialog = await openImport()

    await chooseAndPreview(dialog)

    expect(await within(dialog).findByRole('region', { name: 'Pré-visualização' })).toBeVisible()
    const preview = api.callsTo('POST', '/exchange-rates/import/preview')
    expect(preview).toHaveLength(1)
    expect(uploadedName(preview[0])).toBe('cotacoes.csv')
    expect(preview[0].query.get('format')).toBe('internal')
    expect(preview[0].form?.has('format')).toBe(false)
    expect(api.callsTo('POST', '/exchange-rates/import')).toHaveLength(0)
  })

  it('conta linhas lidas, válidas, inválidas e duplicadas', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)
    await within(dialog).findByRole('region', { name: 'Pré-visualização' })

    expect(statValue(dialog, 'Linhas lidas')).toBe('6')
    expect(statValue(dialog, 'Válidas')).toBe('2')
    expect(statValue(dialog, 'Inválidas')).toBe('1')
    expect(statValue(dialog, 'Duplicadas')).toBe('2')
  })

  it('começa pelo total importável e põe as correções numa seção à parte, depois', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)
    const region = await within(dialog).findByRole('region', { name: 'Pré-visualização' })

    expect(statValue(dialog, 'Válidas')).toBe('2')
    const lead = within(region).getByText(/Ao importar, 2 cotações são gravadas/)
    const valid = within(region).getByRole('table', { name: 'Linhas válidas' })
    const corrections = within(region).getByRole('region', { name: 'Para revisar' })

    expect(within(corrections).getByRole('table', { name: 'Linhas inválidas' })).toBeInTheDocument()
    expect(within(corrections).getByRole('table', { name: 'Linhas duplicadas' })).toBeInTheDocument()
    expect(within(corrections).queryByRole('table', { name: 'Linhas válidas' })).not.toBeInTheDocument()
    expect(lead.compareDocumentPosition(valid) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(valid.compareDocumentPosition(corrections) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('explica em uma frase simples que as linhas a corrigir ficam de fora', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)

    const corrections = await within(dialog).findByRole('region', { name: 'Para revisar' })
    expect(corrections).toHaveTextContent(/ficam de fora da importação/)
  })

  it('não abre a seção de correções quando o arquivo está limpo', async () => {
    setup({ ...EMPTY_PREVIEW, totalRows: 2, valid: PREVIEW.valid })
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)
    await within(dialog).findByRole('region', { name: 'Pré-visualização' })

    expect(within(dialog).queryByRole('region', { name: 'Para revisar' })).not.toBeInTheDocument()
    expect(within(dialog).getByText(/Ao importar, 2 cotações são gravadas/)).toBeInTheDocument()
  })

  it('escreve a contagem no singular quando só uma linha vale', async () => {
    setup({ ...EMPTY_PREVIEW, totalRows: 1, valid: [PREVIEW.valid[0]] })
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)

    expect(await within(dialog).findByText('Ao importar, 1 cotação é gravada.')).toBeInTheDocument()
  })

  it('mostra as taxas do arquivo com quatro casas fixas', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)

    const table = await within(dialog).findByRole('table', { name: 'Linhas válidas' })
    expect(within(table).getByRole('row', { name: /USD → BRL/ })).toHaveTextContent('5,4000')
    expect(within(table).getByRole('row', { name: /EUR → BRL/ })).toHaveTextContent('6,2000')
  })

  it('mostra cada linha inválida com o número e o motivo em português', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)

    const table = await within(dialog).findByRole('table', { name: 'Linhas inválidas' })
    const row = within(table).getByRole('row', { name: /4/ })
    expect(row).toHaveTextContent('Data inválida. Use AAAA-MM-DD.')
    expect(row).not.toHaveTextContent('DATE_INVALID')
  })

  it('separa a repetição dentro do arquivo da colisão com o razão e mostra a taxa guardada', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)

    const table = await within(dialog).findByRole('table', { name: 'Linhas duplicadas' })
    const inFile = within(table).getByRole('row', { name: /USD → BRL/ })
    expect(inFile).toHaveTextContent(/Repetida no arquivo/)
    expect(inFile).toHaveTextContent('5,90')

    const inLedger = within(table).getByRole('row', { name: /GBP → BRL/ })
    expect(inLedger).toHaveTextContent(/Já existe no razão/)
    expect(inLedger).toHaveTextContent('7,10')
    expect(inLedger).toHaveTextContent('7,05')
  })

  it('lista as linhas válidas com o par, a data e a taxa', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)

    const table = await within(dialog).findByRole('table', { name: 'Linhas válidas' })
    const row = within(table).getByRole('row', { name: /EUR → BRL/ })
    expect(row).toHaveTextContent('01/12/2026')
    expect(row).toHaveTextContent('6,20')
  })

  it('limita as tabelas a 100 linhas e avisa quantas há', async () => {
    const valid = Array.from({ length: 120 }, (_, index) => ({
      line: index + 2,
      from: 'USD',
      to: 'BRL',
      rateDate: '2026-12-01',
      rate: '5.4000000000',
    }))
    setup({ ...EMPTY_PREVIEW, totalRows: 120, valid })
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)

    const table = await within(dialog).findByRole('table', { name: 'Linhas válidas' })
    expect(within(table).getAllByRole('row').slice(1)).toHaveLength(100)
    expect(within(dialog).getByText(/primeiras 100 de 120 linhas/)).toBeInTheDocument()
  })

  it('não oferece escolha de duplicata quando nada colide com o razão', async () => {
    setup({ ...PREVIEW, duplicates: [PREVIEW.duplicates[0]] })
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)
    await within(dialog).findByRole('region', { name: 'Pré-visualização' })

    expect(within(dialog).queryByRole('group', { name: /já existir/ })).not.toBeInTheDocument()
  })

  it('diz que não há nada a importar quando o arquivo não tem linha utilizável', async () => {
    setup({ ...EMPTY_PREVIEW, totalRows: 1, invalid: PREVIEW.invalid })
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)

    expect(await within(dialog).findByText(/Nenhuma linha pode ser importada/)).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Importar cotações' })).toBeDisabled()
  })

  it('deixa escolher outro arquivo sem fechar o diálogo', async () => {
    setup()
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)
    await within(dialog).findByRole('region', { name: 'Pré-visualização' })

    await userEvent.click(within(dialog).getByRole('button', { name: 'Escolher outro arquivo' }))

    expect(within(dialog).getByLabelText('Arquivo CSV')).toBeInTheDocument()
    expect(within(dialog).queryByRole('region', { name: 'Pré-visualização' })).not.toBeInTheDocument()
  })

  it.each([
    [422, 'EXCHANGE_RATE_IMPORT_INVALID', /date,from,to,rate/],
    [422, 'EXCHANGE_RATE_FILE_TOO_LARGE', /excede 2 MB/],
    [413, undefined, /excede 2 MB/],
  ])('traduz a recusa %i %s junto do campo do arquivo', async (status, code, text) => {
    const api = setup()
    api.failNext = { status, code, detail: 'Mensagem em inglês do servidor.' }
    renderPage()
    const dialog = await openImport()

    await chooseAndPreview(dialog)

    const field = await within(dialog).findByLabelText('Arquivo CSV')
    await waitFor(() => expect(field).toHaveAccessibleDescription(text))
    expect(within(dialog).queryByRole('region', { name: 'Pré-visualização' })).not.toBeInTheDocument()
    expect(within(dialog).queryByText('Mensagem em inglês do servidor.')).not.toBeInTheDocument()
  })
})

describe('gravação', () => {
  async function previewThen() {
    renderPage()
    const dialog = await openImport()
    await chooseAndPreview(dialog)
    await within(dialog).findByRole('region', { name: 'Pré-visualização' })
    return dialog
  }

  it('mantém a taxa guardada por padrão e relê o mesmo arquivo ao gravar', async () => {
    const api = setup()
    const dialog = await previewThen()

    expect(within(dialog).getByRole('radio', { name: 'Manter a taxa guardada' })).toBeChecked()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Importar cotações' }))

    await within(dialog).findByRole('status')
    const writes = api.callsTo('POST', '/exchange-rates/import')
    expect(writes).toHaveLength(1)
    expect(writes[0].query.get('onDuplicate')).toBe('SKIP')
    expect(uploadedName(writes[0])).toBe('cotacoes.csv')
    expect(writes[0].query.get('format')).toBe('internal')
  })

  it('envia OVERWRITE quando o usuário escolhe substituir', async () => {
    const api = setup()
    const dialog = await previewThen()

    await userEvent.click(
      within(dialog).getByRole('radio', { name: 'Substituir pela taxa do arquivo' }),
    )
    await userEvent.click(within(dialog).getByRole('button', { name: 'Importar cotações' }))

    await within(dialog).findByRole('status')
    expect(api.callsTo('POST', '/exchange-rates/import')[0].query.get('onDuplicate')).toBe(
      'OVERWRITE',
    )
  })

  it('mostra as contagens que o servidor devolveu e atualiza a lista', async () => {
    const api = setup()
    const dialog = await previewThen()
    const before = api.callsTo('GET', '/exchange-rates').length

    await userEvent.click(within(dialog).getByRole('button', { name: 'Importar cotações' }))

    const result = await within(dialog).findByRole('status')
    expect(result).toHaveTextContent('Importação concluída')
    expect(statValue(dialog, 'Criadas')).toBe('2')
    expect(statValue(dialog, 'Substituídas')).toBe('1')
    expect(statValue(dialog, 'Mantidas')).toBe('0')
    expect(statValue(dialog, 'Repetidas no arquivo')).toBe('1')
    expect(statValue(dialog, 'Inválidas')).toBe('1')
    await waitFor(() =>
      expect(api.callsTo('GET', '/exchange-rates').length).toBeGreaterThan(before),
    )

    await userEvent.click(within(dialog).getByRole('button', { name: 'Concluir' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('envia uma vez só e trava os botões enquanto grava', async () => {
    const api = setup()
    const dialog = await previewThen()
    const release = api.hold()

    await userEvent.click(within(dialog).getByRole('button', { name: 'Importar cotações' }))
    const busy = await within(dialog).findByRole('button', { name: 'Importando…' })
    expect(busy).toBeDisabled()
    expect(within(dialog).getByRole('button', { name: 'Escolher outro arquivo' })).toBeDisabled()
    expect(api.callsTo('POST', '/exchange-rates/import')).toHaveLength(1)

    release()
    await within(dialog).findByRole('status')
    expect(api.callsTo('POST', '/exchange-rates/import')).toHaveLength(1)
  })

  it('mostra o motivo, em português, quando a gravação é recusada, e deixa tentar de novo', async () => {
    const api = setup()
    const dialog = await previewThen()
    api.failNext = { status: 422, code: 'EXCHANGE_RATE_IMPORT_INVALID' }

    await userEvent.click(within(dialog).getByRole('button', { name: 'Importar cotações' }))

    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/date,from,to,rate/)
    expect(within(dialog).getByRole('button', { name: 'Importar cotações' })).toBeEnabled()
  })

  it('começa do zero ao reabrir o diálogo', async () => {
    setup()
    const dialog = await previewThen()
    await userEvent.click(within(dialog).getByRole('button', { name: 'Importar cotações' }))
    await within(dialog).findByRole('status')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Concluir' }))

    const reopened = await openImport()
    expect(within(reopened).getByLabelText('Arquivo CSV')).toBeInTheDocument()
    expect(within(reopened).queryByRole('status')).not.toBeInTheDocument()
  })
})
