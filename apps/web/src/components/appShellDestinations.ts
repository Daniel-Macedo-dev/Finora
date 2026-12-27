/**
 * Where the frame can take a person. The four places are always in sight; every
 * other destination is in the menu of its group, and listed by "Ir para…".
 * Together they are every page of App.tsx that has an address of its own, which
 * a test compares.
 */

export interface Destination {
  to: string
  label: string
}

export interface ListedDestination extends Destination {
  /** A few plain words about the page, also searched by the filter. */
  words: string
}

export interface DestinationGroup {
  label: string
  items: ReadonlyArray<ListedDestination>
}

export const PLACES: ReadonlyArray<Destination> = [
  { to: '/dashboard', label: 'Início' },
  { to: '/accounts', label: 'Contas' },
  { to: '/credit-cards', label: 'Cartões' },
  { to: '/budgets', label: 'Orçamentos' },
]

/* No group is called like a field of a page form ("Conta", "Cartões"). */
export const DESTINATION_GROUPS: ReadonlyArray<DestinationGroup> = [
  {
    label: 'Acompanhar',
    items: [
      { to: '/month-summary', label: 'Resumo do mês', words: 'como está o mês' },
      { to: '/transactions', label: 'Transações', words: 'o que entrou e saiu' },
      { to: '/reports', label: 'Relatório anual', words: 'o ano, mês a mês' },
    ],
  },
  {
    label: 'Registrar',
    items: [
      { to: '/statement-imports', label: 'Importar extrato', words: 'arquivo do banco' },
      { to: '/commitments', label: 'Recorrentes', words: 'o que se repete' },
      { to: '/legacy-credit', label: 'Crédito legado', words: 'compras antigas no crédito' },
    ],
  },
  {
    label: 'Planejar',
    items: [
      { to: '/goals', label: 'Metas', words: 'quanto já juntei' },
      { to: '/forecast', label: 'Previsão', words: 'como fica o saldo' },
      { to: '/wishlist', label: 'Lista de desejos', words: 'o que quero comprar' },
    ],
  },
  {
    label: 'Ajustes',
    items: [
      { to: '/exchange-rates', label: 'Câmbio', words: 'cotações das moedas' },
      { to: '/settings', label: 'Configurações', words: 'tema, moeda e exportação' },
      { to: '/profile', label: 'Minha conta', words: 'perfil, nome e senha' },
      { to: '/notifications', label: 'Notificações', words: 'avisos recebidos' },
      { to: '/offline-sync', label: 'Sincronização offline', words: 'o que falta enviar' },
    ],
  },
]

/** Lower case and without accents, so "cambio" finds "Câmbio". */
function plain(text: string): string {
  return text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase()
}

/** The groups that still have something once every typed word is matched. */
export function filterDestinations(query: string): DestinationGroup[] {
  const terms = plain(query).split(/\s+/).filter(Boolean)
  return DESTINATION_GROUPS.map((group) => ({
    label: group.label,
    items: group.items.filter((item) => {
      const text = plain(`${item.label} ${item.words}`)
      return terms.every((term) => text.includes(term))
    }),
  })).filter((group) => group.items.length > 0)
}
