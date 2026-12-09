import type { OutboxEntry, SyncResourceType } from '../../offline/outbox/types'

/**
 * What a person may fix by hand on a queued change that the server refused.
 *
 * Each resource declares the scalar fields it supports; an entry offers only
 * those its payload actually carries, and every other key (references, flags,
 * anything a newer version of the app adds) travels through untouched.
 * References such as a category or an account are not editable here: they were
 * chosen against lists the edit dialog does not load, and a wrong guess would
 * be worse than the conflict.
 */

export type FieldKind = 'text' | 'longText' | 'date' | 'money' | 'integer' | 'url'

export interface EditableField {
  key: string
  label: string
  kind: FieldKind
  required?: boolean
  /** An optional amount that, once given, must be above zero. */
  positive?: boolean
  /** Upper bound of an integer field. */
  max?: number
}

/** Longest instalment plan the form accepts. */
const MAX_INSTALLMENTS = 120

const FIELDS: Record<SyncResourceType, EditableField[]> = {
  TRANSACTION: [
    { key: 'amount', label: 'Valor', kind: 'money', required: true },
    { key: 'description', label: 'Descrição', kind: 'text', required: true },
    { key: 'date', label: 'Data', kind: 'date', required: true },
    { key: 'notes', label: 'Observações', kind: 'longText' },
  ],
  BUDGET: [{ key: 'limitAmount', label: 'Limite', kind: 'money', required: true }],
  GOAL: [
    { key: 'name', label: 'Nome', kind: 'text', required: true },
    { key: 'targetAmount', label: 'Valor alvo', kind: 'money', required: true },
    { key: 'currentAmount', label: 'Valor atual', kind: 'money' },
    { key: 'targetDate', label: 'Data alvo', kind: 'date' },
  ],
  WISHLIST_ITEM: [
    { key: 'name', label: 'Nome', kind: 'text', required: true },
    { key: 'notes', label: 'Observações', kind: 'longText' },
    { key: 'referencePrice', label: 'Preço de referência', kind: 'money' },
    { key: 'targetPrice', label: 'Preço alvo', kind: 'money' },
    { key: 'desiredDate', label: 'Data desejada', kind: 'date' },
  ],
  PURCHASE_OPTION: [
    { key: 'merchant', label: 'Loja', kind: 'text', required: true },
    { key: 'basePrice', label: 'Preço', kind: 'money', required: true },
    { key: 'shipping', label: 'Frete', kind: 'money' },
    { key: 'fees', label: 'Taxas', kind: 'money' },
    { key: 'installmentCount', label: 'Parcelas', kind: 'integer', max: MAX_INSTALLMENTS },
    { key: 'installmentAmount', label: 'Valor da parcela', kind: 'money', positive: true },
    { key: 'notes', label: 'Observações', kind: 'longText' },
  ],
  PRICE_SNAPSHOT: [
    { key: 'merchant', label: 'Loja', kind: 'text', required: true },
    { key: 'basePrice', label: 'Preço', kind: 'money', required: true },
    { key: 'shipping', label: 'Frete', kind: 'money' },
    { key: 'fees', label: 'Taxas', kind: 'money' },
    { key: 'installmentCount', label: 'Parcelas', kind: 'integer', max: MAX_INSTALLMENTS },
    { key: 'installmentAmount', label: 'Valor da parcela', kind: 'money', positive: true },
    { key: 'observedOn', label: 'Data da observação', kind: 'date', required: true },
    { key: 'offerUrl', label: 'Endereço', kind: 'url' },
    { key: 'notes', label: 'Observações', kind: 'longText' },
  ],
}

/** The fields of this entry a person can edit: declared for the resource and present in the payload. */
export function editableFieldsOf(entry: OutboxEntry): EditableField[] {
  return FIELDS[entry.resourceType].filter((field) => entry.payload[field.key] !== undefined)
}

/** A delete has nothing to edit, and a payload with no known scalar has nothing to offer. */
export function canEditAndRetry(entry: OutboxEntry): boolean {
  return entry.operation !== 'DELETE' && editableFieldsOf(entry).length > 0
}
