import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { addMonths, todayIso } from './month'

describe('addMonths', () => {
  it('moves forward across year boundaries', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01')
  })

  it('moves backward across year boundaries', () => {
    expect(addMonths('2026-01', -1)).toBe('2025-12')
  })

  it('handles multi-month jumps', () => {
    expect(addMonths('2026-07', 6)).toBe('2027-01')
    expect(addMonths('2026-07', -7)).toBe('2025-12')
  })
})

describe('todayIso', () => {
  const originalTz = process.env.TZ

  beforeAll(() => {
    process.env.TZ = 'America/Sao_Paulo'
  })

  afterAll(() => {
    if (originalTz === undefined) delete process.env.TZ
    else process.env.TZ = originalTz
  })

  it('formats the local calendar day of the given instant, not the UTC day', () => {
    // 22:30 in São Paulo (UTC-3) is already the next day in UTC.
    const lateEvening = new Date('2026-03-15T01:30:00Z')
    expect(lateEvening.toISOString().slice(0, 10)).toBe('2026-03-15')
    expect(todayIso(lateEvening)).toBe('2026-03-14')
  })

  it('formats the local day of a date shifted by calendar days', () => {
    const shifted = new Date('2026-03-15T01:30:00Z')
    shifted.setDate(shifted.getDate() - 92)
    expect(todayIso(shifted)).toBe('2025-12-12')
  })

  it('still defaults to the current instant', () => {
    expect(todayIso()).toBe(todayIso(new Date()))
  })
})
