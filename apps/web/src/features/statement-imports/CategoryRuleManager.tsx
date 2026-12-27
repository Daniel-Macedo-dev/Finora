import { useRef, useState, type FormEvent } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import ConfirmDialog from '../../components/ConfirmDialog'
import Dialog, { DialogCancelButton } from '../../components/Dialog'
import { useFooterBusy } from '../../components/dialogBusy'
import { UnconfirmedNote } from '../../components/FormActions'
import FormField from '../../components/FormField'
import { placeRefusals, type Refusal } from '../../components/useRecordConfirmation'
import { EmptyState, ErrorState, LoadingCards, writeFailure } from '../../components/states'
import { useAccounts, useCategories } from '../shared/api'
import {
  useCategoryRules,
  useCreateCategoryRule,
  useDeleteCategoryRule,
  useUpdateCategoryRule,
} from './api'
import { longWordClass } from './long-word'
import {
  RULE_FIELD_LABELS,
  RULE_OPERATION_LABELS,
  type CategoryRule,
  type CategoryRuleField,
  type CategoryRuleOperation,
  type CategoryRuleRequest,
  type TransactionType,
} from './types'

interface CategoryRuleManagerProps {
  /** Closed, only the refusals not yet dealt with are rendered, in place. */
  open?: boolean
  onClose: () => void
}

/** The id of an existing rule, or 'new' for one that was being created. */
type RuleKey = number | 'new'

/** The shared refusal shape: its `id` is a RuleKey, so a list can place it. */
type RuleRefusal = Refusal<{ key: number; pattern: string; outcome: string }>

/** Brings a message that lands below the fold into view, moving only if needed. */
function reveal(node: HTMLElement | null) {
  node?.scrollIntoView?.({ block: 'nearest' })
}

function RefusalList({ refusals, inRow }: { refusals: RuleRefusal[]; inRow?: boolean }) {
  return refusals.map(({ record, error }) => (
    <p
      key={record.key}
      ref={inRow ? reveal : undefined}
      className="field-error si-refusal"
      role="alert"
    >
      {writeFailure(`Regra “${record.pattern}” ${record.outcome}`, `Regra “${record.pattern}”`, error)}
    </p>
  ))
}

interface RuleFormProps {
  initial: CategoryRule | null
  busy: boolean
  /** The pending request is this form's own, not another rule's. */
  saving: boolean
  /** Refusals of the rule in this form. */
  refusals: RuleRefusal[]
  onAttempt: () => void
  onSubmit: (request: CategoryRuleRequest) => void
  onCancel: () => void
}

function RuleForm({
  initial,
  busy,
  saving,
  refusals,
  onAttempt,
  onSubmit,
  onCancel,
}: RuleFormProps) {
  const [transactionType, setTransactionType] = useState<TransactionType>(
    initial?.transactionType ?? 'EXPENSE',
  )
  const [matchField, setMatchField] = useState<CategoryRuleField>(
    initial?.matchField ?? 'DESCRIPTION',
  )
  const [operation, setOperation] = useState<CategoryRuleOperation>(
    initial?.operation ?? 'CONTAINS',
  )
  const [pattern, setPattern] = useState(initial?.pattern ?? '')
  const [categoryId, setCategoryId] = useState(
    initial ? String(initial.categoryId) : '',
  )
  const [accountId, setAccountId] = useState(
    initial?.accountId !== null && initial?.accountId !== undefined
      ? String(initial.accountId)
      : '',
  )
  const [priority, setPriority] = useState(String(initial?.priority ?? 100))
  const [active, setActive] = useState(initial?.active ?? true)
  const [localError, setLocalError] = useState<string | null>(null)

  const categories = useCategories(transactionType)
  const accounts = useAccounts()
  const categoryOptions = (categories.data ?? []).filter((category) => category.active)
  const accountOptions = (accounts.data ?? []).filter((account) => !account.archived)
  const { unconfirmed } = useFooterBusy(saving)

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    onAttempt()
    if (!pattern.trim() || !categoryId) {
      setLocalError('Informe o texto da regra e a categoria.')
      return
    }
    const parsedPriority = Number(priority)
    if (!Number.isInteger(parsedPriority) || parsedPriority < 0 || parsedPriority > 1000) {
      setLocalError('A prioridade deve estar entre 0 e 1000.')
      return
    }
    setLocalError(null)
    onSubmit({
      transactionType,
      matchField,
      operation,
      pattern: pattern.trim(),
      categoryId: Number(categoryId),
      accountId: accountId ? Number(accountId) : null,
      priority: parsedPriority,
      active,
    })
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      <div className="form-columns">
        <FormField label="Tipo">
          <select
            className="select"
            value={transactionType}
            onChange={(event) => {
              setTransactionType(event.target.value as TransactionType)
              setCategoryId('')
            }}
          >
            <option value="EXPENSE">Despesa</option>
            <option value="INCOME">Receita</option>
          </select>
        </FormField>
        <FormField label="Campo comparado">
          <select
            className="select"
            value={matchField}
            onChange={(event) => setMatchField(event.target.value as CategoryRuleField)}
          >
            {Object.entries(RULE_FIELD_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Operação">
          <select
            className="select"
            value={operation}
            onChange={(event) => setOperation(event.target.value as CategoryRuleOperation)}
          >
            {Object.entries(RULE_OPERATION_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </FormField>
      </div>

      <FormField
        label="Texto da regra"
        hint="Comparação de texto simples e determinística — sem inteligência artificial."
      >
        <input
          className="input"
          value={pattern}
          onChange={(event) => setPattern(event.target.value)}
          maxLength={200}
          required
        />
      </FormField>

      <div className="form-columns">
        <FormField label="Categoria">
          <select
            className="select"
            value={categoryId}
            onChange={(event) => setCategoryId(event.target.value)}
            required
            // The closed select may cut a long name.
            title={categoryOptions.find((category) => String(category.id) === categoryId)?.name}
          >
            <option value="">Escolha a categoria</option>
            {categoryOptions.map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Conta (opcional)" hint="Regra de conta vence a regra geral.">
          <select
            className="select"
            value={accountId}
            onChange={(event) => setAccountId(event.target.value)}
            title={accountOptions.find((account) => String(account.id) === accountId)?.name}
          >
            <option value="">Todas as contas</option>
            {accountOptions.map((account) => (
              <option key={account.id} value={account.id}>
                {account.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField label="Prioridade" hint="Maior prioridade vence (0 a 1000).">
          <input
            className="input"
            type="number"
            min={0}
            max={1000}
            value={priority}
            onChange={(event) => setPriority(event.target.value)}
          />
        </FormField>
      </div>

      <div className="field">
        <label className="si-check" htmlFor="si-rule-active">
          <input
            id="si-rule-active"
            type="checkbox"
            checked={active}
            onChange={(event) => setActive(event.target.checked)}
          />
          Regra ativa
        </label>
      </div>

      {localError && (
        <p className="field-error" role="alert">
          {localError}
        </p>
      )}
      <RefusalList refusals={refusals} />

      <div className="form-footer">
        {unconfirmed && <UnconfirmedNote />}
        <DialogCancelButton onCancel={onCancel} disabled={busy && !unconfirmed} />
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {saving ? 'Salvando…' : initial ? 'Salvar regra' : 'Criar regra'}
        </button>
      </div>
    </form>
  )
}

/**
 * Management of the user's deterministic category-mapping rules: list with
 * usage counters, activate/deactivate, edit, delete and create.
 */
export default function CategoryRuleManager({ open = true, onClose }: CategoryRuleManagerProps) {
  const rules = useCategoryRules(open)
  const createRule = useCreateCategoryRule()
  const updateRule = useUpdateCategoryRule()
  const deleteRule = useDeleteCategoryRule()
  // A new object each time a form opens, so a late answer can tell whether the
  // form that sent the request is still the one on screen.
  const [form, setForm] = useState<{ rule: CategoryRule | null } | null>(null)
  const [sentForm, setSentForm] = useState<typeof form>(null)
  // The rule whose removal is being asked about.
  const [removing, setRemoving] = useState<CategoryRule | null>(null)
  // Kept here, not read from the mutations: those only follow their last call.
  const [refusals, setRefusals] = useState<RuleRefusal[]>([])
  const refusalCount = useRef(0)

  function forget(id: RuleKey) {
    setRefusals((current) => current.filter((refusal) => refusal.id !== id))
  }

  function refused(id: RuleKey, pattern: string, outcome: string) {
    return (error: unknown) => {
      refusalCount.current += 1
      const record = { key: refusalCount.current, pattern, outcome }
      setRefusals((current) => [...current, { id, record, error }])
    }
  }

  const formKey: RuleKey | null = form === null ? null : (form.rule?.id ?? 'new')

  function openForm(rule: CategoryRule | null) {
    forget(rule?.id ?? 'new')
    setForm({ rule })
  }

  function closeForm() {
    if (formKey !== null) {
      // Left without its answer: that save does not hold the next form.
      if (sentForm === form) (form?.rule ? updateRule : createRule).reset()
      forget(formKey)
      setForm(null)
    }
  }

  function close() {
    closeForm()
    setRemoving(null)
    onClose()
  }

  function submit(request: CategoryRuleRequest) {
    const sent = form
    const editing = sent?.rule
    setSentForm(sent)
    const answer = editing
      ? updateRule.mutateAsync({ id: editing.id, request })
      : createRule.mutateAsync(request)
    void answer.then(
      () => setForm((current) => (current === sent ? null : current)),
      refused(
        editing?.id ?? 'new',
        editing?.pattern ?? request.pattern,
        editing ? 'não foi salva' : 'não foi criada',
      ),
    )
  }

  function toRequest(rule: CategoryRule): CategoryRuleRequest {
    return {
      transactionType: rule.transactionType,
      accountId: rule.accountId,
      matchField: rule.matchField,
      operation: rule.operation,
      pattern: rule.pattern,
      categoryId: rule.categoryId,
      priority: rule.priority,
      active: rule.active,
    }
  }

  function toggleActive(rule: CategoryRule) {
    forget(rule.id)
    void updateRule
      .mutateAsync({ id: rule.id, request: { ...toRequest(rule), active: !rule.active } })
      .catch(
        refused(rule.id, rule.pattern, rule.active ? 'não foi desativada' : 'não foi ativada'),
      )
  }

  function removeRule(rule: CategoryRule) {
    forget(rule.id)
    void deleteRule
      .mutateAsync(rule.id)
      .catch(refused(rule.id, rule.pattern, 'não foi excluída'))
  }

  if (!open) {
    return <RefusalList refusals={refusals} />
  }

  const busy = createRule.isPending || updateRule.isPending
  const placed = placeRefusals(
    refusals,
    rules.isSuccess ? rules.data.map((rule) => rule.id) : [],
  )

  return (
    <Dialog open title="Regras de categoria" onClose={close} wide>
      {form ? (
        <>
          <RefusalList refusals={refusals.filter((refusal) => refusal.id !== formKey)} />
          <RuleForm
            initial={form.rule}
            busy={busy}
            saving={busy && sentForm === form}
            refusals={refusals.filter((refusal) => refusal.id === formKey)}
            onAttempt={() => forget(form.rule?.id ?? 'new')}
            onSubmit={submit}
            onCancel={closeForm}
          />
        </>
      ) : (
        <>
          <p className="si-intro">
            As regras aplicam categorias automaticamente aos lançamentos importados, por
            comparação de texto determinística. Regras de conta específica e maior prioridade
            vencem.
          </p>

          <RefusalList refusals={placed.unlisted} />

          {rules.isPending ? (
            <LoadingCards count={2} height={60} />
          ) : rules.isError ? (
            <ErrorState error={rules.error} onRetry={() => rules.refetch()} />
          ) : (rules.data ?? []).length === 0 ? (
            <EmptyState
              title="Nenhuma regra ainda"
              description="Crie regras para categorizar automaticamente os próximos extratos."
            />
          ) : (
            <div className="table-wrap si-rules">
              <table className="data reflow">
                <thead>
                  <tr>
                    <th scope="col">Regra</th>
                    <th scope="col">Categoria</th>
                    <th scope="col">Escopo</th>
                    <th scope="col" className="si-end">
                      Prioridade
                    </th>
                    <th scope="col" className="si-end">
                      Usos
                    </th>
                    <th scope="col">Ativa</th>
                    <th scope="col">
                      <span className="visually-hidden">Ações</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {(rules.data ?? []).map((rule) => (
                    <tr key={rule.id}>
                      <td>
                        <div>
                          <span className="si-rule-pattern">
                            {RULE_FIELD_LABELS[rule.matchField]}{' '}
                            {RULE_OPERATION_LABELS[rule.operation].toLowerCase()} “{rule.pattern}”
                          </span>
                          <span className="si-rule-type">
                            {rule.transactionType === 'EXPENSE' ? 'Despesa' : 'Receita'}
                          </span>
                        </div>
                      </td>
                      <td className={longWordClass(rule.categoryName)} data-secondary>
                        {rule.categoryName}
                      </td>
                      <td
                        className={longWordClass(rule.accountName)}
                        data-secondary
                        data-label="Escopo"
                        data-show-label
                      >
                        {rule.accountName ?? 'Todas as contas'}
                      </td>
                      <td className="si-end" data-secondary data-label="Prioridade" data-show-label>
                        {rule.priority}
                      </td>
                      <td className="si-end" data-secondary data-label="Usos" data-show-label>
                        {rule.matchCount}
                      </td>
                      <td data-secondary>
                        <label className="si-check">
                          <input
                            type="checkbox"
                            data-saves-at-once
                            checked={rule.active}
                            onChange={() => toggleActive(rule)}
                            disabled={updateRule.isPending}
                            aria-label={`Regra “${rule.pattern}” ativa`}
                          />
                          <span>{rule.active ? 'Ativa' : 'Inativa'}</span>
                        </label>
                      </td>
                      <td data-actions>
                        <div className="si-actions">
                          <button
                            type="button"
                            className="btn btn-ghost"
                            onClick={() => openForm(rule)}
                          >
                            Editar
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            onClick={() => setRemoving(rule)}
                            disabled={deleteRule.isPending}
                            aria-label={`Excluir regra “${rule.pattern}”`}
                          >
                            <Trash2 size={16} aria-hidden="true" />
                          </button>
                        </div>
                        {/* By the controls: the bottom of a stacked row on a phone,
                            and in sight when the table scrolls sideways. */}
                        <RefusalList refusals={placed.of(rule.id)} inRow />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="form-footer">
            <DialogCancelButton onCancel={close}>Fechar</DialogCancelButton>
            <button type="button" className="btn btn-primary" onClick={() => openForm(null)}>
              <Plus size={16} aria-hidden="true" />
              Nova regra
            </button>
          </div>
        </>
      )}

      <ConfirmDialog
        open={removing !== null}
        title="Excluir regra"
        message={`Excluir a regra “${removing?.pattern}”? Ela deixa de categorizar os próximos extratos.`}
        confirmLabel="Excluir"
        danger
        blocked={deleteRule.isPending}
        onConfirm={() => {
          setRemoving(null)
          if (removing) removeRule(removing)
        }}
        onCancel={() => setRemoving(null)}
      />
    </Dialog>
  )
}
