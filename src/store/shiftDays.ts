import { daysBetween, parsePlainDate } from '@ganttra/core'

/** Resolves `+5`, `-3`, or an absolute `YYYY-MM-DD` target start date into a day offset. */
export function resolveProjectShiftDays(input: string, earliestStartIso: string | null): number | null {
  const trimmed = input.trim()
  if (!trimmed) return null
  if (/^[+-]?\d+$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10)
    return Number.isFinite(n) && n !== 0 ? n : null
  }
  if (earliestStartIso && parsePlainDate(trimmed)) {
    const delta = daysBetween(earliestStartIso, trimmed)
    return delta !== 0 ? delta : null
  }
  return null
}
