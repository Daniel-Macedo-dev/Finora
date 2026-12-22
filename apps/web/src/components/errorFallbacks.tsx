import type { FallbackProps } from 'react-error-boundary'
import { useConnection } from '../offline/connection'
import { useOptionalVault } from '../offline/VaultProvider'
import { usePwa } from '../pwa/PwaProvider'
import ErrorScreen from './ErrorScreen'
import { PageLoadError } from './lazyPage'
import { reloadApp } from './reloadApp'
import { useDataRetry } from './useDataRetry'

const PAGE_TITLE = 'Não foi possível abrir esta página'
const APP_TITLE = 'Não foi possível abrir o Finora'

/**
 * A button of an error screen. It stays enabled while the copy is unlocked
 * offline: none of these writes anything, and the shell's sweep would otherwise
 * disable the only way out of the screen.
 */
function ErrorAction({ label, onClick, busy }: { label: string; onClick: () => void; busy?: boolean }) {
  return (
    // Not `disabled` while busy: that would drop the focus to the page's body.
    <button type="button" className="btn btn-secondary" data-offline-allowed="true" onClick={onClick} aria-disabled={busy || undefined}>
      {label}
    </button>
  )
}

interface CrashProps extends FallbackProps {
  claimSecondChance: () => boolean
}

/** "Tentar novamente" after a crash: it asks the server again before drawing. */
function RetryAction({ resetErrorBoundary, claimSecondChance }: Omit<CrashProps, 'error'>) {
  const { retry, retrying } = useDataRetry(resetErrorBoundary, claimSecondChance)
  return <ErrorAction label={retrying ? 'Tentando…' : 'Tentar novamente'} onClick={retry} busy={retrying} />
}

/** Fetches the application again: the waiting version when there is one. */
function ReloadAction() {
  const pwa = usePwa()
  return pwa.updateAvailable
    ? <ErrorAction label="Atualizar agora" onClick={() => void pwa.applyUpdate()} />
    : <ErrorAction label="Recarregar o aplicativo" onClick={reloadApp} />
}

/** The key of an unlocked copy lives in memory only, so a reload locks it. */
function useReloadNote(): string {
  const state = useOptionalVault()?.state
  return state === 'UNLOCKED_ONLINE' || state === 'UNLOCKED_OFFLINE'
    ? ' Depois disso, a cópia offline pede a senha local de novo.'
    : ''
}

function LoadFailure({ outsideShell = false }: { outsideShell?: boolean }) {
  const pwa = usePwa()
  const connection = useConnection()
  const reloadNote = useReloadNote()

  // A waiting version is already on the device, so it works without a connection.
  if (pwa.updateAvailable) {
    return (
      <ErrorScreen
        title={PAGE_TITLE}
        description="Há uma nova versão do Finora, e o arquivo desta página não foi baixado."
        hint={`Atualize o aplicativo para abrir a página.${reloadNote}`}
        actions={<ReloadAction />}
      />
    )
  }

  // Reloading now would not fetch the file, and could lose the application too.
  if (connection.state !== 'ONLINE') {
    return (
      <ErrorScreen
        title={PAGE_TITLE}
        description="Sem conexão com o Finora, e esta página ainda não foi baixada neste dispositivo."
        hint={outsideShell
          ? 'Tente novamente quando a conexão voltar.'
          : 'Abra outra página pelo menu ou espere a conexão voltar.'}
        // Inside the shell the connection banner already has this button.
        actions={outsideShell && <ErrorAction label="Tentar novamente" onClick={connection.retry} />}
      />
    )
  }

  return (
    <ErrorScreen
      title={PAGE_TITLE}
      description="O arquivo desta página não foi baixado. Isso pode acontecer quando uma nova versão do Finora é publicada."
      hint={`Recarregue o aplicativo para abrir a página.${reloadNote}`}
      actions={<ReloadAction />}
    />
  )
}

/** In place of one page: the navigation around it keeps working. */
export function PageFallback({ error, ...crash }: CrashProps) {
  if (error instanceof PageLoadError) return <LoadFailure />
  return (
    <ErrorScreen
      title={PAGE_TITLE}
      description="Um erro interrompeu esta página. O restante do Finora continua funcionando."
      hint="Tente novamente ou abra outra página pelo menu."
      actions={<RetryAction {...crash} />}
    />
  )
}

function ShellFailure(crash: Omit<CrashProps, 'error'>) {
  const reloadNote = useReloadNote()
  const { updateAvailable } = usePwa()
  return (
    <ErrorScreen
      title={APP_TITLE}
      description="Um erro interrompeu a tela do aplicativo."
      hint={`Tente novamente. Se o erro continuar, ${updateAvailable ? 'atualize' : 'recarregue'} o aplicativo.${reloadNote}`}
      actions={(
        <>
          <RetryAction {...crash} />
          <ReloadAction />
        </>
      )}
    />
  )
}

/** In place of the whole screen, with the providers (and the vault) still mounted. */
export function ScreenFallback({ error, ...crash }: CrashProps) {
  return (
    <main className="error-screen">
      {error instanceof PageLoadError
        ? <LoadFailure outsideShell />
        : <ShellFailure {...crash} />}
    </main>
  )
}

/**
 * A provider failed, so nothing from the providers can be used. There is no
 * retry: mounting them again over the data already in memory is not safe.
 */
export function LastResortFallback() {
  return (
    <main className="error-screen">
      <ErrorScreen
        title={APP_TITLE}
        description="Um erro interrompeu o aplicativo."
        hint="Recarregue o aplicativo para continuar."
        actions={<ErrorAction label="Recarregar o aplicativo" onClick={reloadApp} />}
      />
    </main>
  )
}
