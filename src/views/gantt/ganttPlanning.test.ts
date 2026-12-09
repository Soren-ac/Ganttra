import { describe, expect, it } from 'vitest'
import { DEFAULT_PRIORITIES, DEFAULT_STATUSES, Temporal, makeProject, makeTask } from '@ganttra/core'
import {
  computeHealthStats,
  computeImpactChain,
  countAssigneeOverlaps,
  findConflictPatches,
  sortTasksTree
} from './ganttPlanning'

describe('sortTasksTree', () => {
  it('sorts sibling tasks and nested subtasks by start date with unscheduled tasks last', () => {
    const tasks = [
      makeTask({ id: 'u', title: 'Unscheduled', start: '', due: '' }),
      makeTask({
        id: 'b',
        title: 'Later',
        start: '2026-12-10',
        due: '2026-12-12',
        subtasks: [
          makeTask({ id: 'b2', title: 'Sub 2', start: '2026-12-12', due: '2026-12-13' }),
          makeTask({ id: 'b1', title: 'Sub 1', start: '2026-12-10', due: '2026-12-11' })
        ]
      }),
      makeTask({ id: 'a', title: 'Earlier', start: '2026-12-03', due: '2026-12-05' })
    ]

    const sorted = sortTasksTree(tasks, 'start', DEFAULT_PRIORITIES)
    expect(sorted.map((t) => t.id)).toEqual(['a', 'b', 'u'])
    expect(sorted[1].subtasks.map((s) => s.id)).toEqual(['b1', 'b2'])
  })

  it('sorts by priority order from palette config', () => {
    const tasks = [
      makeTask({ id: 'low', priority: 'low', start: '2026-12-01', due: '2026-12-02' }),
      makeTask({ id: 'crit', priority: 'critical', start: '2026-12-05', due: '2026-12-06' }),
      makeTask({ id: 'high', priority: 'high', start: '2026-12-03', due: '2026-12-04' })
    ]
    const sorted = sortTasksTree(tasks, 'priority', DEFAULT_PRIORITIES)
    expect(sorted.map((t) => t.id)).toEqual(['crit', 'high', 'low'])
  })
})

describe('countAssigneeOverlaps', () => {
  it('counts active overlapping tasks while ignoring completed tasks', () => {
    const completeIds = new Set(['done'])
    const tasks = [
      makeTask({ id: '1', status: 'in-progress', start: '2026-12-01', due: '2026-12-05' }),
      makeTask({ id: '2', status: 'todo', start: '2026-12-03', due: '2026-12-07' }),
      makeTask({ id: '3', status: 'done', start: '2026-12-03', due: '2026-12-07' }),
      makeTask({ id: '4', status: 'todo', start: '2026-12-10', due: '2026-12-12' })
    ]
    expect(countAssigneeOverlaps(tasks, completeIds)).toBe(2)
  })
})

describe('findConflictPatches', () => {
  it('computes cascade shifts when a successor starts before its prerequisite finishes', () => {
    const proj = makeProject('Demo', 'Projects/Demo/Demo.md')
    proj.tasks = [
      makeTask({ id: 'p1', title: 'Step 1', status: 'in-progress', start: '2026-12-10', due: '2026-12-15' }),
      makeTask({
        id: 'p2',
        title: 'Step 2',
        status: 'todo',
        start: '2026-12-12',
        due: '2026-12-14',
        dependencies: ['p1']
      })
    ]
    const conflicts = findConflictPatches([proj], () => DEFAULT_STATUSES)
    expect(conflicts.length).toBe(1)
    expect(conflicts[0].patches[0]).toEqual({
      taskId: 'p2',
      start: '2026-12-16',
      due: '2026-12-18'
    })
  })
})

describe('computeImpactChain & computeHealthStats', () => {
  it('traces transitive upstream prerequisites and downstream dependents', () => {
    const tasks = [
      makeTask({ id: 't1' }),
      makeTask({ id: 't2', dependencies: ['t1'] }),
      makeTask({ id: 't3', dependencies: ['t2'] }),
      makeTask({ id: 't4', dependencies: ['t3'] }),
      makeTask({ id: 'isolated' })
    ]
    const impact = computeImpactChain(tasks, 't2')
    expect([...impact.upstream]).toEqual(['t1'])
    expect([...impact.downstream].sort()).toEqual(['t3', 't4'])
    expect(impact.all.has('isolated')).toBe(false)
  })

  it('computes status distribution, baseline variance, and 14-day completions', () => {
    const anchor = Temporal.PlainDate.from('2026-12-14')
    const tasks = [
      makeTask({ id: 'a', status: 'done', completed: '2026-12-13', baselineDue: '2026-12-12', due: '2026-12-10' }),
      makeTask({ id: 'b', status: 'in-progress', baselineDue: '2026-12-10', due: '2026-12-14' }),
      makeTask({ id: 'c', status: 'todo', baselineDue: '2026-12-15', due: '2026-12-15' })
    ]
    const stats = computeHealthStats(tasks, DEFAULT_STATUSES, anchor)
    expect(stats.total).toBe(3)
    expect(stats.baselineTotal).toBe(3)
    expect(stats.ahead).toBe(1)
    expect(stats.slipped).toBe(1)
    expect(stats.onTime).toBe(1)
    expect(stats.avgSlipDays).toBe(4)
    expect(stats.dailyCompleted14d[12]).toBe(1)
  })
})
