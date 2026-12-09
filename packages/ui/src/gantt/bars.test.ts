// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { DEFAULT_STATUSES, Temporal, makeProject, makeTask } from '@ganttra/core'
import { svgEl } from '#dom'
import { BAR_PADDING, ROW_HEIGHT, buildTimelineConfig } from './TimelineConfig'
import {
  computeRecurrenceSpans,
  drawDependencyArrows,
  drawMilestoneLabels,
  drawPhaseBands,
  drawProjectRollupBar,
  drawTaskBar,
  rollupTaskSpan,
  truncateBarLabel
} from './bars'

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
    expect(pills[0].getAttribute('data-task-id')).toBe('m1')
    expect(pills[1].getAttribute('data-task-id')).toBe('m2')
    const x1 = Number(pills[0].getAttribute('x'))
    const w1 = Number(pills[0].getAttribute('width'))
    const x2 = Number(pills[1].getAttribute('x'))
    expect(x2).toBeGreaterThanOrEqual(x1 + w1)
  })
})

describe('drawTaskBar baseline & drawDependencyArrows', () => {
  it('renders baseline ghost bar and slipped class when due slips past baselineDue', () => {
    const t = makeTask({
      id: 'b1',
      title: 'Slipped Task',
      start: '2026-12-10',
      due: '2026-12-16',
      baselineStart: '2026-12-08',
      baselineDue: '2026-12-12'
    })
    const cfg = buildTimelineConfig([t], 'day', { zoom: 100 })
    const svg = svgEl('svg', { width: cfg.totalWidth, height: 120 })
    const headerSvg = svgEl('svg', { width: cfg.totalWidth, height: 56 })
    const g = svgEl('g', {})
    svg.appendChild(g)

    drawTaskBar(
      g,
      { svgEl: svg, headerSvgEl: headerSvg, cfg, weekLabel: 'weekNumber' },
      DEFAULT_STATUSES,
      t,
      0,
      '#6366f1',
      '',
      true
    )
    const baseline = g.querySelector('.pm-gantt-baseline-bar')
    expect(baseline).not.toBeNull()
    expect(baseline?.classList.contains('pm-gantt-baseline-bar--slipped')).toBe(true)
  })

  it('draws milestone/rollup dependencies, detects date conflicts, and supports visual row index maps', () => {
    const dep = makeTask({ id: 'd1', title: 'Prereq', start: '2026-12-12', due: '2026-12-15' })
    const successor = makeTask({
      id: 's1',
      title: 'Early Start',
      start: '2026-12-10',
      due: '2026-12-14',
      dependencies: ['d1']
    })
    const ms = makeTask({
      id: 'm1',
      title: 'Gate',
      type: 'milestone',
      start: '',
      due: '2026-12-18',
      dependencies: ['d1']
    })
    const cfg = buildTimelineConfig([dep, successor, ms], 'day', { zoom: 100 })
    const svg = svgEl('svg', { width: cfg.totalWidth, height: 300 })
    const headerSvg = svgEl('svg', { width: cfg.totalWidth, height: 56 })

    const rowMap = new Map<string, number>([
      ['d1', 1],
      ['s1', 2],
      ['m1', 4]
    ])
    drawDependencyArrows(
      { svgEl: svg, headerSvgEl: headerSvg, cfg, weekLabel: 'weekNumber' },
      [
        { task: dep, depth: 0 },
        { task: successor, depth: 0 },
        { task: ms, depth: 0 }
      ],
      rowMap
    )

    const arrows = [...svg.querySelectorAll('.pm-gantt-arrow')]
    expect(arrows.length).toBe(2)
    expect(arrows[0].classList.contains('pm-gantt-arrow--conflict')).toBe(true)
    expect(arrows[0].getAttribute('marker-end')).toBe('url(#pm-arrowhead-conflict)')
    expect(arrows[1].classList.contains('pm-gantt-arrow--conflict')).toBe(false)
    expect(svg.querySelectorAll('.pm-gantt-arrow-hit').length).toBe(2)
  })
})

describe('computeRecurrenceSpans & ghost bars', () => {
  it('projects future recurrence instances respecting endDate and horizon', () => {
    const task = makeTask({
      id: 'rec-1',
      title: 'Weekly Sync',
      start: '2026-12-01',
      due: '2026-12-02',
      recurrence: { interval: 'weekly', every: 2, endDate: '2027-01-10' }
    })
    const spans = computeRecurrenceSpans(task, Temporal.PlainDate.from('2027-02-01'))
    expect(spans.map((s) => [s.start.toString(), s.due.toString()])).toEqual([
      ['2026-12-15', '2026-12-16'],
      ['2026-12-29', '2026-12-30']
    ])
  })

  it('draws projected .pm-gantt-recurrence-ghost bars inside barGroup', () => {
    const task = makeTask({
      id: 'rec-2',
      title: 'Daily Standup',
      start: '2026-12-01',
      due: '2026-12-01',
      recurrence: { interval: 'weekly', every: 1 }
    })
    const horizonAnchor = makeTask({ id: 'h1', start: '2026-12-30', due: '2026-12-31' })
    const cfg = buildTimelineConfig([task, horizonAnchor], 'day', { zoom: 100 })
    const svg = svgEl('svg', { width: cfg.totalWidth, height: 120 })
    const headerSvg = svgEl('svg', { width: cfg.totalWidth, height: 56 })
    const g = svgEl('g', {})
    svg.appendChild(g)

    drawTaskBar(
      g,
      { svgEl: svg, headerSvgEl: headerSvg, cfg, weekLabel: 'weekNumber' },
      DEFAULT_STATUSES,
      task,
      0,
      '#6366f1'
    )
    expect(g.querySelectorAll('.pm-gantt-recurrence-ghost').length).toBeGreaterThanOrEqual(2)
  })

  it('safely handles legacy frequency/numeric-interval and invalid recurrence objects without throwing', () => {
    const legacy = makeTask({
      id: 'rec-legacy',
      start: '2026-12-07',
      due: '2026-12-07',
      recurrence: { frequency: 'weekly', interval: 1 } as unknown as NonNullable<
        ReturnType<typeof makeTask>['recurrence']
      >
    })
    const spans = computeRecurrenceSpans(legacy, Temporal.PlainDate.from('2026-12-31'))
    expect(spans.map((s) => s.start.toString())).toEqual(['2026-12-14', '2026-12-21', '2026-12-28'])

    const invalid = makeTask({
      id: 'rec-bad',
      start: '2026-12-07',
      due: '2026-12-07',
      recurrence: { interval: 'bogus', every: 0 } as unknown as NonNullable<ReturnType<typeof makeTask>['recurrence']>
    })
    expect(computeRecurrenceSpans(invalid, Temporal.PlainDate.from('2026-12-31'))).toEqual([])
  })
})

describe('drawProjectRollupBar & drawPhaseBands', () => {
  it('draws portfolio rollup bars and sprint phase bands cleanly', () => {
    const project = makeProject('Alpha', 'Projects/Alpha.md')
    project.color = '#8b5cf6'
    project.tasks = [
      makeTask({ id: 'a1', start: '2026-12-01', due: '2026-12-05', status: 'done', progress: 100 }),
      makeTask({ id: 'a2', type: 'milestone', start: '', due: '2026-12-10', status: 'todo' })
    ]
    const cfg = buildTimelineConfig(project.tasks, 'day', { zoom: 100 })
    const svg = svgEl('svg', { width: cfg.totalWidth, height: 200 })
    const headerSvg = svgEl('svg', { width: cfg.totalWidth, height: 56 })
    const g = svgEl('g', {})
    svg.appendChild(g)
    const canvas = { svgEl: svg, headerSvgEl: headerSvg, cfg, weekLabel: 'weekNumber' as const }

    drawPhaseBands(
      canvas,
      [{ id: 'p1', title: 'Sprint 1', start: '2026-12-02', end: '2026-12-08', color: '#06b6d4' }],
      200
    )
    drawProjectRollupBar(g, canvas, project, DEFAULT_STATUSES, 0)

    expect(svg.querySelector('.pm-gantt-phase-band')).not.toBeNull()
    expect(headerSvg.querySelector('.pm-gantt-phase-label')?.textContent).toBe('Sprint 1')
    expect(g.querySelector('.pm-gantt-project-rollup-bar')).not.toBeNull()
    expect(g.querySelector('.pm-gantt-project-rollup-ms')).not.toBeNull()
  })
})
