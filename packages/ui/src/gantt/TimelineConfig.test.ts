import { describe, it, expect } from 'vitest'
import { makeTask, Temporal } from '@ganttra/core'
import {
  buildTimelineConfig,
  clampZoom,
  dateToX,
  getSnapPoints,
  nonWorkingDay,
  resolveAdaptiveZoom,
  stepZoom,
  xToDate,
  xToLastDate
} from './TimelineConfig'

const tasks = [makeTask({ start: '2026-03-10', due: '2026-04-20' })]

describe('buildTimelineConfig', () => {
  it('spans at least three years at year granularity', () => {
    const cfg = buildTimelineConfig(tasks, 'year')
    expect(cfg.totalDays).toBeGreaterThanOrEqual(1095)
  })

  it('starts a year timeline on the first of a month', () => {
    const cfg = buildTimelineConfig(tasks, 'year')
    expect(cfg.startDate.day).toBe(1)
  })

  it('runs on past the tasks until the shown days fill the minimum width', () => {
    const minWidth = 20000
    const hideWeekends = nonWorkingDay({ weekends: true }, [])
    const cfg = buildTimelineConfig(tasks, 'year', { zoom: 50, isHidden: hideWeekends, minWidth })
    expect(cfg.totalWidth).toBeGreaterThanOrEqual(minWidth)
    expect(cfg.totalWidth - cfg.dayWidth).toBeLessThan(minWidth)
    expect(cfg.endDate.since(cfg.startDate, { largestUnit: 'days' }).days).toBe(cfg.totalDays)
  })

  it('gives a year column less width than a quarter column', () => {
    expect(buildTimelineConfig(tasks, 'year').dayWidth).toBeLessThan(buildTimelineConfig(tasks, 'quarter').dayWidth)
  })
})

describe('getSnapPoints', () => {
  it('snaps to month starts at year granularity', () => {
    const cfg = buildTimelineConfig(tasks, 'year')
    const points = getSnapPoints(cfg)
    const march = Temporal.PlainDate.from('2026-03-01')
    expect(points).toContain(dateToX(cfg, march))
    expect(points).not.toContain(dateToX(cfg, march.add({ days: 1 })))
  })
})

describe('zoom', () => {
  it('scales the day width within limits', () => {
    const base = buildTimelineConfig(tasks, 'week').dayWidth
    expect(buildTimelineConfig(tasks, 'week', { zoom: 200 }).dayWidth).toBe(base * 2)
    expect(buildTimelineConfig(tasks, 'week', { zoom: 1000 }).dayWidth).toBe(base * 4)
    expect(buildTimelineConfig(tasks, 'week', { zoom: 10 }).dayWidth).toBe(base / 2)
  })

  it('steps through the stops and stops at either end', () => {
    expect(stepZoom(100, 1)).toBe(110)
    expect(stepZoom(105, -1)).toBe(100)
    expect(stepZoom(400, 1)).toBe(400)
    expect(stepZoom(50, -1)).toBe(50)
    expect(clampZoom(123.6)).toBe(124)
  })

  it('transitions continuously across day, week, month, and quarter scales', () => {
    // Zooming out from day smoothly enters week -> month -> quarter
    const toWeek = resolveAdaptiveZoom('day', 80, 0.7) // ~24.6 px/day -> week ~112%
    expect(toWeek.granularity).toBe('week')
    expect(toWeek.zoom).toBeGreaterThan(100)

    const toMonth = resolveAdaptiveZoom('week', 75, 0.7) // ~11.55 px/day -> month ~128%
    expect(toMonth.granularity).toBe('month')
    expect(toMonth.zoom).toBeGreaterThan(100)

    const toQuarter = resolveAdaptiveZoom('month', 85, 0.7) // ~5.35 px/day -> quarter ~107%
    expect(toQuarter.granularity).toBe('quarter')

    // Zooming back in from quarter enters month -> week -> day
    const backToMonth = resolveAdaptiveZoom('quarter', 120, 1.5) // ~9 px/day -> month 100%
    expect(backToMonth.granularity).toBe('month')

    const backToDay = resolveAdaptiveZoom('week', 135, 1.3) // ~38.6 px/day -> day ~88%
    expect(backToDay.granularity).toBe('day')

    // Clamps cleanly at extremes
    expect(resolveAdaptiveZoom('quarter', 50, 0.1)).toEqual({ granularity: 'quarter', zoom: 50 })
    expect(resolveAdaptiveZoom('day', 300, 10)).toEqual({ granularity: 'day', zoom: 300 })
  })
})

describe('non-working days', () => {
  const week = [makeTask({ start: '2026-03-02', due: '2026-03-13' })]
  const cfg = buildTimelineConfig(week, 'day', {
    isHidden: nonWorkingDay({ weekends: true, holidays: true }, ['2026-03-10'])
  })
  const date = (iso: string) => Temporal.PlainDate.from(iso)

  it('gives hidden days no width', () => {
    const friday = dateToX(cfg, date('2026-03-06'))
    expect(dateToX(cfg, date('2026-03-07'))).toBe(friday + cfg.dayWidth)
    expect(dateToX(cfg, date('2026-03-09'))).toBe(friday + cfg.dayWidth)
    expect(dateToX(cfg, date('2026-03-11'))).toBe(dateToX(cfg, date('2026-03-10')))
    expect(cfg.totalWidth).toBeLessThan(cfg.totalDays * cfg.dayWidth)
  })

  it('reads a column edge back as the shown day on either side of it', () => {
    const monday = dateToX(cfg, date('2026-03-09'))
    expect(xToDate(cfg, monday).toString()).toBe('2026-03-09')
    expect(xToLastDate(cfg, monday).toString()).toBe('2026-03-06')
    expect(xToLastDate(cfg, dateToX(cfg, date('2026-03-11'))).toString()).toBe('2026-03-09')
  })

  it('leaves the axis alone when nothing is hidden', () => {
    expect(nonWorkingDay({}, ['2026-03-10'])).toBeUndefined()
    expect(nonWorkingDay({ holidays: true }, [])).toBeUndefined()
  })
})
