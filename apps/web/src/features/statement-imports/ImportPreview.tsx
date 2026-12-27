import { useMemo, useState } from 'react'
import { Pencil, Settings2, Undo2 } from 'lucide-react'
import ConfirmDialog from '../../components/ConfirmDialog'
import Money from '../../components/Money'
import { errorMessage } from '../../components/states'
import { formatDate } from '../../lib/format'
import { currencyLabel } from '../../lib/money'
import { useCategories } from '../shared/api'
import { useIsImporting, usePatchItem, useRefusedItemSaves, useUndoItem } from './api'
import CategoryRuleManager from './CategoryRuleManager'
import ConfirmImportSection from './ConfirmImportSection'
import DuplicateReview from './DuplicateReview'
import ImportCurrencyNotice from './ImportCurrencyNotice'
import ImportItemEditor from './ImportItemEditor'
import { itemDisplayState, isUncategorized } from './item-state'
import { longWordClass } from './long-word'
import {
  DUPLICATE_STATUS_LABELS,
  RULE_CONFIDENCE_LABELS,
  type BatchDetail,
  type StatementItem,
} from './types'

interface ImportPreviewProps {
  batch: BatchDetail
}

type ItemFilter =
  | 'ALL'
  | 'READY'
  | 'UNCATEGORIZED'
  | 'DUPLICATE'
  | 'EXCLUDED'
  | 'INVALID'
  | 'IMPORTED'
  | 'FAILED'
  | 'UNDONE'

function matchesFilter(item: StatementItem, filter: ItemFilter): boolean {
  switch (filter) {
    case 'ALL':
      return true
    case 'READY':
      return item.importable
    case 'UNCATEGORIZED':
      return isUncategorized(item)
    case 'DUPLICATE':
      return item.duplicateStatus !== 'UNIQUE'
    case 'EXCLUDED':
      return itemDisplayState(item).key === 'EXCLUDED'
    case 'INVALID':
      return item.status === 'INVALID'
    case 'IMPORTED':
      return item.status === 'IMPORTED'
    case 'FAILED':
      return item.status === 'FAILED'
    case 'UNDONE':
      return item.status === 'UNDONE'
  }
}

interface FilterChip {
  filter: ItemFilter
  count: number
  one: string
  many: string
  /** Always shown, even at zero: "0 prontos" is information. */
  always?: boolean
}

/** Whether the row still accepts pre-confirmation edits. */
function editable(batch: BatchDetail, item: StatementItem): boolean {
  const batchEditable =
    batch.status === 'PREVIEW_READY' || batch.status === 'PARTIALLY_COMPLETED'
  return batchEditable && item.status !== 'IMPORTED' && item.status !== 'UNDONE'
}

function signedAmount(item: StatementItem): number | null {
  if (item.amount === null) {
    return null
  }
  return item.type === 'EXPENSE' ? -item.amount : item.amount
}

/**
 * Review workbench of a parsed batch: totals, filters, inclusion control,
 * per-item category assignment, duplicate review and item editing. The
 * confirmation section creates the real transactions; its button stays at the
 * bottom of the window.
 */
export default function ImportPreview({ batch }: ImportPreviewProps) {
  const [filter, setFilter] = useState<ItemFilter>('ALL')
  const [search, setSearch] = useState('')
  const [editingItem, setEditingItem] = useState<StatementItem | null>(null)
  const [reviewingItem, setReviewingItem] = useState<StatementItem | null>(null)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [undoingItem, setUndoingItem] = useState<StatementItem | null>(null)
  // The acknowledgement is scoped to the destination it was given for. Keeping
  // the account id rather than a boolean means changing the account clears the
  // consent by construction: the assumption the user agreed to no longer holds.
  const [acknowledgedFor, setAcknowledgedFor] = useState<number | null>(null)
  const acknowledged = acknowledgedFor === batch.accountId
  // A currency still to be confirmed blocks the import, so it is asked above the rows.
  const asksCurrency =
    batch.currency.currencyAcknowledgementRequired &&
    (batch.status === 'PREVIEW_READY' || batch.status === 'PARTIALLY_COMPLETED')
  const patchItem = usePatchItem()
  // A change made during the import could miss it, so rows are closed meanwhile.
  const importing = useIsImporting()
  // An open dialog already shows the refusal of its own row.
  const refusedSaves = useRefusedItemSaves(batch.id).filter(
    ({ itemId }) => itemId !== editingItem?.id && itemId !== reviewingItem?.id,
  )
  const undoItem = useUndoItem()
  const incomeCategories = useCategories('INCOME')
  const expenseCategories = useCategories('EXPENSE')

  const totals = batch.totals
  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase()
    return batch.items.filter(
      (item) =>
        matchesFilter(item, filter) &&
        (term === '' || (item.description ?? '').toLowerCase().includes(term)),
    )
  }, [batch.items, filter, search])

  const bulkTargets = filtered.filter((item) => editable(batch, item))

  // Counts come from the backend's totals; the row pills are read from the same
  // item fields those totals are built from, so the two always agree.
  const chips: FilterChip[] = [
    { filter: 'ALL', count: totals.totalRows, one: 'lançamento', many: 'lançamentos', always: true },
    { filter: 'READY', count: totals.includedPendingCount, one: 'pronto', many: 'prontos', always: true },
    {
      filter: 'UNCATEGORIZED',
      count: totals.unmappedCategoryCount,
      one: 'sem categoria',
      many: 'sem categoria',
      always: true,
    },
    {
      filter: 'DUPLICATE',
      count:
        totals.exactDuplicateCount + totals.possibleDuplicateCount + totals.withinFileDuplicateCount,
      one: 'duplicata',
      many: 'duplicatas',
      always: true,
    },
    { filter: 'EXCLUDED', count: totals.excludedCount, one: 'excluído', many: 'excluídos', always: true },
    { filter: 'INVALID', count: totals.invalidCount, one: 'inválido', many: 'inválidos' },
    { filter: 'IMPORTED', count: totals.importedCount, one: 'importado', many: 'importados' },
    { filter: 'FAILED', count: totals.failedCount, one: 'com falha', many: 'com falha' },
    { filter: 'UNDONE', count: totals.undoneCount, one: 'desfeito', many: 'desfeitos' },
  ]

  async function setIncludedForFiltered(included: boolean) {
    // Sequential on purpose: bounded row count and honest error surfacing.
    for (const item of bulkTargets) {
      if (item.included !== included) {
        await patchItem.mutateAsync({ batchId: batch.id, itemId: item.id, patch: { included } })
      }
    }
  }

  function rowName(itemId: number): string {
    const item = batch.items.find((candidate) => candidate.id === itemId)
    return item?.description ?? `Linha ${item?.sourceIndex ?? itemId}`
  }

  function categoriesFor(item: StatementItem) {
    return (item.type === 'INCOME' ? incomeCategories.data : expenseCategories.data) ?? []
  }

  /** A row closed for edits writes the name straight in the cell. */
  function categoryCellClass(item: StatementItem) {
    const long = editable(batch, item) ? undefined : longWordClass(item.selectedCategoryName)
    return long ? `si-c-category ${long}` : 'si-c-category'
  }

  function renderCategoryCell(item: StatementItem) {
    if (!editable(batch, item)) {
      return item.selectedCategoryName ?? '—'
    }
    return (
      <div className="si-category-cell">
        <select
          className={`select si-select si-category-select${isUncategorized(item) ? ' is-missing' : ''}`}
          aria-label={`Categoria de ${item.description ?? `linha ${item.sourceIndex}`}`}
          value={item.selectedCategoryId !== null ? String(item.selectedCategoryId) : ''}
          disabled={importing}
          // The closed select may cut a long name.
          title={item.selectedCategoryName ?? undefined}
          onChange={(event) =>
            patchItem.mutate({
              batchId: batch.id,
              itemId: item.id,
              patch: { selectedCategoryId: Number(event.target.value) },
            })
          }
        >
          <option value="" disabled>
            Categoria
          </option>
          {categoriesFor(item)
            .filter((category) => category.active)
            .map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
        </select>
        {item.suggestedCategoryName && item.matchedRulePattern && (
          <span className="si-rule-hint">
            Sugerida pela regra “{item.matchedRulePattern}”
            {item.ruleConfidence &&
              ` (confiança ${RULE_CONFIDENCE_LABELS[item.ruleConfidence].toLowerCase()})`}
          </span>
        )}
      </div>
    )
  }

  function renderDuplicate(item: StatementItem) {
    if (item.duplicateStatus === 'UNIQUE') {
      // Nothing to decide: said to assistive technology, not drawn on every row.
      return <span className="visually-hidden">{DUPLICATE_STATUS_LABELS.UNIQUE}</span>
    }
    const badgeClass =
      item.duplicateStatus === 'POSSIBLE_DUPLICATE' ? 'badge-warning' : 'badge-negative'
    // The button is the 44px target; the badge inside is only how it looks.
    return (
      <button
        type="button"
        className="si-badge-button"
        disabled={importing}
        onClick={() => setReviewingItem(item)}
      >
        <span className={`badge ${badgeClass}${item.duplicateOverride ? ' si-badge-override' : ''}`}>
          {/* One run of text: the pill is a flex row, so loose parts would be columns. */}
          <span>
            {DUPLICATE_STATUS_LABELS[item.duplicateStatus]}
            {item.duplicateStatus === 'POSSIBLE_DUPLICATE' && !item.duplicateOverride && (
              <span className="visually-hidden">. Requer decisão: revisar</span>
            )}
            {item.duplicateOverride && ' · importar mesmo assim'}
          </span>
        </span>
      </button>
    )
  }

  function renderStatusCell(item: StatementItem) {
    // The pill is what the API says about this row, never a default "Pronto".
    const state = itemDisplayState(item)
    const message = item.validationMessage ?? item.resultMessage
    return (
      <div className="si-status-cell">
        <span className={`badge ${state.badge}`}>{state.label}</span>
        {message && item.status !== 'IMPORTED' && (
          <span className="si-status-message">{message}</span>
        )}
        {renderDuplicate(item)}
      </div>
    )
  }

  return (
    <>
      <h2 className="visually-hidden">Pré-visualização e revisão dos lançamentos</h2>
      {asksCurrency && (
        <ImportCurrencyNotice
          currency={batch.currency}
          format={batch.format}
          accountName={batch.accountName}
          acknowledged={acknowledged}
          onAcknowledgedChange={(next) => setAcknowledgedFor(next ? batch.accountId : null)}
        />
      )}
      {/* Four figures read as a ruled line of the ledger, not four cards. */}
      <div className="si-summary">
        <div className="stat-card">
          <span className="stat-label">Lançamentos no arquivo</span>
          <span className="stat-value t-figure">{totals.totalRows}</span>
          <span className="stat-footnote">
            {totals.invalidCount > 0
              ? `${totals.invalidCount} inválido(s)`
              : 'Todos lidos com sucesso'}
          </span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Prontos para importar</span>
          <span className="stat-value t-figure">{totals.includedPendingCount}</span>
          <span className="stat-footnote">
            {totals.unmappedCategoryCount > 0
              ? `${totals.unmappedCategoryCount} sem categoria`
              : 'Categorias completas'}
          </span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Duplicatas</span>
          <span className="stat-value t-figure">
            {totals.exactDuplicateCount +
              totals.possibleDuplicateCount +
              totals.withinFileDuplicateCount}
          </span>
          <span className="stat-footnote">
            {totals.possibleDuplicateCount === 0
              ? 'Nenhuma decisão pendente'
              : totals.possibleDuplicateCount === 1
                ? '1 exige decisão'
                : `${totals.possibleDuplicateCount} exigem decisão`}
          </span>
        </div>
        <div className="stat-card">
          <span className="stat-label">Efeito pendente na conta</span>
          <span className="visually-hidden">{currencyLabel(totals.currency)}</span>
          <span className="stat-value t-figure">
            <Money value={totals.pendingNetEffect} currency={totals.currency} signed />
          </span>
          <span className="stat-footnote">
            +<Money value={totals.pendingIncomeTotal} currency={totals.currency} /> · −
            <Money value={totals.pendingExpenseTotal} currency={totals.currency} />
          </span>
        </div>
      </div>

      <div className="si-toolbar">
        {/* The situation filters double as the labelled counts: each says how
            many rows are in that state, in the same words as the row pills. */}
        <div className="si-chips" role="group" aria-label="Filtrar lançamentos por situação">
          {chips
            .filter((chip) => chip.always || chip.count > 0)
            .map((chip) => (
              <button
                key={chip.filter}
                type="button"
                className={`si-chip si-chip-${chip.filter.toLowerCase()}`}
                aria-pressed={filter === chip.filter}
                data-attention={chip.filter === 'UNCATEGORIZED' && chip.count > 0 ? '' : undefined}
                onClick={() => setFilter(chip.filter)}
              >
                <span className="si-chip-n">{chip.count}</span>{' '}
                {chip.count === 1 ? chip.one : chip.many}
              </button>
            ))}
        </div>
        <div className="si-tools">
          <input
            className="input si-search"
            type="search"
            placeholder="Buscar descrição…"
            aria-label="Buscar por descrição"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {/* Inclusion is one decision with two outcomes, so it is one joined
              control; the category rules are a different job and stand apart. */}
          <div className="si-bulk" role="group" aria-label="Aplicar aos lançamentos visíveis">
            <button
              type="button"
              className="btn btn-ghost"
              disabled={patchItem.isPending || importing || bulkTargets.length === 0}
              onClick={() => void setIncludedForFiltered(true)}
            >
              Incluir visíveis
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={patchItem.isPending || importing || bulkTargets.length === 0}
              onClick={() => void setIncludedForFiltered(false)}
            >
              Excluir visíveis
            </button>
          </div>
          <button type="button" className="btn btn-secondary" onClick={() => setRulesOpen(true)}>
            <Settings2 size={16} aria-hidden="true" />
            Regras de categoria
          </button>
        </div>
      </div>

      {refusedSaves.map(({ itemId, error }) => (
        <p key={itemId} className="field-error si-refusal" role="alert">
          {rowName(itemId)}: {errorMessage(error)}
        </p>
      ))}
      {/* Stays mounted when closed: a rule refused afterwards is shown here. */}
      <CategoryRuleManager open={rulesOpen} onClose={() => setRulesOpen(false)} />

      {/* The box whose width picks one row or one card per transaction. */}
      <div className="si-items-box">
        <div className="table-wrap sticky si-ledger si-items">
          <table className="data reflow si-table">
            <caption className="visually-hidden">Lançamentos do extrato</caption>
            <thead>
              <tr>
                <th scope="col">Incluir</th>
                <th scope="col">Data</th>
                <th scope="col">Descrição</th>
                <th scope="col" data-numeric>
                  Valor ({totals.currency})
                </th>
                <th scope="col">Categoria</th>
                <th scope="col">Situação</th>
                <th scope="col">
                  <span className="visually-hidden">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((item) => (
                <tr key={item.id} className={item.included ? undefined : 'si-row-excluded'}>
                  <td className="si-c-include">
                    <input
                      type="checkbox"
                      aria-label={`Incluir ${item.description ?? `linha ${item.sourceIndex}`}`}
                      checked={item.included}
                      disabled={!editable(batch, item) || patchItem.isPending || importing}
                      onChange={(event) =>
                        patchItem.mutate({
                          batchId: batch.id,
                          itemId: item.id,
                          patch: { included: event.target.checked },
                        })
                      }
                    />
                  </td>
                  <td className="si-c-date" data-secondary>
                    {formatDate(item.postedDate)}
                  </td>
                  <td className="si-description">
                    {item.description ?? '—'}
                    {item.memo && <span className="si-memo">{item.memo}</span>}
                  </td>
                  <td data-numeric>
                    {/* Only income is tinted; the sign and currency say the rest. */}
                    <Money
                      value={signedAmount(item)}
                      currency={item.currency}
                      signed={item.type === 'INCOME'}
                    />
                  </td>
                  <td className={categoryCellClass(item)}>{renderCategoryCell(item)}</td>
                  <td className="si-c-status">{renderStatusCell(item)}</td>
                  <td data-actions>
                    <div className="si-actions">
                      {editable(batch, item) && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          onClick={() => setEditingItem(item)}
                          disabled={importing}
                          aria-label={`Editar ${item.description ?? `linha ${item.sourceIndex}`}`}
                        >
                          <Pencil size={16} aria-hidden="true" />
                        </button>
                      )}
                      {item.status === 'IMPORTED' && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          onClick={() => setUndoingItem(item)}
                          disabled={undoItem.isPending}
                          aria-label={`Desfazer importação de ${item.description ?? `linha ${item.sourceIndex}`}`}
                        >
                          <Undo2 size={16} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {filtered.length === 0 && (
                <tr>
                  <td colSpan={7} className="si-empty-row">
                    Nenhum lançamento corresponde ao filtro.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <ConfirmImportSection
        batch={batch}
        acknowledged={acknowledged}
        onAcknowledgedChange={(next) => setAcknowledgedFor(next ? batch.accountId : null)}
      />

      {undoItem.isError && (
        <p className="field-error" role="alert">
          {errorMessage(undoItem.error)}
        </p>
      )}

      {editingItem && (
        <ImportItemEditor
          batchId={batch.id}
          item={editingItem}
          onClose={() => setEditingItem(null)}
        />
      )}
      {undoingItem && (
        <ConfirmDialog
          open
          title="Desfazer este lançamento"
          message={`A transação criada para “${undoingItem.description ?? `linha ${undoingItem.sourceIndex}`}” será removida da conta e o efeito financeiro desaparece. O registro da importação permanece para auditoria.`}
          confirmLabel="Desfazer lançamento"
          danger
          busy={undoItem.isPending}
          onConfirm={() =>
            undoItem.mutate(
              { batchId: batch.id, itemId: undoingItem.id },
              { onSettled: () => setUndoingItem(null) },
            )
          }
          onCancel={() => setUndoingItem(null)}
        />
      )}
      {reviewingItem && (
        <DuplicateReview
          batchId={batch.id}
          item={reviewingItem}
          accountName={batch.accountName}
          onClose={() => setReviewingItem(null)}
        />
      )}
    </>
  )
}
