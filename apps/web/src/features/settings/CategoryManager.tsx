import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { cn } from 'cn'
import { Pencil, Trash2 } from 'lucide-react'
import { WRAPS } from '../../components/buttonClasses'
import FormField from '../../components/FormField'
import { ErrorState, LoadingCards, errorMessage } from '../../components/states'
import { Badge } from '../../components/ui/badge'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import { NativeSelect, NativeSelectOption } from '../../components/ui/native-select'
import { ApiError, OfflineMutationError } from '../../lib/api'
import { useCategories } from '../shared/api'
import type { Category, TransactionType } from '../shared/types'
import { useCreateCategory, useDeleteCategory, useRenameCategory } from './categoryApi'
import SettingsFeedback from './SettingsFeedback'

const MAX_NAME_LENGTH = 60

const BLOCKED_REASON = 'Não pode ser excluída: a categoria tem transações.'

/** Delete is quiet at rest; the error tone only when it is about to happen. */
const DELETE_QUIET = 'text-(--ink-muted)'
const DELETE_ARMED =
  'not-disabled:hover:bg-destructive-soft not-disabled:hover:text-destructive dark:not-disabled:hover:bg-destructive-soft focus-visible:bg-destructive-soft focus-visible:text-destructive'
/** Unavailable but still focusable: the look of a disabled button, and no hover. */
const DELETE_BLOCKED =
  'not-disabled:hover:bg-transparent not-disabled:hover:text-(--ink-muted) dark:not-disabled:hover:bg-transparent aria-disabled:cursor-not-allowed aria-disabled:opacity-50 active:not-aria-[haspopup]:translate-y-0'

/** What the group caption says about the default categories (said once per list). */
function captionOf(total: number, defaults: number): string {
  const count = total === 1 ? '1 categoria' : `${total} categorias`
  if (defaults === 0) {
    return count
  }
  if (defaults === total) {
    return `${count} · ${total === 1 ? 'padrão' : 'todas padrão'}`
  }
  return `${count} · ${defaults} padrão`
}

const GROUPS: Array<{ type: TransactionType; title: string; noun: string }> = [
  { type: 'INCOME', title: 'Receitas', noun: 'receita' },
  { type: 'EXPENSE', title: 'Despesas', noun: 'despesa' },
]

/**
 * Where a message belongs: next to what the person just did. A create answers
 * at the add form; a rename or a refused delete answers inside the row; a delete
 * that worked has no row left, so it answers under the heading of its list.
 */
type Anchor =
  | { at: 'form' }
  | { at: 'row'; id: number; type: TransactionType }
  | { at: 'group'; type: TransactionType }

type Feedback = { kind: 'error' | 'saved'; text: string; anchor: Anchor }

/** The server's own pt-BR text, field by field when it sent them. */
function messageOf(error: unknown): string {
  if (error instanceof ApiError && error.fieldErrors.length > 0) {
    return [...new Set(error.fieldErrors.map((item) => item.message))].join(' ')
  }
  if (error instanceof OfflineMutationError) {
    return error.message
  }
  return errorMessage(error)
}

interface RowProps {
  category: Category
  busy: boolean
  editing: boolean
  draft: string
  confirming: boolean
  onDraftChange: (value: string) => void
  onStartRename: () => void
  onSaveRename: () => void
  onCancelRename: () => void
  onStartDelete: () => void
  onConfirmDelete: () => void
  onCancelDelete: () => void
  deleting: boolean
  renaming: boolean
  /**
   * Why this row cannot be deleted, when the server has said so. The delete
   * button then stays in the tab order (aria-disabled) so the reason can be read.
   */
  deleteBlockedReason: string | null
  /**
   * Whether the group mixes default and own categories. Only then does a row
   * say which it is (the group caption already says it for a uniform group).
   */
  markOwn: boolean
  /** The message about this row, if the last action was on it. */
  feedback: Feedback | null
}

function CategoryRow({
  category,
  busy,
  editing,
  draft,
  confirming,
  onDraftChange,
  onStartRename,
  onSaveRename,
  onCancelRename,
  onStartDelete,
  onConfirmDelete,
  onCancelDelete,
  deleting,
  renaming,
  deleteBlockedReason,
  markOwn,
  feedback,
}: RowProps) {
  const id = useId()
  const titleId = `${id}-confirm`
  const reasonId = `${id}-blocked`

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!busy) {
      onSaveRename()
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      onCancelRename()
    }
  }

  return (
    <li className="category-row">
      {editing ? (
        <form className="category-rename" onSubmit={handleSubmit} noValidate>
          <label htmlFor={`${id}-name`} className="visually-hidden">
            Novo nome de {category.name}
          </label>
          <Input
            id={`${id}-name`}
            className="category-rename-input"
            value={draft}
            maxLength={MAX_NAME_LENGTH}
            autoComplete="off"
            data-focus={`edit-${category.id}`}
            onChange={(event) => onDraftChange(event.target.value)}
            onKeyDown={handleKeyDown}
          />
          <Button type="submit" disabled={busy}>
            {renaming ? 'Salvando…' : 'Salvar nome'}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            aria-label="Cancelar renomeação"
            onClick={onCancelRename}
          >
            Cancelar
          </Button>
        </form>
      ) : (
        <>
          <span className="category-name">{category.name}</span>
          {/* "Padrão" is said once, in the group caption; a row only repeats it
              for screen readers, and shows a chip when it is the odd one out. */}
          {category.isDefault && <span className="visually-hidden">Padrão</span>}
          {markOwn && !category.isDefault && <Badge variant="secondary">Personalizada</Badge>}
          {!category.active && <Badge className="bg-warning-soft text-warning">Inativa</Badge>}
          <span className="category-actions">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`Renomear ${category.name}`}
              data-focus={`rename-${category.id}`}
              disabled={busy}
              onClick={onStartRename}
            >
              <Pencil size={16} aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className={cn(
                DELETE_QUIET,
                deleteBlockedReason ? DELETE_BLOCKED : DELETE_ARMED,
                confirming && 'bg-destructive-soft text-destructive',
              )}
              aria-label={`Excluir ${category.name}`}
              aria-disabled={deleteBlockedReason ? true : undefined}
              aria-describedby={deleteBlockedReason ? reasonId : undefined}
              title={deleteBlockedReason ?? undefined}
              data-focus={`delete-${category.id}`}
              disabled={busy}
              onClick={deleteBlockedReason ? undefined : onStartDelete}
            >
              <Trash2 size={16} aria-hidden="true" />
            </Button>
            {deleteBlockedReason && (
              <span id={reasonId} className="visually-hidden">
                {deleteBlockedReason}
              </span>
            )}
          </span>
        </>
      )}

      {confirming && (
        <div role="group" aria-labelledby={titleId} className="category-confirm">
          <h4 id={titleId} className="category-confirm-title">
            Excluir a categoria “{category.name}”?
          </h4>
          <p>Esta ação não pode ser desfeita.</p>
          <div className="category-confirm-actions">
            <Button
              type="button"
              variant="destructive"
              className={WRAPS}
              disabled={busy}
              onClick={onConfirmDelete}
            >
              {deleting ? 'Excluindo…' : 'Confirmar exclusão'}
            </Button>
            <Button
              type="button"
              variant="outline"
              className={WRAPS}
              disabled={busy}
              aria-label="Cancelar exclusão"
              data-focus={`cancel-${category.id}`}
              onClick={onCancelDelete}
            >
              Cancelar
            </Button>
          </div>
        </div>
      )}

      {feedback && (
        <div className="category-feedback">
          <SettingsFeedback kind={feedback.kind}>{feedback.text}</SettingsFeedback>
        </div>
      )}
    </li>
  )
}

export default function CategoryManager() {
  const queryClient = useQueryClient()
  const id = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const categories = useCategories()
  const create = useCreateCategory()
  const rename = useRenameCategory()
  const remove = useDeleteCategory()

  const [name, setName] = useState('')
  const [type, setType] = useState<TransactionType>('EXPENSE')
  const [editing, setEditing] = useState<{ id: number; draft: string } | null>(null)
  const [confirmingId, setConfirmingId] = useState<number | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [pendingFocus, setPendingFocus] = useState<string | null>(null)
  // Categories the server refused to delete because they hold transactions: the
  // delete button says so instead of offering a second try that cannot work.
  const [blocked, setBlocked] = useState<Record<number, string>>({})

  const busy = create.isPending || rename.isPending || remove.isPending

  // The focus target may only exist after the render that asked for it.
  useEffect(() => {
    if (!pendingFocus) {
      return
    }
    const target = rootRef.current?.querySelector<HTMLElement>(`[data-focus="${pendingFocus}"]`)
    if (target) {
      target.focus()
      setPendingFocus(null)
    }
  }, [pendingFocus, categories.data])

  // Anything but a list is shown as empty: the screen must outlive an odd answer.
  const list: Category[] = Array.isArray(categories.data) ? categories.data : []

  function fail(error: unknown, focus: string, anchor: Anchor) {
    setFeedback({ kind: 'error', text: messageOf(error), anchor })
    setPendingFocus(focus)
    if (error instanceof ApiError && error.status === 404) {
      // Gone elsewhere: re-read so the row stops being offered.
      void queryClient.invalidateQueries({ queryKey: ['categories'] })
    }
  }

  function handleCreate(event: FormEvent) {
    event.preventDefault()
    if (busy) {
      return
    }
    const trimmed = name.trim()
    if (trimmed === '') {
      setFeedback({ kind: 'error', text: 'Informe o nome da categoria.', anchor: { at: 'form' } })
      setPendingFocus('add-name')
      return
    }
    setFeedback(null)
    create.mutate(
      { name: trimmed, type },
      {
        onSuccess: () => {
          setName('')
          setFeedback({
            kind: 'saved',
            text: `Categoria “${trimmed}” criada.`,
            anchor: { at: 'form' },
          })
          setPendingFocus('add-name')
        },
        onError: (error) => fail(error, 'add-name', { at: 'form' }),
      },
    )
  }

  function startRename(category: Category) {
    setFeedback(null)
    setConfirmingId(null)
    setEditing({ id: category.id, draft: category.name })
    setPendingFocus(`edit-${category.id}`)
  }

  function cancelRename(category: Category) {
    setEditing(null)
    setPendingFocus(`rename-${category.id}`)
  }

  function saveRename(category: Category) {
    if (!editing || busy) {
      return
    }
    const trimmed = editing.draft.trim()
    const anchor: Anchor = { at: 'row', id: category.id, type: category.type }
    if (trimmed === '') {
      setFeedback({ kind: 'error', text: 'Informe o nome da categoria.', anchor })
      setPendingFocus(`edit-${category.id}`)
      return
    }
    if (trimmed === category.name) {
      cancelRename(category)
      return
    }
    setFeedback(null)
    rename.mutate(
      { id: category.id, name: trimmed, type: category.type, active: category.active },
      {
        onSuccess: () => {
          setEditing(null)
          setFeedback({
            kind: 'saved',
            text: `Categoria renomeada para “${trimmed}”.`,
            anchor,
          })
          setPendingFocus(`rename-${category.id}`)
        },
        onError: (error) => fail(error, `edit-${category.id}`, anchor),
      },
    )
  }

  function startDelete(category: Category) {
    setFeedback(null)
    setEditing(null)
    setConfirmingId(category.id)
    setPendingFocus(`cancel-${category.id}`)
  }

  function cancelDelete(category: Category) {
    setConfirmingId(null)
    setPendingFocus(`delete-${category.id}`)
  }

  function confirmDelete(category: Category) {
    if (busy) {
      return
    }
    setFeedback(null)
    remove.mutate(category.id, {
      onSuccess: () => {
        setConfirmingId(null)
        // The row is gone, so the answer and the focus both go to the heading
        // of the list it was in.
        setFeedback({
          kind: 'saved',
          text: `Categoria “${category.name}” excluída.`,
          anchor: { at: 'group', type: category.type },
        })
        setPendingFocus(`group-${category.type}`)
      },
      onError: (error) => {
        // A refusal (in use, not found) keeps the row; the choice is over.
        setConfirmingId(null)
        if (error instanceof ApiError && error.code === 'CATEGORY_HAS_TRANSACTIONS') {
          setBlocked((state) => ({ ...state, [category.id]: BLOCKED_REASON }))
        }
        // A 404 means the row is about to disappear: focus goes to the heading
        // of its list, which stays, instead of to a button that is about to go.
        const gone = error instanceof ApiError && error.status === 404
        fail(error, gone ? `group-${category.type}` : `delete-${category.id}`, {
          at: 'row',
          id: category.id,
          type: category.type,
        })
      },
    })
  }

  /** A row that vanished (gone elsewhere) leaves its message under its list. */
  function placeOf(item: Feedback | null): Feedback | null {
    if (item && item.anchor.at === 'row') {
      const { id: rowId, type: rowType } = item.anchor
      if (!list.some((category) => category.id === rowId)) {
        return { ...item, anchor: { at: 'group', type: rowType } }
      }
    }
    return item
  }
  const placed = placeOf(feedback)
  const formFeedback = placed?.anchor.at === 'form' ? placed : null

  return (
    <div className="category-manager" ref={rootRef} data-kit="">
      {categories.isError ? (
        <ErrorState error={categories.error} onRetry={() => categories.refetch()} />
      ) : categories.isPending ? (
        <LoadingCards variant="rows" count={4} />
      ) : (
        <>
          <div className="category-add">
            <form className="category-form" onSubmit={handleCreate} noValidate>
              <div className="category-form-name">
                <FormField label="Nome da nova categoria">
                  <Input
                    value={name}
                    maxLength={MAX_NAME_LENGTH}
                    autoComplete="off"
                    data-focus="add-name"
                    onChange={(event) => setName(event.target.value)}
                  />
                </FormField>
              </div>
              <div className="category-form-type">
                <FormField label="Tipo">
                  <NativeSelect
                    className="w-full"
                    value={type}
                    onChange={(event) => setType(event.target.value as TransactionType)}
                  >
                    <NativeSelectOption value="EXPENSE">Despesa</NativeSelectOption>
                    <NativeSelectOption value="INCOME">Receita</NativeSelectOption>
                  </NativeSelect>
                </FormField>
              </div>
              <Button type="submit" className={cn(WRAPS, 'category-form-submit')} disabled={busy}>
                {create.isPending ? 'Adicionando…' : 'Adicionar categoria'}
              </Button>
            </form>
            {formFeedback && (
              <SettingsFeedback kind={formFeedback.kind}>{formFeedback.text}</SettingsFeedback>
            )}
          </div>

          {GROUPS.map((group) => {
            const items = list.filter((category) => category.type === group.type)
            const titleId = `${id}-${group.type}`
            const defaults = items.filter((category) => category.isDefault).length
            const groupFeedback =
              placed?.anchor.at === 'group' && placed.anchor.type === group.type ? placed : null
            return (
              <div key={group.type} role="group" aria-labelledby={titleId} className="category-group">
                <div className="category-group-head">
                  <h3
                    id={titleId}
                    className="category-group-title"
                    tabIndex={-1}
                    data-focus={`group-${group.type}`}
                  >
                    {group.title}
                  </h3>
                  <span className="category-count">{captionOf(items.length, defaults)}</span>
                </div>
                {groupFeedback && (
                  <SettingsFeedback kind={groupFeedback.kind}>{groupFeedback.text}</SettingsFeedback>
                )}
                {items.length === 0 ? (
                  <p className="category-empty">
                    Nenhuma categoria de {group.noun}. Use o formulário acima para criar a primeira.
                  </p>
                ) : (
                  <ul className="category-list">
                    {items.map((category) => (
                      <CategoryRow
                        key={category.id}
                        category={category}
                        busy={busy}
                        editing={editing?.id === category.id}
                        draft={editing?.id === category.id ? editing.draft : ''}
                        confirming={confirmingId === category.id}
                        deleting={remove.isPending && confirmingId === category.id}
                        renaming={rename.isPending && editing?.id === category.id}
                        deleteBlockedReason={blocked[category.id] ?? null}
                        markOwn={defaults > 0 && defaults < items.length}
                        feedback={
                          placed?.anchor.at === 'row' && placed.anchor.id === category.id
                            ? placed
                            : null
                        }
                        onDraftChange={(value) =>
                          setEditing((state) => state && { ...state, draft: value })
                        }
                        onStartRename={() => startRename(category)}
                        onSaveRename={() => saveRename(category)}
                        onCancelRename={() => cancelRename(category)}
                        onStartDelete={() => startDelete(category)}
                        onConfirmDelete={() => confirmDelete(category)}
                        onCancelDelete={() => cancelDelete(category)}
                      />
                    ))}
                  </ul>
                )}
              </div>
            )
          })}
        </>
      )}
    </div>
  )
}
