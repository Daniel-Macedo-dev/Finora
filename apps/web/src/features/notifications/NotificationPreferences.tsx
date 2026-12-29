import { useEffect, useState } from 'react'
import { ErrorState, LoadingCards, errorMessage } from '../../components/states'
import { Button } from '../../components/ui/button'
import { BUSY, WRAPS } from '../../components/buttonClasses'
import { browserPermission, requestBrowserPermission, type BrowserPermissionState } from './browserNotifications'
import { useNotificationPreferences, useUpdateNotificationPreferences } from './api'
import type { NotificationPreferences as Preferences } from './types'

// Only what stops the Windows notifications is worth saying.
const permissionText: Partial<Record<BrowserPermissionState, string>> = {
  denied: 'As notificações do Windows estão bloqueadas.',
  unsupported: 'Este computador não oferece notificações do Windows.',
}

export default function NotificationPreferences() {
  const query = useNotificationPreferences()
  const update = useUpdateNotificationPreferences()
  const [form, setForm] = useState<Preferences | null>(null)
  const [permission, setPermission] = useState<BrowserPermissionState>(browserPermission())
  useEffect(() => { if (query.data && !form) setForm(query.data) }, [query.data, form])
  if (query.isPending || !form) return query.isError ? <ErrorState error={query.error} onRetry={() => query.refetch()} /> : <LoadingCards variant="rows" count={4} />

  const toggle = (key: keyof Preferences) => setForm({ ...form, [key]: !form[key] })
  async function enableBrowser() {
    if (permission === 'denied' || permission === 'unsupported') return
    const next = await requestBrowserPermission()
    setPermission(next)
    if (next === 'granted') setForm((current) => current && { ...current, browserEnabled: true })
  }
  return (
    <form onSubmit={(event) => { event.preventDefault(); if (!update.isPending) update.mutate(form) }}>
      <p className="settings-note">As notificações do Windows só aparecem com o Finora aberto. Nenhum e-mail é enviado.</p>
      <div className="notification-preference-grid">
        {([
          ['enabled', 'Ativar notificações no Finora'],
          ['recurringDueEnabled', 'Vencimentos recorrentes'],
          ['invoiceDueEnabled', 'Vencimentos de faturas'],
          ['executionFailureEnabled', 'Falhas de execução'],
          ['cashRiskEnabled', 'Risco de caixa projetado'],
          ['browserShowAmounts', 'Mostrar valores nas notificações do Windows'],
        ] as Array<[keyof Preferences, string]>).map(([key, label]) => (
          <label key={key} className="notification-check"><input type="checkbox" checked={Boolean(form[key])} onChange={() => toggle(key)} /> {label}</label>
        ))}
        <label className="notification-field">Dias de antecedência <input className="input" type="number" min={1} max={14} value={form.upcomingLeadDays} onChange={(e) => setForm({ ...form, upcomingLeadDays: Number(e.target.value) })} /></label>
        <label className="notification-field">Severidade mínima para notificar no Windows <select className="select" value={form.browserMinimumSeverity} onChange={(e) => setForm({ ...form, browserMinimumSeverity: e.target.value as Preferences['browserMinimumSeverity'] })}><option value="INFO">Informativa</option><option value="WARNING">Atenção</option><option value="CRITICAL">Crítica</option></select></label>
      </div>
      <div className="browser-permission" data-kit="">{permissionText[permission] && <p>{permissionText[permission]}</p>}
        {/* text-foreground: the box writes in the secondary ink, its buttons do not. */}
        {!form.browserEnabled && permission !== 'denied' && permission !== 'unsupported' && <Button type="button" variant="outline" className={`${WRAPS} text-foreground`} onClick={enableBrowser}>Ativar notificações do Windows</Button>}
        {form.browserEnabled && <Button type="button" variant="outline" className={`${WRAPS} text-foreground`} onClick={() => setForm({ ...form, browserEnabled: false })}>Desativar notificações do Windows</Button>}
      </div>
      {update.error && <p role="alert" className="field-error">{errorMessage(update.error)}</p>}
      {update.isSuccess && <p role="status" className="settings-saved">Preferências de notificação salvas.</p>}
      <span className="contents" data-kit="">
        <Button type="submit" className={`${WRAPS} ${BUSY}`} aria-disabled={update.isPending || undefined} disabled={form.upcomingLeadDays < 1 || form.upcomingLeadDays > 14}>Salvar notificações</Button>
      </span>
    </form>
  )
}
