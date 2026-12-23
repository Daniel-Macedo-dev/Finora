import type { ReactNode } from 'react'
import {
  AlertOctagon,
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  Pause,
  Pencil,
  Play,
  Trash2,
} from 'lucide-react'
import ActionMenu from '../../components/ActionMenu'
import Money from '../../components/Money'
import { formatDate } from '../../lib/format'
import type { BillState } from './billState'
import Occurrences from './OccurrencesDialog'
import { CADENCE_LABELS, TARGET_LABELS, type Commitment } from './types'

/** Where each occurrence lands, as one quiet sentence: account, card or plan only. */
function destinationLabel(commitment: Commitment): string {
  const base = TARGET_LABELS[commitment.targetKind]
  if (commitment.targetKind === 'ACCOUNT_TRANSACTION' && commitment.accountName) {
    return `${base} · ${commitment.accountName}`
  }
  if (commitment.targetKind === 'CREDIT_CARD_PURCHASE' && commitment.creditCardName) {
    const installments =
      commitment.installmentCount > 1 ? ` · ${commitment.installmentCount}×` : ''
    return `${base} · ${commitment.creditCardName}${installments}`
  }
  return base
}

interface CommitmentPanelProps {
  commitment: Commitment
  state: BillState
  /** Refusals that belong to this bill. */
  notices: ReactNode
  /** A pause or resume is on its way, for this bill or another. */
  toggling: boolean
  onClose: () => void
  onToggleActive: () => void
  onEdit: () => void
  onDelete: () => void
  onMap: () => void
}

/** The chosen bill beside the list: what it is, what can be done with it, its dates. */
export default function CommitmentPanel({
  commitment,
  state,
  notices,
  toggling,
  onClose,
  onToggleActive,
  onEdit,
  onDelete,
  onMap,
}: CommitmentPanelProps) {
  const income = commitment.category.type === 'INCOME'
  const failed = commitment.failedOccurrences
  return (
    <section
      className="commitment-panel"
      aria-label={`Ocorrências de ${commitment.description}`}
    >
      <div className="commitment-panel-head">
        <button
          type="button"
          className="btn btn-ghost btn-small commitment-panel-close"
          data-offline-allowed="true"
          onClick={onClose}
        >
          <ArrowLeft size={16} aria-hidden="true" />
          Voltar aos próximos 2 meses
        </button>
        <div className="commitment-panel-actions">
          <button type="button" className="btn btn-secondary" onClick={onEdit}>
            <Pencil size={16} aria-hidden="true" />
            Editar
          </button>
          <ActionMenu
            label={`Ações de ${commitment.description}`}
            trigger={
              <button
                type="button"
                className="btn btn-ghost commitment-menu-trigger"
                aria-label={`Mais ações de ${commitment.description}`}
              >
                Mais ações
                <ChevronDown size={16} aria-hidden="true" className="commitment-menu-chevron" />
              </button>
            }
            items={[
              {
                label: commitment.active ? 'Pausar' : 'Retomar',
                icon: commitment.active ? (
                  <Pause size={16} aria-hidden="true" />
                ) : (
                  <Play size={16} aria-hidden="true" />
                ),
                disabled: toggling,
                onSelect: onToggleActive,
              },
              {
                label: 'Excluir',
                icon: <Trash2 size={16} aria-hidden="true" />,
                danger: true,
                divided: true,
                onSelect: onDelete,
              },
            ]}
          />
        </div>
      </div>

      <div className="commitment-panel-summary">
        <h2 className="commitment-panel-name">{commitment.description}</h2>
        <p className="commitment-panel-amount">
          <Money
            value={income ? commitment.amount : -commitment.amount}
            currency={commitment.currency}
            signed={income}
          />{' '}
          <span>por ocorrência</span>
        </p>
        {state.word && (
          <p className="commitment-panel-state" data-state={state.word}>
            <strong>{state.word}</strong>
            {state.late?.since &&
              `${state.word === 'Falhou' ? ', venceu em' : ' desde'} ${formatDate(state.late.since)}`}
            {state.group === 'need' && state.paused && ', pausada'}
            {state.group === 'need' && state.ended && ', encerrada'}
          </p>
        )}
      </div>

      {notices}

      <dl className="commitment-facts">
        <dt>Destino</dt>
        <dd>{destinationLabel(commitment)}</dd>
        <dt>Categoria</dt>
        <dd>
          <span className="badge badge-neutral">{commitment.category.name}</span>
        </dd>
        <dt>Repete</dt>
        <dd>
          {CADENCE_LABELS[commitment.cadence]}
          {commitment.cadence === 'MONTHLY' && `, dia ${commitment.dueDay}`}
          {commitment.executionMode === 'AUTOMATIC' && ', com execução automática'}
        </dd>
      </dl>

      {commitment.legacyProjectionOnly && (
        <div className="commitment-notice">
          <AlertTriangle size={16} aria-hidden="true" />
          <p>Só planejamento: criado antes dos cartões, nada é lançado no crédito.</p>
          <button
            type="button"
            className="btn btn-secondary btn-small commitment-legacy-action"
            title="Criado antes da automação com pagamento no crédito: continua apenas como planejamento até você escolher um cartão de destino."
            onClick={onMap}
          >
            Crédito legado — migrar para cartão
          </button>
        </div>
      )}
      {failed > 0 && (
        <div className="commitment-notice commitment-notice-failed">
          <AlertOctagon size={16} aria-hidden="true" />
          <p>
            {failed} {failed === 1 ? 'ocorrência falhou' : 'ocorrências falharam'}. Corrija a causa
            e repita a execução.
          </p>
        </div>
      )}

      <Occurrences commitment={commitment} late={state.late} />
    </section>
  )
}
