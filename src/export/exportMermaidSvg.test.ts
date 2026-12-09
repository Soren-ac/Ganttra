import { describe, expect, it } from 'vitest'
import { DEFAULT_STATUSES, makeProject, makeTask } from '@ganttra/core'
import { buildMermaidGantt } from './exportMermaidSvg'

describe('buildMermaidGantt', () => {
  it('renders Mermaid gantt sections, statuses, milestones, and durations cleanly', () => {
    const project = makeProject('Alpha: Roadmap', 'Projects/Alpha.md')
    project.tasks = [
      makeTask({
        id: 't1',
        title: 'Setup API',
        status: 'done',
        start: '2026-12-01',
        due: '2026-12-03',
        priority: 'critical'
      }),
      makeTask({ id: 'm1', title: 'Freeze', type: 'milestone', status: 'todo', start: '', due: '2026-12-10' })
    ]
    const md = buildMermaidGantt('Alpha: Roadmap', [project], () => DEFAULT_STATUSES)
    expect(md).toContain('```mermaid')
    expect(md).toContain('gantt')
    expect(md).toContain('section Alpha  Roadmap')
    expect(md).toContain('Setup API :done, crit, t_t1, 2026-12-01, 3d')
    expect(md).toContain('Freeze :milestone, t_m1, 2026-12-10, 0d')
  })
})
