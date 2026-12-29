import { useId, useRef, useState, type ChangeEvent } from 'react'
import { Link } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Info, Lock } from 'lucide-react'
import { WRAPS } from '../../components/buttonClasses'
import { errorMessage } from '../../components/states'
import { Button } from '../../components/ui/button'
import { FieldDescription, FieldLabel } from '../../components/ui/field'
import { NativeSelect, NativeSelectOption } from '../../components/ui/native-select'
import { ApiError, api } from '../../lib/api'
import { invalidateFinancialData } from '../../lib/financialData'
import { currencyOptions, isCurrencyCode, type CurrencyCode } from '../../lib/money'
import type { DestructiveRisk } from '../../offline/destructiveRisk'
import { useVault } from '../../offline/VaultProvider'
import SettingsDisclosure from './SettingsDisclosure'
import SettingsFeedback from './SettingsFeedback'
import SettingsNotice from './SettingsNotice'

/** What `GET /api/settings` returns. */
export interface SettingsData {
  baseCurrency: CurrencyCode
  /** False once the ledger holds data in the current base. */
  baseCurrencyChangeable: boolean
  minimumCashBuffer: number
  maxInstallmentCommitmentRatio: number
  monthlyOpportunityRate: number
  budgetWarningThreshold: number
}

interface Refusal {
  text: string
  /** Whether the way out is the sync center, where the offline copy is opened. */
  syncLink: boolean
  /** Waiting is different from being forbidden, and gets a different icon. */
  waiting: boolean
}

function pendingText(total: number): string {
  return total === 1
    ? 'Há 1 alteração offline não sincronizada. Sincronize antes de trocar a moeda base.'
    : `Há ${total} alterações offline não sincronizadas. Sincronize antes de trocar a moeda base.`
}

/**
 * Why the base cannot change right now, or null when it can.
 *
 * <p>Order matters: a reason that no action of the user's can lift (the server
 * says data already exists) comes before one they can lift by syncing, and
 * "no connection" before the device's offline copy, because while the copy is
 * open offline there is nothing to sync against anyway.
 */
function refusalOf(
  changeable: boolean,
  offlineReadOnly: boolean,
  risk: DestructiveRisk,
  pendingTotal: number,
): Refusal | null {
  if (!changeable) {
    return {
      text: 'A moeda base não pode mais ser trocada: já existem dados registrados nela. Nada é convertido, então trocar a moeda mudaria o significado desses valores.',
      syncLink: false,
      waiting: false,
    }
  }
  if (offlineReadOnly) {
    return {
      text: 'Trocar a moeda base só funciona quando o Finora está respondendo. Com a cópia offline aberta, esta tela é somente leitura.',
      syncLink: false,
      waiting: false,
    }
  }
  switch (risk) {
    case 'NO_LOCAL_COPY':
    case 'KNOWN_SAFE':
      return null
    case 'KNOWN_PENDING':
      return { text: pendingText(pendingTotal), syncLink: true, waiting: false }
    case 'UNKNOWN_LOCKED':
      return {
        text: 'Este computador tem uma cópia offline bloqueada, que pode guardar alterações não sincronizadas. Para trocar a moeda base, desbloqueie para verificar.',
        syncLink: true,
        waiting: false,
      }
    case 'UNKNOWN_CORRUPTED':
      return {
        text: 'A cópia offline deste computador não pôde ser lida e pode guardar alterações não sincronizadas. Para trocar a moeda base, desbloqueie para verificar.',
        syncLink: true,
        waiting: false,
      }
    case 'BUSY':
      return {
        text: 'A cópia offline deste computador ainda está sendo verificada. Aguarde um instante para trocar a moeda base.',
        syncLink: false,
        waiting: true,
      }
  }
}

interface BaseCurrencySettingProps {
  settings: SettingsData
  /** Called after the server accepted the new base, with both versions. */
  onChanged?: (previous: SettingsData, next: SettingsData) => void
}

export default function BaseCurrencySetting({ settings, onChanged }: BaseCurrencySettingProps) {
  const queryClient = useQueryClient()
  const vault = useVault()
  const id = useId()
  const selectRef = useRef<HTMLSelectElement>(null)
  const [chosen, setChosen] = useState<CurrencyCode | null>(null)
  const [changedTo, setChangedTo] = useState<CurrencyCode | null>(null)

  const refusal = refusalOf(
    settings.baseCurrencyChangeable,
    vault.state === 'UNLOCKED_OFFLINE',
    vault.destructiveRisk,
    vault.counts.total,
  )

  const mutation = useMutation({
    mutationFn: (baseCurrency: CurrencyCode) =>
      api.put<SettingsData>('/settings', {
        baseCurrency,
        minimumCashBuffer: settings.minimumCashBuffer,
        maxInstallmentCommitmentRatio: settings.maxInstallmentCommitmentRatio,
        monthlyOpportunityRate: settings.monthlyOpportunityRate,
        budgetWarningThreshold: settings.budgetWarningThreshold,
      }),
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
      // Every figure is now read in another currency; `settings` is already the answer.
      invalidateFinancialData(queryClient, 'settings')
      setChosen(null)
      setChangedTo(data.baseCurrency)
      onChanged?.(settings, data)
      selectRef.current?.focus()
    },
    onError: (error) => {
      if (error instanceof ApiError && error.code === 'BASE_CURRENCY_CHANGE_BLOCKED') {
        // The server knows something this screen did not: drop the stale choice
        // and re-read the flag so the reason is shown from now on.
        setChosen(null)
        queryClient.invalidateQueries({ queryKey: ['settings'] })
        selectRef.current?.focus()
      }
    },
  })

  const reasonId = `${id}-reason`
  const hintId = `${id}-hint`
  const titleId = `${id}-confirm`
  const describedBy = [refusal ? reasonId : null, hintId].filter(Boolean).join(' ')

  function handleChange(event: ChangeEvent<HTMLSelectElement>) {
    // aria-disabled does not stop the browser from changing a <select>, so the
    // refusal is enforced here. The control stays focusable and reads its reason.
    if (refusal || mutation.isPending) {
      return
    }
    const next = event.target.value
    mutation.reset()
    setChangedTo(null)
    setChosen(isCurrencyCode(next) && next !== settings.baseCurrency ? next : null)
  }

  function cancel() {
    setChosen(null)
    selectRef.current?.focus()
  }

  return (
    <div className="grid max-w-120 gap-4">
      <div className="field" data-kit="self">
        <FieldLabel htmlFor={`${id}-select`} className="text-foreground">
          Moeda base
        </FieldLabel>
        {/* aria-disabled keeps the control in the tab order so its reason can be
            read; the look says "unavailable" without dropping text contrast. */}
        {/* The kit reset gives the control the page's font and ink. */}
        <div className="contents" data-kit="">
          <NativeSelect
            ref={selectRef}
            id={`${id}-select`}
            className="w-full [&>select[aria-disabled=true]]:cursor-not-allowed [&>select[aria-disabled=true]]:border-dashed [&>select[aria-disabled=true]]:bg-muted"
            value={chosen ?? settings.baseCurrency}
            aria-disabled={refusal || mutation.isPending ? true : undefined}
            aria-describedby={describedBy}
            onChange={handleChange}
          >
            {currencyOptions.map((option) => (
              <NativeSelectOption key={option.code} value={option.code}>
                {option.label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <FieldDescription id={hintId} className="field-hint">
          Trocar não converte valores.
        </FieldDescription>
      </div>

      {refusal && (
        <SettingsNotice id={reasonId} icon={refusal.waiting ? Info : Lock}>
          {refusal.text}
          {refusal.syncLink && (
            <>
              {' '}
              <Link to="/offline-sync" className="font-semibold whitespace-nowrap">
                Abrir central de sincronização
              </Link>
            </>
          )}
        </SettingsNotice>
      )}

      {chosen && !refusal && (
        <div
          role="group"
          aria-labelledby={titleId}
          className="grid gap-4 rounded-lg border border-(--border-strong) bg-warning-soft p-4 text-sm"
          data-kit=""
        >
          <h3 id={titleId} className="text-sm font-semibold">
            Confirmar troca da moeda base
          </h3>
          <p>
            Trocar de <strong>{settings.baseCurrency}</strong> para <strong>{chosen}</strong>?{' '}
            <strong>Nenhum valor é convertido.</strong> Os valores já registrados e os futuros
            mantêm os mesmos números; muda apenas a moeda em que a base é lida.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              className={WRAPS}
              disabled={mutation.isPending}
              onClick={() => mutation.mutate(chosen)}
            >
              {mutation.isPending ? 'Trocando…' : 'Confirmar troca'}
            </Button>
            <Button
              type="button"
              variant="outline"
              className={WRAPS}
              disabled={mutation.isPending}
              onClick={cancel}
            >
              Cancelar
            </Button>
          </div>
        </div>
      )}

      {mutation.error && (
        <SettingsFeedback kind="error">{errorMessage(mutation.error)}</SettingsFeedback>
      )}
      {changedTo && !chosen && !mutation.error && (
        <SettingsFeedback kind="saved">Moeda base alterada para {changedTo}.</SettingsFeedback>
      )}

      <SettingsDisclosure summary="Quando a moeda base pode mudar">
        <p className="settings-note">
          Moeda em que o Finora lê os valores da base. Só pode ser trocada enquanto ainda não há
          dados registrados nela. Trocar não converte valores.
        </p>
      </SettingsDisclosure>
    </div>
  )
}
