import { describe, expect, it } from 'vitest'
import { resolveProjectShiftDays } from './shiftDays'

describe('resolveProjectShiftDays', () => {
  it('parses signed numeric day offsets cleanly', () => {
    expect(resolveProjectShiftDays('+5', '2026-12-01')).toBe(5)
    expect(resolveProjectShiftDays('-3', '2026-12-01')).toBe(-3)
    expect(resolveProjectShiftDays('0', '2026-12-01')).toBeNull()
  })

  it('computes offset from an absolute YYYY-MM-DD target date relative to earliest task start', () => {
    expect(resolveProjectShiftDays('2026-12-10', '2026-12-03')).toBe(7)
    expect(resolveProjectShiftDays('not-a-date', '2026-12-03')).toBeNull()
  })
})
