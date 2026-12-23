import { isDesktopApp } from '../lib/desktop'
import { useConnection, type ConnectionState } from '../offline/connection'
import { useOptionalVault, type VaultState } from '../offline/VaultProvider'

export interface ConnectionNotice {
  /** The frame's banner. */
  banner: string
  /** Why a form cannot save now; null when a save is sent or queued. */
  refusal: string | null
}

const WAIT = 'Deixe esta janela aberta e salve quando o Finora responder.'
const UNLOCK = 'Para anotar enquanto isso, recarregue o Finora e digite a senha offline (o que está digitado aqui se perde).'

function noticeFor(state: ConnectionState, vault: VaultState | undefined): ConnectionNotice | null {
  if (state === 'ONLINE') return null
  // The Windows app has no queue and holds no request: the API is on this
  // computer, so a save is sent whatever the network says, and fails if unanswered.
  if (isDesktopApp()) {
    return { banner: 'Sem resposta do Finora. Nada novo pode ser salvo agora.', refusal: null }
  }
  // A request sent now either arrives or fails with a message; nothing waits.
  if (state === 'RECONNECTING') return { banner: 'Reconectando ao Finora…', refusal: null }
  switch (vault) {
    case 'UNLOCKED_OFFLINE':
      return {
        banner: 'O Finora não está respondendo. Algumas alterações ficam na fila até ele voltar.',
        refusal: null,
      }
    case 'ABSENT':
      return {
        banner: 'O Finora não está respondendo. Este computador não tem cópia offline, então nada novo pode ser salvo até ele voltar.',
        refusal: `O Finora não está respondendo, e este computador não tem cópia offline: não dá para salvar agora. ${WAIT}`,
      }
    case 'LOCKED':
    case 'CORRUPTED':
      return {
        banner: 'O Finora não está respondendo. A cópia offline está bloqueada, então nada novo pode ser salvo.',
        refusal: `O Finora não está respondendo, e a cópia offline está bloqueada. ${WAIT} ${UNLOCK}`,
      }
    case 'UNLOCKED_ONLINE':
      return {
        banner: 'O Finora não está respondendo. A cópia offline foi aberta com ele respondendo, então nada novo pode ser salvo agora.',
        refusal: `O Finora não está respondendo, e a cópia offline foi aberta com ele respondendo: ela não recebe lançamentos agora. ${WAIT} ${UNLOCK}`,
      }
    default:
      return { banner: 'O Finora não está respondendo.', refusal: `O Finora não está respondendo: não dá para salvar agora. ${WAIT}` }
  }
}

/**
 * What the app says about the connection, decided in one place so the banner, the
 * offline label and the forms never disagree. Writes are never held: a request is
 * sent at once, and only a copy unlocked without a connection queues it.
 */
export function useConnectionNotice(): ConnectionNotice | null {
  const { state } = useConnection()
  const vault = useOptionalVault()
  return noticeFor(state, vault?.state)
}
