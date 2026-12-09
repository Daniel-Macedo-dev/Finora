import type { CurrencyCode } from '../../lib/money'

export type GoalStatus = 'IN_PROGRESS' | 'COMPLETED' | 'ARCHIVED'

export interface Goal {
  id: number
  name: string
  /** Authoritative currency of every amount of the goal. */
  currency: CurrencyCode
  targetAmount: number
  currentAmount: number
  remainingAmount: number
  percentAchieved: number
  targetDate: string | null
  status: GoalStatus
  suggestedMonthlyContribution: number | null
  /** Optimistic version; an offline edit sends the one the user actually saw. */
  version: number
}

export interface GoalRequest {
  name: string
  /** Only honoured on create: a goal keeps its currency for life. */
  currency?: CurrencyCode
  targetAmount: number
  currentAmount?: number
  targetDate?: string | null
  archived?: boolean
}
