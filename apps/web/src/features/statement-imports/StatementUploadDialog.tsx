import { useMemo, useState, type FormEvent } from 'react'
import Dialog from '../../components/Dialog'
import { useSaveHold } from '../../components/dialogBusy'
import { UnconfirmedNote } from '../../components/FormActions'
import FormField from '../../components/FormField'
import { ApiError } from '../../lib/api'
import { errorMessage } from '../../components/states'
import { currencyLabel } from '../../lib/money'
import { ACCOUNT_TYPE_LABELS } from '../shared/types'
import { useAccounts } from '../shared/api'
import AccountOptions from './AccountOptions'
import { accountKind } from './account-kind'
import { useUploadStatement } from './api'
import FileDropZone from './FileDropZone'
import { MAX_UPLOAD_BYTES, type BatchDetail } from './types'

interface StatementUploadDialogProps {
  open: boolean
  onClose: () => void
  onUploaded: (batch: BatchDetail) => void
  /** A file dropped on the page before the dialog opened; read once on mount. */
  initialFile?: File | null
}

const ACCEPTED_EXTENSIONS = ['.csv', '.ofx']

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toLocaleString('pt-BR', { maximumFractionDigits: 1 })} MB`
  }
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** Local rule only (extension and size); the backend does the real parsing. */
function fileProblem(selected: File): string | null {
  const name = selected.name.toLowerCase()
  if (!ACCEPTED_EXTENSIONS.some((extension) => name.endsWith(extension))) {
    return 'Envie um arquivo CSV ou OFX exportado pelo seu banco.'
  }
  if (selected.size > MAX_UPLOAD_BYTES) {
    return `O arquivo excede o limite de ${formatSize(MAX_UPLOAD_BYTES)}.`
  }
  return null
}

/**
 * Upload step: explicit destination account, file selection with local
 * size/extension validation, and the privacy explanation. The backend does
 * the authoritative parsing — this dialog never reads the file contents.
 */
export default function StatementUploadDialog({
  open,
  onClose,
  onUploaded,
  initialFile = null,
}: StatementUploadDialogProps) {
  const accounts = useAccounts()
  const upload = useUploadStatement()
  const [accountId, setAccountId] = useState('')
  // A file that arrived by dropping on the page goes through the same checks as
  // one picked here.
  const [file, setFile] = useState<File | null>(() =>
    initialFile && !fileProblem(initialFile) ? initialFile : null,
  )
  const [localError, setLocalError] = useState<string | null>(() =>
    initialFile ? fileProblem(initialFile) : null,
  )

  // Statement import targets bank accounts only; card statements belong to
  // the Cartões area and are blocked by the backend.
  const eligibleAccounts = useMemo(
    () =>
      (accounts.data ?? []).filter(
        (account) => !account.archived && (account.type === 'CHECKING' || account.type === 'SAVINGS'),
      ),
    [accounts.data],
  )
  const chosenAccount = eligibleAccounts.find((account) => String(account.id) === accountId)
  const { held, unconfirmed } = useSaveHold(upload.isPending)

  // Left after a send, answered or not: the next opening starts clean, and a
  // late answer no longer moves the page or speaks in a form it was not sent from.
  function close() {
    if (upload.isPending || upload.isError) {
      upload.reset()
      setFile(null)
      setAccountId('')
    }
    onClose()
  }

  function handleFileChange(selected: File | null) {
    if (!selected) {
      setFile(null)
      return
    }
    const problem = fileProblem(selected)
    setLocalError(problem)
    setFile(problem ? null : selected)
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!accountId || !file) {
      setLocalError('Escolha a conta de destino e o arquivo do extrato.')
      return
    }
    upload.mutate(
      { accountId: Number(accountId), file },
      {
        onSuccess: (batch) => {
          setFile(null)
          setAccountId('')
          onUploaded(batch)
        },
      },
    )
  }

  const serverError = upload.isError ? errorMessage(upload.error) : null
  const serverCode = upload.error instanceof ApiError ? upload.error.code : undefined

  return (
    <Dialog open={open} busy={upload.isPending} title="Importar extrato bancário" onClose={close}>
      <form onSubmit={handleSubmit} noValidate className="si-upload-form">
        <FormField
          label="Conta de destino"
          hint={
            chosenAccount
              ? `${chosenAccount.name} (${ACCOUNT_TYPE_LABELS[chosenAccount.type]}): o extrato será lido em ${currencyLabel(chosenAccount.currency)}. Nada é convertido.`
              : 'Somente contas correntes e poupanças recebem extratos. A moeda da conta é a moeda em que o extrato será lido — nada é convertido.'
          }
        >
          <select
            className="select si-select si-account-select"
            value={accountId}
            title={
              chosenAccount ? `${chosenAccount.name} • ${accountKind(chosenAccount)}` : undefined
            }
            onChange={(event) => setAccountId(event.target.value)}
            required
          >
            <option value="">Escolha a conta</option>
            <AccountOptions accounts={eligibleAccounts} />
          </select>
        </FormField>

        <FormField label="Arquivo do extrato" error={localError ?? undefined}>
          <FileDropZone
            file={file}
            onSelect={handleFileChange}
            accept=".csv,.ofx"
            hint={`Formatos aceitos: CSV e OFX. Tamanho máximo: ${formatSize(MAX_UPLOAD_BYTES)}.`}
            formatSize={formatSize}
          />
        </FormField>

        <p className="si-note">
          O arquivo é lido apenas para gerar a pré-visualização e{' '}
          <strong>não fica armazenado</strong>: após o processamento, o conteúdo bruto é
          descartado e somente os lançamentos normalizados permanecem no histórico de
          importação.
        </p>

        {serverError && (
          <p className="field-error" role="alert">
            {serverError}
            {serverCode === 'STATEMENT_CARD_NOT_SUPPORTED' && ' Acesse a área Cartões.'}
          </p>
        )}

        <div className="form-footer">
          {unconfirmed && <UnconfirmedNote />}
          <button type="button" className="btn btn-secondary" onClick={close} disabled={held}>
            Cancelar
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={upload.isPending || !file || !accountId}
          >
            {upload.isPending ? 'Enviando…' : 'Enviar extrato'}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
