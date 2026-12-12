import { describe, expect, it } from 'vitest'
import { type GanttGranularity, makeTask } from '@ganttra/core'
import { buildTimelineConfig, dateToX } from '@ganttra/ui'
import { captureScrollPosition, resolveScrollLeft } from './ganttPlanning'

describe('GanttView scroll position preservation', () => {
  const scales: GanttGranularity[] = ['day', 'week', 'month', 'quarter']

  it.each(scales)('preserves exact sub-day scrollLeft across %s scale', (granularity) => {
    const tasks = [
      makeTask({ id: 't1', title: 'Alpha', start: '2026-12-01', due: '2026-12-10' }),
      makeTask({ id: 't2', title: 'Beta', start: '2026-12-11', due: '2026-12-28' })
    ]
    const cfg = buildTimelineConfig(tasks, granularity, { zoom: 100, minWidth: 1200 })

    // Test multiple sub-day offsets within a column as well as scrolled distances
    const testPositions = [0, 7, Math.round(cfg.dayWidth * 3.45), Math.round(cfg.dayWidth * 12.8)]
    for (const scrollLeft of testPositions) {
      const pos = captureScrollPosition(cfg, scrollLeft, 142)
      expect(pos.top).toBe(142)
      expect(resolveScrollLeft(cfg, pos)).toBeCloseTo(scrollLeft, 6)
    }
  })

  it('keeps the anchor date at the same viewport X when startDate shifts earlier', () => {
    const baseTasks = [makeTask({ id: 't1', title: 'Core Work', start: '2026-12-05', due: '2026-12-20' })]
    const expandedTasks = [
      makeTask({ id: 't0', title: 'New Early Kickoff', start: '2026-10-15', due: '2026-10-25' }),
      ...baseTasks
    ]

    const cfgBefore = buildTimelineConfig(baseTasks, 'week', { zoom: 100, minWidth: 1200 })
    const scrollLeftBefore = dateToX(cfgBefore, cfgBefore.startDate.add({ days: 8 })) + 13
    const pos = captureScrollPosition(cfgBefore, scrollLeftBefore, 64)

    const cfgAfter = buildTimelineConfig(expandedTasks, 'week', { zoom: 100, minWidth: 1200 })
    const scrollLeftAfter = resolveScrollLeft(cfgAfter, pos)

    // The viewport distance from left edge to any date stays identical
    const anchorScreenXBefore = dateToX(cfgBefore, pos.anchorDate) - scrollLeftBefore
    const anchorScreenXAfter = dateToX(cfgAfter, pos.anchorDate) - scrollLeftAfter
    expect(anchorScreenXAfter).toBeCloseTo(anchorScreenXBefore, 6)
    expect(scrollLeftAfter).toBeGreaterThan(scrollLeftBefore)
  })
})
