import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderHook } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as accounts from '../features/accounts/api'
import * as budgets from '../features/budgets/api'
import * as commitments from '../features/commitments/api'
import * as cards from '../features/credit-cards/api'
import * as rates from '../features/exchange-rates/api'
import * as goals from '../features/goals/api'
import * as conversions from '../features/legacy-conversions/api'
import * as imports from '../features/statement-imports/api'
import * as transactions from '../features/transactions/api'
import * as wishlist from '../features/wishlist/api'

/** What a change to money must have read again. */
const MONEY = [
  'accounts',
  'accounts-overview',
  'budgets',
  'commitments',
  'credit-cards',
  'dashboard',
  'forecast',
  'insights',
  'legacy-conversions',
  'reports',
  'settings',
  'statement-imports',
  'transactions',
  'wishlist',
]

/** Every query root of the app. */
const ROOTS = [
  ...MONEY,
  'auth',
  'categories',
  'category-mapping-rules',
  'exchange-rates',
  'goals',
  'notification-preferences',
  'notifications',
]

/** A rate moves no money: only what shows a converted sum, and the rates. */
const CONVERTED = [
  'accounts',
  'accounts-overview',
  'budgets',
  'dashboard',
  'exchange-rates',
  'insights',
  'reports',
  'wishlist',
]

const file = new File(['x'], 'extrato.csv')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Hook = () => { mutateAsync: (variables: any) => Promise<unknown> }
type Write = [name: string, hook: Hook, variables: unknown, roots: string[]]

const money = (name: string, hook: Hook, variables: unknown = {}, ...extra: string[]): Write => [
  name,
  hook,
  variables,
  [...MONEY, ...extra],
]

const payment: Write[] = [
  money('invoice payment', () => cards.usePayInvoice(1, 2)),
  money('payment reversal', () => cards.useReversePayment(1, 2), 3),
  money('card purchase', () => cards.useCreatePurchase(1)),
  money('purchase edit', () => cards.useUpdatePurchase(1), { purchaseId: 3, request: {} }),
  money('purchase cancel', () => cards.useCancelPurchase(1), 3),
  money('invoice adjustment', () => cards.useCreateAdjustment(1, 2)),
  money('adjustment reversal', () => cards.useReverseAdjustment(1, 2), 3),
  money('card creation', () => cards.useCreateCreditCard()),
  money('card edit', () => cards.useUpdateCreditCard(), { id: 1, request: {} }),
  money('card archive', () => cards.useArchiveCreditCard(), { id: 1, archive: true }),
  // The deleted card's page is still mounted: the list is read, exactly.
  money('card deletion', () => cards.useDeleteCreditCard(), 1),
]

const records: Write[] = [
  money('import confirmation', () => imports.useConfirmImport(), { batchId: 1 }, 'category-mapping-rules'),
  money('import item undo', () => imports.useUndoItem(), { batchId: 1, itemId: 2 }, 'category-mapping-rules'),
  money('import batch undo', () => imports.useUndoBatch(), { batchId: 1 }, 'category-mapping-rules'),
  money('bill posted', () => commitments.useOccurrenceAction(1), { date: '2026-01-05', action: 'materialize' }),
  money('bill reversed', () => commitments.useOccurrenceAction(1), { date: '2026-01-05', action: 'reverse' }),
  money('bill linked', () => commitments.useOccurrenceLink(1), { date: '2026-01-05', entry: null }, 'notifications'),
  money('bill rescheduled', () => commitments.useRescheduleOccurrence(1), { date: '2026-01-05', newDate: '2026-01-06' }),
  money('due bills processed', () => commitments.useProcessDue(), undefined),
  money('legacy credit mapped', () => commitments.useMapLegacyCredit(), { id: 1, request: {} }),
  money('wish bought', () => wishlist.useExecutePurchase(7), { optionId: 1 }),
  money('conversion', () => conversions.useConvertLegacy()),
  money('conversion reversal', () => conversions.useReverseConversion(), { id: 1 }),
  money('batch conversion', () => conversions.useBatchConvert()),
  money('account creation', () => accounts.useCreateAccount()),
  money('account edit', () => accounts.useUpdateAccount(), { account: { id: 1 }, request: {} }),
  money('account deletion', () => accounts.useDeleteAccount(), { id: 1 }),
]

const exchange: Write[] = [
  ['rate creation', () => rates.useCreateExchangeRate(), {}, CONVERTED],
  ['rate edit', () => rates.useUpdateExchangeRate(), { id: 1, request: {} }, CONVERTED],
  ['rate deletion', () => rates.useDeleteExchangeRate(), { id: 1 }, CONVERTED],
  ['rate import', () => rates.useImportRates(), { file, format: 'CSV', onDuplicate: 'SKIP' }, CONVERTED],
]

const budget = { request: { month: '2026-01', categoryId: 1, limitAmount: 10 } }
const goal = { name: 'Meta', targetAmount: 10 }
const snapshot = { merchant: 'Loja', observedOn: '2026-01-05', clientRequestId: 'a' }
const BUDGET = ['budgets', 'dashboard', 'insights', 'settings']
const GOAL = ['dashboard', 'goals', 'insights', 'settings']
const DEFINITION = ['commitments', 'dashboard', 'forecast', 'insights', 'settings', 'wishlist']
const WISH = ['insights', 'settings', 'wishlist']

/** Writes that move no money: a short list, with no gap in it. */
const others: Write[] = [
  ['budget creation', () => budgets.useCreateBudget(), budget, BUDGET],
  ['budget edit', () => budgets.useUpdateBudget(), { id: 1, ...budget }, BUDGET],
  ['budget deletion', () => budgets.useDeleteBudget(), { id: 1 }, BUDGET],
  ['goal creation', () => goals.useCreateGoal(), goal, GOAL],
  ['goal edit', () => goals.useUpdateGoal(), { id: 1, request: goal }, GOAL],
  ['goal contribution', () => goals.useContributeToGoal(), { id: 1, amount: 1 }, GOAL],
  ['goal deletion', () => goals.useDeleteGoal(), { id: 1 }, GOAL],
  ['bill definition', () => commitments.useCreateCommitment(), {}, DEFINITION],
  ['bill definition edit', () => commitments.useUpdateCommitment(), { id: 1, request: {} }, DEFINITION],
  ['bill definition deletion', () => commitments.useDeleteCommitment(), 1, DEFINITION],
  ['bill pause', () => commitments.useSetCommitmentActive(), { id: 1, active: false }, DEFINITION],
  ['wish creation', () => wishlist.useCreateWishlistItem(), { name: 'Fone' }, WISH],
  ['wish edit', () => wishlist.useUpdateWishlistItem(), { id: 7, request: { name: 'Fone' } }, WISH],
  ['wish deletion', () => wishlist.useDeleteWishlistItem(), { id: 7, name: 'Fone' }, WISH],
  ['option creation', () => wishlist.useAddOption(7), {}, WISH],
  ['option edit', () => wishlist.useUpdateOption(7), { optionId: 1, request: {} }, WISH],
  ['option deletion', () => wishlist.useDeleteOption(7), { id: 1 }, WISH],
  ['price note', () => wishlist.useCreatePriceSnapshot(7), snapshot, ['settings', 'wishlist']],
  ['price note updating its option', () => wishlist.useCreatePriceSnapshot(7), { ...snapshot, updateLinkedOption: true }, WISH],
  ['price captured', () => wishlist.useCaptureOptionPrice(7, 1), {}, ['settings', 'wishlist']],
  ['price note edit', () => wishlist.useUpdatePriceSnapshot(7), { id: 1, request: snapshot }, ['settings', 'wishlist']],
  ['price note deletion', () => wishlist.useDeletePriceSnapshot(7), { id: 1 }, ['settings', 'wishlist']],
  // Its history sits under `statement-imports`, whose root is not read again.
  ['statement upload', () => imports.useUploadStatement(), { accountId: 1, file }, ['settings']],
]

/** A refused write reads again what it already did before, and no more. */
const CORE = ['accounts', 'budgets', 'dashboard', 'forecast', 'insights', 'transactions']
const IMPORT_REFUSED = [...CORE, 'category-mapping-rules', 'statement-imports']
const refused: Write[] = [
  ['invoice payment', () => cards.usePayInvoice(1, 2), {}, []],
  ['card deletion', () => cards.useDeleteCreditCard(), 1, []],
  ['import confirmation', () => imports.useConfirmImport(), { batchId: 1 }, IMPORT_REFUSED],
  ['import item undo', () => imports.useUndoItem(), { batchId: 1, itemId: 2 }, IMPORT_REFUSED],
  ['import batch undo', () => imports.useUndoBatch(), { batchId: 1 }, IMPORT_REFUSED],
  ['bill posted', () => commitments.useOccurrenceAction(1), { date: '2026-01-05', action: 'materialize' }, [...CORE, 'commitments', 'credit-cards']],
  ['bill linked', () => commitments.useOccurrenceLink(1), { date: '2026-01-05', entry: null }, [...CORE, 'commitments', 'credit-cards', 'notifications', 'reports']],
  ['wish bought', () => wishlist.useExecutePurchase(7), { optionId: 1 }, []],
  ['conversion', () => conversions.useConvertLegacy(), {}, []],
  ['batch conversion', () => conversions.useBatchConvert(), {}, [...CORE, 'credit-cards', 'legacy-conversions']],
  ['account creation', () => accounts.useCreateAccount(), {}, []],
  ['rate creation', () => rates.useCreateExchangeRate(), {}, []],
  ['rate deletion', () => rates.useDeleteExchangeRate(), { id: 1 }, ['exchange-rates']],
  ['budget creation', () => budgets.useCreateBudget(), budget, []],
  ['statement upload', () => imports.useUploadStatement(), { accountId: 1, file }, []],
]

/**
 * Runs a write against a server that answers `status`, with `keys` in the cache;
 * returns the keys left to be read again.
 */
async function keysReadAgain(hook: Hook, variables: unknown, status: number, keys: unknown[][]) {
  vi.stubGlobal('fetch', async () => new Response('{}', { status }))
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
  for (const key of keys) client.setQueryData(key, {})
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const { result, unmount } = renderHook(hook, { wrapper })
  const outcome = await result.current.mutateAsync(variables).then(
    () => 'saved',
    () => 'refused',
  )
  expect(outcome).toBe(status < 400 ? 'saved' : 'refused')
  const read = keys.filter((key) => client.getQueryState(key)?.isInvalidated)
  unmount()
  client.clear()
  return read
}

async function rootsReadAgain(hook: Hook, variables: unknown, status: number) {
  const keys = ROOTS.map((root) => [root])
  const read = await keysReadAgain(hook, variables, status, keys)
  return read.map(([root]) => root as string).sort()
}

const COMMITMENT_VIEWS = [
  ['commitments'],
  ['commitments', 'upcoming', 2],
  ['commitments', 1, 'occurrences', '2026-01-01', '2026-01-31'],
]
/** As the occurrences dialog and the home row key them. */
const LINK_CANDIDATES = [
  ['commitments', 1, 'link-candidates', '2026-01-05'],
  ['commitments', 1, 'link-candidates', '2026-01-05', 7],
]

/** Writes made outside the commitments feature: they leave the candidates alone. */
const elsewhere: Write[] = [
  money('transaction', () => transactions.useCreateTransaction()),
  money('invoice payment', () => cards.usePayInvoice(1, 2)),
  money('account creation', () => accounts.useCreateAccount()),
]

/** Writes of the commitments feature: the candidates are part of what they read again. */
const ofCommitments: [name: string, hook: Hook, variables: unknown, status: number][] = [
  ['bill posted', () => commitments.useOccurrenceAction(1), { date: '2026-01-05', action: 'materialize' }, 200],
  ['bill posting refused', () => commitments.useOccurrenceAction(1), { date: '2026-01-05', action: 'materialize' }, 422],
  ['bill linked', () => commitments.useOccurrenceLink(1), { date: '2026-01-05', entry: null }, 200],
  ['bill link refused', () => commitments.useOccurrenceLink(1), { date: '2026-01-05', entry: null }, 422],
  ['bill rescheduled', () => commitments.useRescheduleOccurrence(1), { date: '2026-01-05', newDate: '2026-01-06' }, 200],
  ['due bills processed', () => commitments.useProcessDue(), undefined, 200],
  ['legacy credit mapped', () => commitments.useMapLegacyCredit(), { id: 1, request: {} }, 200],
  ['bill definition', () => commitments.useCreateCommitment(), {}, 200],
  ['bill definition edit', () => commitments.useUpdateCommitment(), { id: 1, request: {} }, 200],
  ['bill definition deletion', () => commitments.useDeleteCommitment(), 1, 200],
  ['bill pause', () => commitments.useSetCommitmentActive(), { id: 1, active: false }, 200],
]

describe('what is read again after a write', () => {
  afterEach(() => vi.unstubAllGlobals())

  describe.each([
    ['invoices and cards', payment],
    ['statements, bills, wishes, conversions and accounts', records],
    ['exchange rates', exchange],
    ['writes that move no money', others],
  ])('%s', (_group, writes) => {
    it.each(writes)('%s', async (_name, hook, variables, roots) => {
      expect(await rootsReadAgain(hook, variables, 200)).toEqual([...roots].sort())
    })
  })

  describe('link candidates', () => {
    const keys = [...COMMITMENT_VIEWS, ...LINK_CANDIDATES]

    it.each(elsewhere)('are left alone by: %s', async (_name, hook, variables) => {
      expect(await keysReadAgain(hook, variables, 200, keys)).toEqual(COMMITMENT_VIEWS)
    })

    it.each(ofCommitments)('are read again by: %s', async (_name, hook, variables, status) => {
      expect(await keysReadAgain(hook, variables, status, keys)).toEqual(keys)
    })
  })

  describe('a refused write', () => {
    it.each(refused)('%s', async (_name, hook, variables, roots) => {
      expect(await rootsReadAgain(hook, variables, 422)).toEqual([...roots].sort())
    })
  })
})
