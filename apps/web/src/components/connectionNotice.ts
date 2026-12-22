import { useSyncExternalStore } from 'react'
import { onlineManager } from '@tanstack/react-query'
import { useConnection, type ConnectionState } from '../offline/connection'
import { useOptionalVault, type VaultState } from '../offline/VaultProvider'

export interface ConnectionNotice {
  /** The frame's banner. */
  banner: string
  /** Why a form cannot save now; null when a save is sent or queued. */
  refusal: string | null
  /** Said wherever a queue would be promised, when an unlocked copy cannot take writes. */
  noQueue?: string
}

const WAIT = 'Deixe esta janela aberta e salve quando a conexão voltar.'
const UNLOCK = 'Para anotar sem internet, recarregue o Finora e digite a senha offline (o que está digitado aqui se perde).'

function noticeFor(
  state: ConnectionState,
  vault: VaultState | undefined,
  held: boolean,
): ConnectionNotice | null {
  if (held && vault === 'UNLOCKED_OFFLINE') {
    return {
      banner: 'Sem conexão. Ela caiu com o Finora já aberto, então nada entra na fila agora.',
      refusal: `Sem conexão, e ela caiu com o Finora já aberto: a fila não recebe lançamentos agora. ${WAIT} ${UNLOCK}`,
      noQueue: 'Nada entra na fila agora: recarregue o Finora e digite a senha offline.',
    }
  }
  const connection = held ? 'OFFLINE' : state
  if (connection === 'ONLINE') return null
  // A request sent now either arrives or fails with a message; nothing waits.
  if (connection === 'RECONNECTING') return { banner: 'Reconectando ao Finora…', refusal: null }
  switch (vault) {
    case 'UNLOCKED_OFFLINE':
      return {
        banner: 'Sem conexão. Algumas alterações podem ser feitas e ficam na fila até a conexão voltar.',
        refusal: null,
      }
    case 'ABSENT':
      return {
        banner: 'Sem conexão. Este aparelho não tem cópia offline, então nada novo pode ser salvo até a conexão voltar.',
        refusal: `Sem conexão, e este aparelho não tem cópia offline: não dá para salvar agora. ${WAIT}`,
      }
    case 'LOCKED':
    case 'CORRUPTED':
      return {
        banner: 'Sem conexão. A cópia offline está bloqueada, então nada novo pode ser salvo.',
        refusal: `Sem conexão, e a cópia offline está bloqueada. ${WAIT} ${UNLOCK}`,
      }
    case 'UNLOCKED_ONLINE':
      return {
        banner: 'Sem conexão. A cópia offline foi aberta com internet, então nada novo pode ser salvo agora.',
        refusal: `Sem conexão, e a cópia offline foi aberta com internet: ela não recebe lançamentos agora. ${WAIT} ${UNLOCK}`,
      }
    default:
      return { banner: 'Sem conexão.', refusal: `Sem conexão: não dá para salvar agora. ${WAIT}` }
  }
}

/**
 * What the app says about the connection, decided in one place so the banner, the
 * offline label and the forms never disagree. Only a copy unlocked without a
 * connection queues, and only while React Query still runs writes: after the
 * browser says offline it holds them, queued ones included.
 */
export function useConnectionNotice(): ConnectionNotice | null {
  const { state } = useConnection()
  const vault = useOptionalVault()
  // Asked directly: a late answer can put the connection state back to ONLINE.
  const held = !useSyncExternalStore(onlineManager.subscribe, () => onlineManager.isOnline())
  return noticeFor(state, vault?.state, held)
}
