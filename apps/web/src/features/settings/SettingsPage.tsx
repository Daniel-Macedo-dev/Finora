import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, ArchiveRestore } from 'lucide-react'
import PageHeader from '../../components/PageHeader'
import FormField from '../../components/FormField'
import { ErrorState, LoadingCards, errorMessage } from '../../components/states'
import { api, NetworkError } from '../../lib/api'
import { desktopBridge } from '../../lib/desktop'
import { invalidateFinancialData } from '../../lib/financialData'
import { parsePercentInput } from '../../lib/format'
import { isBlankAmount, moneyInputText, readMoneyInput, type MoneyReading } from '../../lib/money'
import { applyThemePreference, getThemePreference, type ThemePreference } from '../../lib/theme'
import { useVault } from '../../offline/VaultProvider'
import './settings.css'
import NotificationPreferences from '../notifications/NotificationPreferences'
import BaseCurrencySetting, { type SettingsData as Settings } from './BaseCurrencySetting'
import CategoryManager from './CategoryManager'
import DataExportSettings from './DataExportSettings'
import OfflineSettings from './OfflineSettings'
import SettingsDisclosure from './SettingsDisclosure'
import SettingsSection from './SettingsSection'
import { hasLocalCopy } from './hasLocalCopy'
import { useActiveSection } from './useActiveSection'
import { useBrowserPermission } from './useBrowserPermission'

interface FormState {
  buffer: string
  maxRatio: string
  rate: string
  warning: string
}

const THEME_OPTIONS: Array<[ThemePreference, string]> = [
  ['light', 'Claro'],
  ['dark', 'Escuro'],
  ['system', 'Sistema'],
]

/** The sections, in page order. The index is built from this, so it cannot drift. */
const SECTION_IDS = {
  appearance: 'settings-aparencia',
  baseCurrency: 'settings-moeda-base',
  categories: 'settings-categorias',
  assumptions: 'settings-premissas',
  notifications: 'settings-notificacoes',
  dataExport: 'settings-exportar',
  backup: 'settings-copia',
  offline: 'settings-offline',
  danger: 'settings-risco',
} as const

/** With no answer, the error's sentence and the button already say to try again. */
function readFailureHint(sentence: string, error: unknown): string {
  return error instanceof NetworkError ? sentence : `${sentence} Tente novamente.`
}

function formatBuffer(settings: Settings): string {
  return moneyInputText(settings.minimumCashBuffer, settings.baseCurrency)
}

function toForm(settings: Settings): FormState {
  return {
    buffer: formatBuffer(settings),
    maxRatio: String(Math.round(settings.maxInstallmentCommitmentRatio * 100)),
    rate: String(settings.monthlyOpportunityRate * 100).replace('.', ','),
    warning: String(Math.round(settings.budgetWarningThreshold * 100)),
  }
}

export default function SettingsPage() {
  const queryClient = useQueryClient()
  const vault = useVault()
  const settings = useQuery({
    queryKey: ['settings'],
    queryFn: () => api.get<Settings>('/settings'),
  })

  const [form, setForm] = useState<FormState | null>(null)
  const [formError, setFormError] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [theme, setTheme] = useState<ThemePreference>(getThemePreference())

  // The danger zone exists only while there is a copy to delete, and the index
  // lists only what the page actually has.
  const showDanger = hasLocalCopy(vault.state)
  // The whole-installation backup is the Windows app's own: no bridge, no section.
  const bridge = desktopBridge()
  const index: Array<{ id: string; label: string }> = [
    { id: SECTION_IDS.appearance, label: 'Aparência' },
    { id: SECTION_IDS.baseCurrency, label: 'Moeda base' },
    { id: SECTION_IDS.categories, label: 'Categorias' },
    { id: SECTION_IDS.assumptions, label: 'Premissas' },
    { id: SECTION_IDS.notifications, label: 'Notificações' },
    { id: SECTION_IDS.dataExport, label: 'Exportar dados' },
    ...(bridge ? [{ id: SECTION_IDS.backup, label: 'Cópia de segurança' }] : []),
    { id: SECTION_IDS.offline, label: 'Acesso offline' },
    ...(showDanger ? [{ id: SECTION_IDS.danger, label: 'Zona de risco' }] : []),
  ]
  const [active, setActive] = useActiveSection(index.map((item) => item.id))
  const browserPermission = useBrowserPermission()

  useEffect(() => {
    if (settings.data && form === null) {
      setForm(toForm(settings.data))
    }
  }, [settings.data, form])

  const updateMutation = useMutation({
    // The base currency is left out on purpose: the server then keeps whatever
    // it has, so a stale tab cannot put an old base back. Changing it is its own
    // confirmed step, in BaseCurrencySetting.
    mutationFn: (request: Omit<Settings, 'baseCurrency' | 'baseCurrencyChangeable'>) =>
      api.put<Settings>('/settings', request),
    onSuccess: (data) => {
      queryClient.setQueryData(['settings'], data)
      // The assumptions feed figures on other screens; `settings` is already the answer.
      invalidateFinancialData(queryClient, 'settings')
      setSaved(true)
    },
  })

  /**
   * After a base change the buffer keeps its number and only its currency
   * moves. An untouched field is re-rendered with the new currency's decimals
   * (JPY loses ",00"); one the user is editing is left alone.
   */
  function handleBaseChanged(previous: Settings, next: Settings) {
    setForm((state) =>
      state && state.buffer === formatBuffer(previous)
        ? { ...state, buffer: formatBuffer(next) }
        : state,
    )
  }

  function handleThemeChange(preference: ThemePreference) {
    setTheme(preference)
    applyThemePreference(preference)
  }

  function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (!form) {
      return
    }
    setSaved(false)
    const baseCurrency = settings.data?.baseCurrency
    if (!baseCurrency) {
      return
    }
    const buffer: MoneyReading = isBlankAmount(form.buffer)
      ? { error: 'Informe um valor válido para a reserva mínima.' }
      : readMoneyInput(form.buffer, baseCurrency)
    const maxRatio = Number(form.maxRatio)
    const rate = parsePercentInput(form.rate)
    const warning = Number(form.warning)
    if (buffer.error !== undefined) {
      setFormError(buffer.error)
      return
    }
    if (buffer.value < 0) {
      setFormError('A reserva mínima não pode ser negativa.')
      return
    }
    if (!Number.isFinite(maxRatio) || maxRatio < 0 || maxRatio > 100) {
      setFormError('O comprometimento máximo deve estar entre 0% e 100%.')
      return
    }
    if (rate === null || rate < 0 || rate > 20) {
      setFormError('A taxa de oportunidade deve estar entre 0% e 20% ao mês.')
      return
    }
    if (!Number.isFinite(warning) || warning < 0 || warning > 100) {
      setFormError('O alerta de orçamento deve estar entre 0% e 100%.')
      return
    }
    setFormError(null)
    updateMutation.mutate({
      minimumCashBuffer: buffer.value,
      maxInstallmentCommitmentRatio: maxRatio / 100,
      // Drops float noise only (0.07 / 100 is 0.0006999999999999999): the API
      // refuses more than 6 decimals, and a rate typed with too many still is.
      monthlyOpportunityRate: Number((rate / 100).toFixed(12)),
      budgetWarningThreshold: warning / 100,
    })
  }

  return (
    <>
      <PageHeader
        title="Configurações"
        description="Preferências de aparência e as premissas usadas nos cálculos financeiros."
      />

      <div className="settings-page">
        <div className="settings-layout">
          <nav className="settings-index" aria-label="Seções de configurações">
            <p className="settings-index-label" aria-hidden="true">
              Nesta página
            </p>
            <ul className="settings-index-list">
              {index.map((item) => (
                <li key={item.id}>
                  <a
                    href={`#${item.id}`}
                    aria-current={active === item.id ? 'location' : undefined}
                    onClick={() => setActive(item.id)}
                  >
                    {item.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>

          <div className="settings-content">
            {/* Two short sections that read side by side when the column is wide. */}
            <div className="settings-pair">
              <SettingsSection
                id={SECTION_IDS.appearance}
                title="Aparência"
                lead="Como o Finora aparece neste computador. “Sistema” acompanha o tema do Windows."
              >
                <div role="group" aria-label="Tema" className="segmented">
                  {THEME_OPTIONS.map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      aria-pressed={theme === value}
                      className="segmented-option"
                      onClick={() => handleThemeChange(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </SettingsSection>

              <SettingsSection
                id={SECTION_IDS.baseCurrency}
                title="Moeda base"
                lead="A moeda em que totais, orçamentos e metas são lidos."
              >
                {settings.data ? (
                  <BaseCurrencySetting settings={settings.data} onChanged={handleBaseChanged} />
                ) : settings.isError ? (
                  <ErrorState
                    error={settings.error}
                    onRetry={() => settings.refetch()}
                    hint={readFailureHint('A moeda base não pôde ser lida agora.', settings.error)}
                  />
                ) : (
                  <LoadingCards count={1} height={56} />
                )}
              </SettingsSection>
            </div>

            <SettingsSection
              id={SECTION_IDS.categories}
              title="Categorias"
              lead="Organizam suas receitas e despesas."
            >
              <CategoryManager />
              <SettingsDisclosure summary="Regras de exclusão e de tipo">
                <p className="settings-note">
                  Uma categoria com transações não pode ser excluída, e o tipo dela não muda depois
                  de criada.
                </p>
              </SettingsDisclosure>
            </SettingsSection>

            <SettingsSection
              id={SECTION_IDS.assumptions}
              title="Premissas dos cálculos"
              lead="Alimentam a análise de compras e os alertas de orçamento."
            >
              {!settings.data || form === null ? (
                settings.isError ? (
                  <ErrorState
                    error={settings.error}
                    onRetry={() => settings.refetch()}
                    hint={readFailureHint('As premissas não puderam ser lidas agora.', settings.error)}
                  />
                ) : (
                  <LoadingCards count={2} height={56} />
                )
              ) : (
                <form onSubmit={handleSubmit} noValidate className="settings-form">
                  <div className="settings-grid">
                    <FormField
                      label={`Reserva mínima de caixa (${settings.data.baseCurrency})`}
                      hint="Piso do caixa após uma compra à vista."
                    >
                      <input
                        className="input"
                        inputMode="decimal"
                        value={form.buffer}
                        onChange={(event) =>
                          setForm((state) => state && { ...state, buffer: event.target.value })
                        }
                      />
                    </FormField>
                    <FormField
                      label="Comprometimento máximo da renda (%)"
                      hint="Teto de parcelas e recorrentes sobre a renda."
                    >
                      <input
                        className="input"
                        type="number"
                        min={0}
                        max={100}
                        value={form.maxRatio}
                        onChange={(event) =>
                          setForm((state) => state && { ...state, maxRatio: event.target.value })
                        }
                      />
                    </FormField>
                    <FormField
                      label="Taxa de oportunidade mensal (%)"
                      hint="Rendimento se o dinheiro ficasse aplicado."
                    >
                      <input
                        className="input"
                        inputMode="decimal"
                        value={form.rate}
                        onChange={(event) =>
                          setForm((state) => state && { ...state, rate: event.target.value })
                        }
                      />
                    </FormField>
                    <FormField
                      label="Alerta de orçamento (%)"
                      hint="Consumo a partir do qual o orçamento entra em atenção."
                    >
                      <input
                        className="input"
                        type="number"
                        min={0}
                        max={100}
                        value={form.warning}
                        onChange={(event) =>
                          setForm((state) => state && { ...state, warning: event.target.value })
                        }
                      />
                    </FormField>
                  </div>
                  <div className="settings-actions">
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={updateMutation.isPending}
                    >
                      {updateMutation.isPending ? 'Salvando…' : 'Salvar premissas'}
                    </button>
                    {(formError || updateMutation.error) && (
                      <div role="alert" className="field-error settings-feedback">
                        {formError ?? errorMessage(updateMutation.error)}
                      </div>
                    )}
                    {saved && !formError && !updateMutation.error && (
                      <p role="status" className="settings-saved settings-feedback">
                        Configurações salvas.
                      </p>
                    )}
                  </div>
                  <p className="settings-fineprint">
                    As recomendações do Finora são projeções baseadas nos seus dados e nessas premissas — não são aconselhamento financeiro profissional.
                  </p>
                  <SettingsDisclosure summary="O que cada premissa faz">
                    <dl className="settings-terms">
                      <dt>Reserva mínima de caixa</dt>
                      <dd>Uma compra à vista nunca deve deixar o caixa abaixo desse valor.</dd>
                      <dt>Comprometimento máximo da renda</dt>
                      <dd>Parcelas + recorrentes não devem passar desse percentual da renda média.</dd>
                      <dt>Taxa de oportunidade mensal</dt>
                      <dd>Rendimento que seu dinheiro teria se ficasse aplicado. 0 compara apenas valores nominais.</dd>
                      <dt>Alerta de orçamento</dt>
                      <dd>Percentual de consumo em que um orçamento entra em atenção.</dd>
                    </dl>
                  </SettingsDisclosure>
                </form>
              )}
            </SettingsSection>

            <SettingsSection
              id={SECTION_IDS.notifications}
              title="Notificações"
              lead="Quais avisos o Finora mostra na caixa de entrada e nas notificações do Windows."
            >
              <div className="settings-notifications" data-permission={browserPermission}>
                <NotificationPreferences />
              </div>
            </SettingsSection>

            <SettingsSection
              id={SECTION_IDS.dataExport}
              title="Exportar dados"
              lead="Baixe uma cópia dos seus dados em arquivos que abrem em planilhas ou em outros programas. O arquivo é gerado na hora, só com os seus dados."
            >
              <DataExportSettings />
            </SettingsSection>

            {bridge && (
              <SettingsSection
                id={SECTION_IDS.backup}
                title="Cópia de segurança"
                lead="Um só arquivo com os dados de todas as contas de usuário, para restaurar neste computador ou em outro. É diferente de “Exportar dados”, que gera arquivos que o Finora não lê de volta."
              >
                <div className="offline-actions">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={vault.state === 'UNLOCKED_OFFLINE'}
                    onClick={() => bridge.requestBackup()}
                  >
                    <Archive size={16} aria-hidden="true" />
                    <span>Fazer cópia de segurança…</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={vault.state === 'UNLOCKED_OFFLINE'}
                    onClick={() => bridge.requestRestore()}
                  >
                    <ArchiveRestore size={16} aria-hidden="true" />
                    <span>Restaurar cópia de segurança…</span>
                  </button>
                </div>
              </SettingsSection>
            )}

            <SettingsSection
              id={SECTION_IDS.offline}
              title="Acesso offline"
              lead="Se quiser, guarde uma cópia criptografada dos seus dados neste computador para consultá-los se o Finora não responder."
            >
              <OfflineSettings part="status" />
            </SettingsSection>

            {showDanger && (
              <SettingsSection
                id={SECTION_IDS.danger}
                title="Zona de risco"
                lead="O que fica aqui não pode ser desfeito."
                tone="danger"
              >
                <OfflineSettings part="danger" />
              </SettingsSection>
            )}
          </div>
        </div>
      </div>
    </>
  )
}
