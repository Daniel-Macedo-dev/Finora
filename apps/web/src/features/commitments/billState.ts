import type { ForecastEvent } from '../forecast/types'
import { todayIso } from '../../lib/month'
import type { Commitment } from './types'

/**
 * What the forecast says is late, per definition. Nothing is computed here: the
 * API marks each event, this only indexes the marked ones.
 */
export interface LateBill {
  /** The oldest late due date; absent in offline copies saved before it existed. */
  since?: string
  /** Scheduled dates of the late occurrences, when the events carry them. */
  scheduledDates: Set<string>
}

export function lateBills(events: ForecastEvent[]): Map<number, LateBill> {
  const bills = new Map<number, LateBill>()
  for (const event of events) {
    if (event.commitmentId === null || event.dueStatus !== 'LATE') continue
    const bill = bills.get(event.commitmentId) ?? { scheduledDates: new Set<string>() }
    if (event.dueDate && (!bill.since || event.dueDate < bill.since)) bill.since = event.dueDate
    if (event.scheduledDate) bill.scheduledDates.add(event.scheduledDate)
    bills.set(event.commitmentId, bill)
  }
  return bills
}

export type BillWord = 'Falhou' | 'Atrasada' | 'Pausada' | 'Encerrada'
export type BillGroup = 'need' | 'active' | 'folded'

export interface BillState {
  /** Only an exception has a word: the forecast cannot prove that nothing is owed. */
  word: BillWord | null
  group: BillGroup
  ended: boolean
  paused: boolean
  late: LateBill | null
}

/** `late` is null while the forecast has not answered or could not be read. */
export function billState(commitment: Commitment, late: Map<number, LateBill> | null): BillState {
  const ended = commitment.endDate !== null && commitment.endDate < todayIso()
  const paused = !ended && !commitment.active
  // Pausing drops the mark; ending does not forgive what already fell due.
  const lateBill = commitment.active ? (late?.get(commitment.id) ?? null) : null
  const base = { ended, paused, late: lateBill }
  if (commitment.failedOccurrences > 0) return { ...base, word: 'Falhou', group: 'need' }
  if (lateBill) return { ...base, word: 'Atrasada', group: 'need' }
  if (ended) return { ...base, word: 'Encerrada', group: 'folded' }
  if (paused) return { ...base, word: 'Pausada', group: 'folded' }
  return { ...base, word: null, group: 'active' }
}
