import { createRef, useState, type ComponentProps } from 'react'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import DateField from './DateField'
import Dialog from './Dialog'
import FormField from './FormField'

type FieldProps = ComponentProps<typeof DateField>

/** A form that keeps the ISO value, inside FormField as the pages use it. */
function Harness({
  initial = '',
  onChange,
  ...props
}: Omit<FieldProps, 'value' | 'onChange'> & { initial?: string; onChange?: FieldProps['onChange'] }) {
  const [value, setValue] = useState(initial)
  return (
    <FormField label="Data">
      <DateField
        {...props}
        value={value}
        onChange={(iso, text) => {
          setValue(iso)
          onChange?.(iso, text)
        }}
      />
    </FormField>
  )
}

const field = () => screen.getByLabelText<HTMLInputElement>('Data')
const opener = () => screen.getByRole('button', { name: 'Abrir calendário' })
const day = (name: string) => new RegExp(`\\b${name}`)

/** Chromium's Esc: the keydown and, unless refused, the dialog's `cancel`. */
function pressEscape(dialog: HTMLElement) {
  if (!fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })) return
  fireEvent(dialog, new Event('cancel', { cancelable: true }))
}

/** A month of day buttons makes each query by role slow in jsdom. */
const SLOW = { timeout: 20_000 }

describe('DateField', SLOW, () => {
  it('mostra o valor ISO como dd/mm/aaaa, com o botão do calendário, num bloco do kit', () => {
    render(<Harness initial="2026-03-09" />)

    expect(field()).toHaveValue('09/03/2026')
    expect(field()).toHaveAttribute('type', 'text')
    expect(field()).toHaveAttribute('placeholder', 'dd/mm/aaaa')
    expect(field()).toHaveAttribute('inputmode', 'numeric')
    expect(field()).toHaveAttribute('autocomplete', 'off')
    expect(opener()).toBeInTheDocument()
    expect(field().closest('[data-kit]')).toContainElement(opener())
  })

  it('de um mês: mm/aaaa, sem calendário nem botão', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<Harness kind="month" onChange={onChange} />)

    expect(field()).toHaveAttribute('placeholder', 'mm/aaaa')
    expect(screen.queryByRole('button')).toBeNull()
    expect(field().closest('[data-kit]')).not.toBeNull()
    await user.type(field(), '102025')
    expect(field()).toHaveValue('10/2025')
    expect(onChange).toHaveBeenLastCalledWith('2025-10', '10/2025')
  })

  it('entrega o ISO só quando o texto é um dia real, junto com o que está escrito', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<Harness onChange={onChange} />)

    await user.type(field(), '31022026')
    expect(field()).toHaveValue('31/02/2026')
    expect(onChange).toHaveBeenLastCalledWith('', '31/02/2026')

    await user.clear(field())
    expect(onChange).toHaveBeenLastCalledWith('', '')

    await user.type(field(), '09032026')
    expect(onChange).toHaveBeenLastCalledWith('2026-03-09', '09/03/2026')
  })

  it('ao sair reescreve o texto legível como dd/mm/aaaa e deixa o ilegível', async () => {
    const onBlur = vi.fn()
    const user = userEvent.setup()
    render(<Harness onBlur={onBlur} />)

    await user.type(field(), '5/3/2025')
    expect(field()).toHaveValue('5/3/2025')
    await user.tab()
    expect(field()).toHaveValue('05/03/2025')
    expect(onBlur).toHaveBeenCalledTimes(1)

    await user.clear(field())
    await user.type(field(), '31/02/2025')
    await user.tab()
    expect(field()).toHaveValue('31/02/2025')

    await user.clear(field())
    await user.click(field())
    await user.paste('2025-03-05')
    expect(field()).toHaveValue('2025-03-05')
    await user.tab()
    expect(field()).toHaveValue('05/03/2025')
  })

  it('ao sair reescreve também o mês', async () => {
    const user = userEvent.setup()
    render(<Harness kind="month" />)

    await user.type(field(), '5/2025')
    await user.tab()
    expect(field()).toHaveValue('05/2025')
  })

  it('um valor trocado de fora substitui o texto; uma chave nova apaga o texto pela metade', async () => {
    const user = userEvent.setup()
    const view = (value: string, key = 'a') => (
      <DateField key={key} aria-label="Data" value={value} onChange={() => {}} />
    )
    const { rerender } = render(view(''))

    await user.type(field(), '090')
    rerender(view(''))
    expect(field()).toHaveValue('09/0')

    rerender(view('2026-01-02'))
    expect(field()).toHaveValue('02/01/2026')

    rerender(view(''))
    expect(field()).toHaveValue('')
    await user.type(field(), '090')
    rerender(view('', 'b'))
    expect(field()).toHaveValue('')
  })

  it('leva id, obrigatório, desligado, nome, estado de erro e ref ao campo', () => {
    const ref = createRef<HTMLInputElement>()
    render(
      <DateField
        id="quando"
        aria-label="Data"
        aria-invalid
        aria-describedby="motivo"
        required
        disabled
        inputRef={ref}
        value=""
        onChange={() => {}}
      />,
    )

    expect(field()).toHaveAttribute('id', 'quando')
    expect(field()).toBeRequired()
    expect(field()).toBeDisabled()
    expect(field()).toHaveAttribute('aria-invalid', 'true')
    expect(field()).toHaveAttribute('aria-describedby', 'motivo')
    expect(opener()).toBeDisabled()
    expect(ref.current).toBe(field())
  })

  it('max desliga só os dias seguintes do calendário: um dia digitado depois segue para o formulário', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<Harness initial="2026-03-09" max="2026-03-10" onChange={onChange} />)

    await user.click(opener())
    const grid = await screen.findByRole('grid')
    expect(within(grid).getByRole('button', { name: day('10 de março de 2026') })).toBeEnabled()
    expect(within(grid).getByRole('button', { name: day('11 de março de 2026') })).toBeDisabled()
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('grid')).toBeNull())

    await user.clear(field())
    await user.type(field(), '20032026')
    expect(field()).toHaveValue('20/03/2026')
    expect(onChange).toHaveBeenLastCalledWith('2026-03-20', '20/03/2026')
  })

  it('num diálogo, o calendário abre dentro dele e Esc fecha só o calendário', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(
      <Dialog open title="Meta" onClose={onClose}>
        <Harness initial="2026-03-09" />
      </Dialog>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Meta' })

    await user.click(opener())
    const grid = await screen.findByRole('grid')
    expect(dialog).toContainElement(grid)
    await waitFor(() => expect(grid).toContainElement(document.activeElement as HTMLElement))
    expect(within(grid.closest('[data-kit]') as HTMLElement).getByText('sáb')).toBeInTheDocument()

    pressEscape(dialog)

    await waitFor(() => expect(screen.queryByRole('grid')).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    expect(dialog).toBeInTheDocument()
    await waitFor(() => expect(opener()).toHaveFocus())
  })

  it('o dia escolhido chega como digitado: um evento do próprio campo, uma vez', async () => {
    const onChange = vi.fn()
    const native = vi.fn()
    const user = userEvent.setup()
    const { container } = render(<Harness initial="2026-03-09" onChange={onChange} />)
    container.addEventListener('input', native)

    await user.click(opener())
    await user.click(await screen.findByRole('button', { name: day('12 de março de 2026') }))

    await waitFor(() => expect(screen.queryByRole('grid')).toBeNull())
    expect(field()).toHaveValue('12/03/2026')
    expect(onChange.mock.calls).toEqual([['2026-03-12', '12/03/2026']])
    expect(native).toHaveBeenCalledTimes(1)
    expect(native.mock.calls[0][0].target).toBe(field())
  })
})
