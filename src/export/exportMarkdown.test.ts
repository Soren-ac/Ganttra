import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, Temporal, makeProject, makeTask, resolveProjectConfig, today } from '@ganttra/core'
import { buildProgressReportMarkdown, buildWeeklyReportMarkdown } from './exportMarkdown'
import type { ProjectScope } from '#store'

describe('buildProgressReportMarkdown', () => {
  it('formats overall progress, overdue, active, milestones, completed tasks, and linked docs', () => {
    const project = makeProject('Alpha Launch', 'Projects/Alpha Launch/Alpha Launch.md')
    const anchor = today().toString()
    project.tasks = [
      makeTask({ id: 'd1', title: 'Done work', status: 'done', progress: 100, start: anchor, due: anchor }),
      makeTask({
        id: 'o1',
        title: 'Late fix',
        status: 'in-progress',
        start: '2020-01-01',
        due: '2020-01-02',
        progress: 40,
        docs: ['[[Spec]]']
      }),
      makeTask({ id: 'm1', title: 'GA Release', type: 'milestone', status: 'todo', due: '2099-01-01' })
    ]

    const resolved = resolveProjectConfig(project, DEFAULT_SETTINGS)
    const scope = {
      label: () => project.title,
      tasks: () => project.tasks,
      configOf: () => resolved
    } as unknown as ProjectScope

    const md = buildProgressReportMarkdown(scope)
    expect(md).toContain('Alpha Launch')
    expect(md).toContain('33% (1/3)')
    expect(md).toContain('**Late fix**')
    expect(md).toContain('[[Spec]]')
    expect(md).toContain('**GA Release**')
    expect(md).toContain('**Done work**')
  })

  it('builds a time-windowed weekly report with completed, risks, progress, next week, and docs', () => {
    const project = makeProject('Beta Launch', 'Projects/Beta Launch/Beta Launch.md')
    const anchor = Temporal.PlainDate.from('2026-12-09') // Wed of week 2026-12-07..2026-12-13
    project.tasks = [
      makeTask({
        id: 'done-1',
        title: 'Ship API',
        status: 'done',
        completed: '2026-12-08',
        progress: 100,
        docs: ['[[API-Spec]]']
      }),
      makeTask({
        id: 'risk-1',
        title: 'Resolve Auth Bug',
        status: 'blocked',
        start: '2026-12-04',
        due: '2026-12-08',
        progress: 30
      }),
      makeTask({
        id: 'next-1',
        title: 'Launch Milestone',
        type: 'milestone',
        status: 'todo',
        due: '2026-12-16'
      })
    ]

    const resolved = resolveProjectConfig(project, DEFAULT_SETTINGS)
    const scope = {
      label: () => project.title,
      tasks: () => project.tasks,
      configOf: () => resolved
    } as unknown as ProjectScope

    const md = buildWeeklyReportMarkdown(scope, anchor)
    expect(md).toContain('2026-12-07 ~ 2026-12-13')
    expect(md).toContain('**Ship API**')
    expect(md).toContain('**Resolve Auth Bug**')
    expect(md).toContain('**Launch Milestone**')
    expect(md).toContain('[[API-Spec]]')
  })
})
