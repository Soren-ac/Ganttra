// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { DEFAULT_STATUSES, makeTask } from '@ganttra/core'
import { svgEl } from '#dom'
import { BAR_PADDING, ROW_HEIGHT, buildTimelineConfig } from './TimelineConfig'
import { drawMilestoneLabels, drawTaskBar, rollupTaskSpan, truncateBarLabel } from './bars'

describe('truncateBarLabel', () => {
  it('keeps short Latin and CJK titles intact when width suffices', () => {
    expect(truncateBarLabel('Token audit', 120)).toBe('Token audit')
    expect(truncateBarLabel('统一规范', 60)).toBe('统一规范')
  })

  it('budgets wider glyphs for CJK titles so labels stay inside bar bounds', () => {
    const clipped = truncateBarLabel('改造进度条与看板卡片为 GPU 合成层动效', 75)
    expect(clipped.endsWith('…')).toBe(true)
    expect(clipped.length).toBeLessThanOrEqual(7)
  })
})

describe('rollupTaskSpan', () => {
  it('computes earliest start, latest due, and leaf average progress across subtasks', () => {
    const parent = makeTask({
      id: 'p1',
      start: '2026-12-05',
      due: '2026-12-08',
      progress: 0,
      subtasks: [
        makeTask({ id: 's1', start: '2026-12-01', due: '2026-12-04', progress: 100 }),
        makeTask({ id: 's2', start: '2026-12-06', due: '2026-12-14', progress: 50 })
      ]
    })
    const span = rollupTaskSpan(parent)
    expect(span?.start.toString()).toBe('2026-12-01')
    expect(span?.due.toString()).toBe('2026-12-14')
    expect(span?.progress).toBe(75)
  })
})

describe('drawTaskBar parent rendering', () => {
  it('draws parent tasks at full height with an in-bar label and no summary caps', () => {
    const parent = makeTask({
      id: 'parent',
      title: 'Design System',
      start: '2026-12-01',
      due: '2026-12-10',
      subtasks: [makeTask({ id: 'sub', start: '2026-12-02', due: '2026-12-08', progress: 60 })]
    })
    const cfg = buildTimelineConfig([parent], 'week', { zoom: 100 })
    const svg = svgEl('svg', { width: cfg.totalWidth, height: 200 })
    const headerSvg = svgEl('svg', { width: cfg.totalWidth, height: 56 })
    const g = svgEl('g')
    svg.appendChild(g)

    const drawn = drawTaskBar(
      g,
      { svgEl: svg, headerSvgEl: headerSvg, cfg, weekLabel: 'weekNumber' },
      DEFAULT_STATUSES,
      parent,
      0,
      '#6366f1'
    )
    expect(drawn).not.toBeNull()
    expect(drawn?.height).toBe(ROW_HEIGHT - BAR_PADDING * 2)
    expect(g.querySelector('.pm-gantt-summary-cap')).toBeNull()
    expect(g.querySelector('.pm-gantt-bar-label')?.textContent).toBe('Design System')
    expect(g.querySelector('.pm-gantt-parent-rail')).not.toBeNull()
  })
})

describe('drawMilestoneLabels', () => {
  it('avoids horizontal overlap when two milestones share the same date', () => {
    const m1 = makeTask({ id: 'm1', title: 'Alpha RC', type: 'milestone', start: '2026-12-20', due: '2026-12-20' })
    const m2 = makeTask({ id: 'm2', title: 'Beta Launch', type: 'milestone', start: '2026-12-20', due: '2026-12-20' })
    const cfg = buildTimelineConfig([m1, m2], 'week', { zoom: 100 })
    const svg = svgEl('svg', { width: cfg.totalWidth, height: 200 })
    const headerSvg = svgEl('svg', { width: cfg.totalWidth, height: 56 })

    drawMilestoneLabels({ svgEl: svg, headerSvgEl: headerSvg, cfg, weekLabel: 'weekNumber' }, DEFAULT_STATUSES, [
      { task: m1, depth: 0 },
      { task: m2, depth: 0 }
    ])

    const pills = [...headerSvg.querySelectorAll('.pm-gantt-milestone-pill')]
    expect(pills.length).toBe(2)
    const x1 = Number(pills[0].getAttribute('x'))
    const w1 = Number(pills[0].getAttribute('width'))
    const x2 = Number(pills[1].getAttribute('x'))
    expect(x2).toBeGreaterThanOrEqual(x1 + w1)
  })
})
